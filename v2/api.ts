import Fastify from 'fastify'
import rateLimit from '@fastify/rate-limit'
import { readdirSync, readFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { equal, identify, sign, verify, type Config } from './auth.js'
import { check, csv, day, local, minute, Problem } from './domain.js'
import { Store, object } from './store.js'
import { bot, Delivery, incoming } from './telegram.js'

export async function makeApp(c: Config, store: Store, now = Date.now) {
  const app = Fastify({
    bodyLimit: 32768,
    logger: false,
    trustProxy: (_address, hop) => !c.demo && hop === 0,
  })
  const worker = c.demo ? null : new Delivery(store, c.url, bot(c), now)
  const streams = new Set<ServerResponse>()
  const event = () => 'data: ' + store.family().generation + '\n\n'
  const heartbeat = setInterval(() => {
    for (const socket of streams) socket.write(': ping\n\n')
  }, 25000)
  heartbeat.unref()
  store.changed = () => {
    for (const socket of streams) socket.write(event())
    worker?.schedule()
  }
  app.addHook('preClose', async () => {
    clearInterval(heartbeat)
    for (const socket of streams) socket.end()
    worker?.stop()
  })
  await app.register(rateLimit, { max: 240, timeWindow: '1 minute' })
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof Problem) return reply.code(error.status).send({ error: error.message })
    const status = (error as { statusCode?: number }).statusCode ?? 500
    if (status >= 500) console.error('request failed', req.method, req.routeOptions.url)
    return reply.code(status).send({
      error:
        status === 429
          ? 'Слишком много запросов. Повторите позже.'
          : status >= 500
            ? 'Сбой сервера. Повторите запрос.'
            : 'Проверьте запрос.',
    })
  })
  app.addHook('onRequest', async (req, reply) => {
    reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'",
    )
    if (c.demo)
      check(
        req.hostname === '127.0.0.1' || req.hostname === 'localhost',
        'Только локальный доступ.',
        403,
      )
    if (req.url.startsWith('/api/') && req.method !== 'GET') {
      check(
        req.headers['x-zhrat'] === '1' &&
          (!req.headers.origin ||
            req.headers.origin === (c.demo ? 'http://' + req.headers.host : c.url)),
        'Проверьте адрес приложения.',
        403,
      )
    }
  })
  app.get('/health', { config: { rateLimit: false } }, async () => {
    store.db.prepare('SELECT value FROM state WHERE key=?').get('family')
    return { ok: true, bot: c.username }
  })
  app.post('/telegram/webhook', async (req) => {
    check(
      !c.demo && equal(String(req.headers['x-telegram-bot-api-secret-token'] ?? ''), c.webhook),
      'Нет доступа.',
      403,
    )
    incoming(store, object(req.body), now())
    return { ok: true }
  })
  const cookie = (url: string) =>
    c.demo ? (/[?&]second=1$/.test(url) ? 'demoSecond' : 'demo') : '__Host-zhrat'
  app.post('/api/session', async (req, reply) => {
    const data = object(req.body)
    const { uid, name } = c.demo
      ? { uid: c.ids[cookie(req.url) === 'demoSecond' ? 1 : 0], name: '' }
      : identify(data.initData, c, now())
    store.updateAccount(uid, name)
    const session = sign(uid + '.' + (now() + 60 * minute), c)
    reply.header(
      'Set-Cookie',
      cookie(req.url) +
        '=' +
        session +
        '; HttpOnly; Path=/; Max-Age=3600; ' +
        (c.demo ? 'SameSite=Strict' : 'Secure; SameSite=None; Partitioned'),
    )
    return store.snapshot(uid, now(), c.demo)
  })
  await app.register(
    async (api) => {
      api.decorateRequest('session')
      api.addHook('onRequest', async (req) => {
        const name = cookie(req.url)
        const token = req.headers.cookie
          ?.split(/;\s*/)
          .find((part) => part.startsWith(name + '='))
          ?.slice(name.length + 1)
        req.session = verify(token ?? '', c, now())
      })
      api.get('/status', async (req) => store.snapshot(req.session.uid, now(), c.demo))
      api.get<{ Params: { id: string } }>('/feedings/:id', async (req) => ({
        row: store.find(req.params.id),
      }))
      api.get('/events', (req, reply) => {
        reply.hijack()
        const socket = reply.raw
        socket.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'private, no-store',
          'X-Accel-Buffering': 'no',
        })
        streams.add(socket)
        socket.write(event())
        const timer = setTimeout(() => socket.end(), Math.max(1, req.session.until - now()))
        socket.on('close', () => {
          clearTimeout(timer)
          streams.delete(socket)
        })
      })
      api.get('/feedings', async (req) => {
        const { date } = object(req.query)
        check(
          typeof date === 'string' &&
            /^\d{4}-\d\d-\d\d$/.test(date) &&
            Number.isFinite(Date.parse(date)),
        )
        const zone = store.family().zone
        return store
          .list(Date.parse(date) - day, -1, Date.parse(date) + 2 * day)
          .filter((row) => local(row.time, zone).startsWith(date))
      })
      api.get('/export.csv', async (req, reply) => {
        reply
          .type('text/csv; charset=utf-8')
          .header('Content-Disposition', 'attachment; filename="zhrat.csv"')
        return csv(store.list(), store.family().zone)
      })
      const actions = [
        ['POST', '/feedings', 'add'],
        ['PATCH', '/feedings/:id', 'edit'],
        ['DELETE', '/feedings/:id', 'delete'],
        ['PATCH', '/settings', 'settings'],
        ['PATCH', '/profile', 'profile'],
        ['PUT', '/weights', 'weigh'],
        ['DELETE', '/weights', 'removeWeight'],
        ['PUT', '/reminders/next', 'next'],
        ['PUT', '/reminders/assignment', 'assign'],
        ['DELETE', '/reminders/next', 'reset'],
        ['POST', '/reminders/snooze', 'snooze'],
      ] as const
      for (const [method, url, action] of actions) {
        api.route({
          method,
          url,
          handler: async (req) => {
            const body = object(req.body)
            if (url.includes(':id')) body.id = object(req.params).id
            const key = req.headers['idempotency-key']
            check(typeof key === 'string' && /^[a-f0-9-]{36}$/.test(key))
            const uid = req.session.uid
            const outcome = store.mutate(uid, 'api_' + uid + '_' + key, action, body, now())
            return { outcome, state: store.snapshot(uid, now(), c.demo) }
          },
        })
      }
    },
    { prefix: '/api' },
  )
  const web = new URL('./web/', import.meta.url)
  const index = readFileSync(new URL('index.html', web))
  app.get('/', async (_, reply) => reply.type('text/html; charset=utf-8').send(index))
  for (const name of readdirSync(new URL('assets/', web))) {
    if (!/^[\w-]+\.(js|css)$/.test(name)) continue
    const type = name.endsWith('.js') ? 'text/javascript' : 'text/css'
    const content = readFileSync(new URL('assets/' + name, web))
    app.get('/assets/' + name, async (_, reply) =>
      reply.header('Cache-Control', 'public, max-age=31536000, immutable').type(type).send(content),
    )
  }
  await app.ready()
  worker?.schedule()
  return app
}
declare module 'fastify' {
  interface FastifyRequest {
    session: { uid: string; until: number }
  }
}
