import { createHmac, timingSafeEqual } from 'node:crypto'
import { check, integer, minute } from './domain.js'
export function config(demo = false) {
  if (demo)
    return {
      demo,
      ids: ['101', '202'],
      token: '',
      secret: '',
      webhook: '',
      username: '',
      url: '',
      file: ':memory:',
    }
  const {
    BOT_TOKEN: token,
    SESSION_SECRET: secret,
    TELEGRAM_WEBHOOK_SECRET: webhook,
    BOT_USERNAME: username,
    APP_BASE_URL: url,
  } = process.env
  const ids = (process.env.ALLOWED_USER_IDS ?? '').split(',').map((s) => s.trim())
  check(
    ids.length === 2 &&
      new Set(ids).size === 2 &&
      ids.every((id) => integer(Number(id)) && String(Number(id)) === id),
    'Нужны два Telegram ID.',
  )
  check(
    token && /^\d+:[\w-]{20,}$/.test(token) && username && /^\w+bot$/i.test(username),
    'Проверьте BOT_TOKEN и BOT_USERNAME.',
  )
  check(
    secret && secret.length >= 32 && webhook && /^[\w-]{32,256}$/.test(webhook) && secret !== webhook,
    'Задайте разные секреты от 32 символов.',
  )
  check(url && /^https:\/\/[a-z\d.-]+$/i.test(url), 'Нужен HTTPS-адрес без пути.')
  return {
    demo,
    ids,
    token,
    secret,
    webhook,
    username,
    url,
    file: process.env.DATABASE_PATH || '/data/zhrat.sqlite',
  }
}
export type Config = ReturnType<typeof config>
export function equal(a: string, b: string) {
  const first = Buffer.from(a),
    second = Buffer.from(b)
  return first.length === second.length && timingSafeEqual(first, second)
}
export type TelegramUser = { id: number; first_name?: string; last_name?: string; username?: string }
export function accountName(user: TelegramUser) {
  return [user.first_name, user.last_name, user.username && '@' + user.username]
    .filter((part) => typeof part === 'string' && part.trim())
    .join(' ')
    .trim()
}
export function identify(input: unknown, c: Config, now: number) {
  const denied = 'Откройте приложение заново из меню бота.'
  check(typeof input === 'string' && input.length <= 8192, denied, 401)
  const data = new URLSearchParams(input)
  const hash = data.get('hash')
  check(hash && new Set(data.keys()).size === data.size, denied, 401)
  data.delete('hash')
  data.sort()
  const message = [...data].map(([key, value]) => key + '=' + value).join('\n')
  const key = createHmac('sha256', 'WebAppData').update(c.token).digest()
  check(equal(hash, createHmac('sha256', key).update(message).digest('hex')), denied, 401)
  const age = now - Number(data.get('auth_date')) * 1000
  check(age >= -30000 && age <= 5 * minute, denied, 401)
  let user: TelegramUser | undefined
  try {
    user = JSON.parse(data.get('user') ?? '{}')
  } catch {}
  check(
    user && integer(user.id) && c.ids.includes(String(user.id)),
    'Нет доступа к семейному журналу.',
    403,
  )
  return { uid: String(user.id), name: accountName(user) }
}
export function sign(value: string, c: Config) {
  return value + '.' + createHmac('sha256', c.secret).update(value).digest('base64url')
}
export function verify(session: string, c: Config, now: number) {
  const [uid, until] = session.split('.')
  check(
    c.ids.includes(uid) && Number(until) > now && equal(session, sign(uid + '.' + until, c)),
    'Откройте приложение заново из меню бота.',
    401,
  )
  return { uid, until: Number(until) }
}
