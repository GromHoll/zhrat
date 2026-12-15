import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config, identify } from '../dist/auth.js'
import { makeApp } from '../dist/api.js'
import { Store } from '../dist/store.js'
import { Delivery, TelegramError, incoming } from '../dist/telegram.js'
import {
  automatic,
  day,
  defaults,
  due,
  instant,
  local,
  metrics,
  minute,
  summarize,
} from '../dist/domain.js'
import { makeBackup, restore } from '../dist/backup.js'
import { importSheets } from '../dist/import.js'

const c = {
  ...config(true),
  demo: false,
  url: 'https://test.example',
  token: 'fake-token',
  secret: 'test-session',
  webhook: 'test-webhook',
}
const now = Date.parse('2026-03-10T09:00:00Z')
const [one, two] = c.ids
const fresh = () => new Store(':memory:', c.ids)
function signed(id, at = now, account = {}) {
  const fields = new URLSearchParams({
    user: JSON.stringify({ id: Number(id), ...account }),
    auth_date: String(at / 1000),
    query_id: 'test',
  })
  const key = createHmac('sha256', 'WebAppData').update(c.token).digest()
  const message = [...fields]
    .map(([k, v]) => k + '=' + v)
    .sort()
    .join('\n')
  fields.set('hash', createHmac('sha256', key).update(message).digest('hex'))
  return fields.toString()
}
test('Проверка Telegram, поддельное и просроченное открытие, чужой ID', () => {
  assert.equal(identify(signed(one), c, now).uid, one)
  for (const input of [
    signed(one).replace('test', 'other'),
    signed(one, now - 6 * minute),
    signed(one, now + minute),
    signed(303),
    signed(one) + '&user=x',
  ])
    assert.throws(() => identify(input, c, now))
})
test('Сервер отдаёт HTML и файлы из сборки Vite с корректными типами', async (t) => {
  const store = fresh()
  const app = await makeApp(c, store, () => now)
  t.after(async () => {
    await app.close()
    store.db.close()
  })
  const page = await app.inject({ url: '/' })
  assert.equal(page.statusCode, 200)
  assert.match(page.headers['content-type'], /^text\/html/)
  const assets = [...page.body.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1])
  for (const [extension, type] of [
    ['.js', 'text/javascript'],
    ['.css', 'text/css'],
  ]) {
    const url = assets.find((name) => name.endsWith(extension))
    assert.ok(url)
    const asset = await app.inject({ url })
    assert.equal(asset.statusCode, 200)
    assert.ok(asset.headers['content-type'].startsWith(type))
    assert.ok(asset.body.length > 0)
  }
})
test('Два сеанса через HTTP, повтор после потери ответа, версия и CSV', async (t) => {
  const store = fresh()
  const app = await makeApp(c, store, () => now)
  t.after(async () => {
    await app.close()
    store.db.close()
  })
  const headers = { 'x-zhrat': '1', origin: c.url }
  async function session(id, account) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/session',
      payload: { initData: signed(id, now, account) },
      headers,
    })
    assert.equal(res.statusCode, 200)
    return { ...headers, cookie: res.headers['set-cookie'].split(';')[0] }
  }
  store.put(one, { ...store.user(one), registered: true })
  const a = await session(one, { first_name: 'Тест', username: 'test_parent' }),
    b = await session(two)
  assert.deepEqual((await app.inject({ url: '/api/status', headers: b })).json().accounts, [
    { id: one, name: 'Тест @test_parent', self: false, enabled: true },
  ])
  for (const url of ['/api/status', '/api/feedings', '/api/export.csv', '/api/events'])
    assert.equal((await app.inject({ url })).statusCode, 401)
  const create = {
    method: 'POST',
    url: '/api/feedings',
    headers: { ...a, 'idempotency-key': randomUUID() },
    payload: { ml: 120, note: ' =1+1' },
  }
  assert.equal(
    (await app.inject({ ...create, headers: { ...create.headers, origin: 'https://wrong.example' } }))
      .statusCode,
    403,
  )
  const results = await Promise.all([app.inject(create), app.inject(create)])
  const first = results[0].json()
  assert.equal(results[0].statusCode, 200)
  assert.equal(first.outcome.id, results[1].json().outcome.id)
  assert.equal((await app.inject({ ...create, payload: { ml: 90 } })).statusCode, 409)
  const partner = (await app.inject({ url: '/api/status', headers: b })).json()
  assert.equal(partner.recent.length, 1)
  assert.equal(partner.latest.ml, 120)
  const csv = await app.inject({ url: '/api/export.csv', headers: b })
  assert.match(csv.body, /"' =1\+1"/)
  const update = {
    method: 'PATCH',
    url: '/api/feedings/' + first.outcome.id,
    headers: { ...b, 'idempotency-key': randomUUID() },
    payload: { version: 1, ml: 110 },
  }
  assert.equal((await app.inject(update)).statusCode, 200)
  assert.equal(
    (await app.inject({ ...update, headers: { ...a, 'idempotency-key': randomUUID() } })).statusCode,
    409,
  )
  const current = await app.inject({ url: update.url, headers: a })
  assert.equal(current.json().row.version, 2)
  assert.equal(current.json().row.ml, 110)
  const del = await app.inject({
    ...update,
    method: 'DELETE',
    headers: { ...a, 'idempotency-key': randomUUID() },
    payload: { version: 2 },
  })
  assert.equal(del.json().state.latest, null)
  assert.equal(store.db.prepare('select count(*) n from feedings').get().n, 1)
  assert.equal(
    (await app.inject({ method: 'POST', url: '/telegram/webhook', payload: {} })).statusCode,
    403,
  )
})
test('Ночь через полночь, границы и переход часов', () => {
  const s = { ...defaults, nightStart: '22:30', nightEnd: '07:00' }
  for (const [input, output] of [
    ['22:29', '01:29'],
    ['22:30', '02:30'],
    ['06:59', '10:59'],
    ['07:00', '10:00'],
  ]) {
    assert.equal(local(automatic(instant('2026-03-10 ' + input, s.zone), s), s.zone).slice(11), output)
  }
  for (const value of ['2026-03-29 02:30', '2026-10-25 02:30', '2026-02-31 10:00'])
    assert.throws(() => instant(value, 'Europe/Berlin'))
})
test('Перенос сохраняется при правке объёма и старой записи, сбрасывается при новом кормлении', () => {
  const store = fresh()
  const created = store.mutate(one, 'first', 'add', { ml: 120 }, now)
  const plan = { revision: store.family().revision, local: '2026-03-10 15:20', zone: defaults.zone }
  store.mutate(two, 'move', 'next', plan, now)
  store.mutate(one, 'edit', 'edit', { ...created, ml: 130 }, now)
  store.mutate(one, 'old', 'add', { ml: 90, local: '2026-03-09 22:30', zone: defaults.zone }, now)
  const snapshot = store.snapshot(two, now, false)
  assert.equal(snapshot.days[0].total, 130)
  assert.equal(metrics(snapshot.recent).total, 220)
  assert.equal(snapshot.family.manual, now + 200 * minute)
  const sibling = store.mutate(two, 'sibling', 'add', { ml: 130 }, now + minute)
  assert.ok(sibling.similar)
  assert.equal(store.family().manual, null)
  assert.throws(() => store.mutate(one, 'stale', 'next', plan, now + minute))
  assert.equal(store.list().length, 3)
})
test('Общие настройки, личные переключатели, конфликт и отмена переноса', () => {
  const store = fresh()
  store.mutate(one, 'first', 'add', { ml: 120 }, now)
  const s = store.snapshot(one, now, true)
  const params = {
    family: { ...s.family, interval: 185, volumes: [90, 100, 120, 190] },
    personal: { ...s.personal, advance: true },
  }
  store.mutate(one, 'settings', 'settings', params, now)
  assert.equal(store.family().interval, 185)
  assert.equal(store.user(two).advance, false)
  assert.throws(() => store.mutate(two, 'stale', 'settings', params, now))
  store.mutate(
    two,
    'move',
    'next',
    { revision: store.family().revision, local: '2026-03-11 00:20', zone: defaults.zone },
    now,
  )
  store.mutate(one, 'reset', 'reset', { revision: store.family().revision, zone: defaults.zone }, now)
  assert.equal(due(now, store.family()), now + 185 * minute)
  const updated = store.snapshot(two, now, true)
  assert.throws(() =>
    store.mutate(
      two,
      'invalid',
      'settings',
      { family: { ...updated.family, volumes: [90, 90, 120, 150] }, personal: updated.personal },
      now,
    ),
  )
})
test('Суточная сводка, локальная полночь и средний интервал', () => {
  const rows = [
    { time: now, ml: 120 },
    { time: now - day, ml: 90 },
    { time: now - 2 * day, ml: 120 },
  ]
  assert.deepEqual(metrics(rows), { total: 330, count: 3, mean: 110, interval: 1440 })
  assert.deepEqual(
    summarize(rows, now, 'Europe/Moscow')
      .slice(0, 2)
      .map((d) => d.total),
    [120, 90],
  )
  assert.equal(metrics([]).interval, null)
  assert.equal(metrics(rows.slice(0, 1)).interval, null)
})
test('Webhook обрабатывается один раз, /start убирает клавиатуру в разрешённом личном чате', async (t) => {
  const store = fresh()
  const event = {
    update_id: 99,
    message: {
      text: '/start',
      from: { id: 101, first_name: 'Ира', last_name: 'Тестова' },
      chat: { id: 101, type: 'private' },
    },
  }
  incoming(store, event, now)
  incoming(store, event, now)
  assert.equal(store.user(one).registered, true)
  assert.equal(store.snapshot(one, now, false).accounts[0].name, 'Ира Тестова')
  assert.equal(store.db.prepare('SELECT count(*) n FROM jobs').get().n, 1)
  for (const [id, type] of [
    [202, 'group'],
    [303, 'private'],
  ])
    incoming(
      store,
      { update_id: 100, message: { text: '/start', from: { id }, chat: { id, type } } },
      now,
    )
  assert.equal(store.user(two).registered, false)
  assert.equal(store.db.prepare('SELECT count(*) n FROM jobs').get().n, 1)
  incoming(store, { ...event, update_id: 101, message: { ...event.message, text: '/feed' } }, now)
  const hits = []
  const worker = new Delivery(
    store,
    c.url,
    async (method, body) => hits.push([method, body]),
    () => now,
  )
  t.after(() => {
    worker.stop()
    store.db.close()
  })
  await worker.flush()
  assert.equal(hits.length, 2)
  assert.equal(hits[0][0], 'sendMessage')
  assert.equal(hits[0][1].chat_id, one)
  assert.deepEqual(hits[0][1].reply_markup, { remove_keyboard: true })
  assert.deepEqual(hits[1][1].reply_markup.inline_keyboard[0][0].web_app, { url: c.url })
})
function telegramText(store, uid, text, update_id, at = now) {
  const id = Number(uid)
  incoming(store, { update_id, message: { text, from: { id }, chat: { id, type: 'private' } } }, at)
}
test('Старые кнопки, /status и /help убирают клавиатуру без регистрации и записи кормления', async (t) => {
  const store = fresh()
  const hits = []
  const worker = new Delivery(store, c.url, async (_, body) => hits.push(body), () => now)
  t.after(() => {
    worker.stop()
    store.db.close()
  })
  const buttons = ['Главная', 'История', 'Статистика', 'Настройки', 'Другой объём', '135 мл']
  const inputs = [...buttons, '/status', '/help']
  for (const [i, text] of inputs.entries()) {
    telegramText(store, two, text, i)
    telegramText(store, two, text, i)
  }
  telegramText(store, two, 'текст с 135 мл', 20)
  telegramText(store, '303', '135 мл', 21)
  await worker.flush()
  assert.equal(hits.length, inputs.length)
  for (const body of hits) {
    assert.equal(body.chat_id, two)
    assert.deepEqual(body.reply_markup, { remove_keyboard: true })
  }
  assert.match(hits[5].text, /Кормление не записано/)
  assert.equal(store.latest(), null)
  assert.equal(store.user(two).registered, false)
})
function reminders({ legacy = false } = {}) {
  const store = fresh()
  for (const uid of c.ids) {
    store.put(uid, { ...store.user(uid), registered: true, advance: true })
    if (!legacy) store.put('keyboardRemoved/' + uid, true)
  }
  store.put('family', { ...store.family(), repeat: true })
  store.mutate(one, 'entry', 'add', { ml: 120 }, now)
  return store
}
test('Без нового /start клавиатура удаляется один раз на чат, кнопки напоминаний остаются', async (t) => {
  const store = reminders({ legacy: true })
  let clock = now + 180 * minute
  const hits = []
  const start = () => new Delivery(store, c.url, async (_, body) => hits.push(body), () => clock)
  let worker = start()
  t.after(() => {
    worker.stop()
    store.db.close()
  })
  await worker.flush()
  assert.equal(hits.length, 2)
  for (const body of hits) {
    const buttons = body.reply_markup.inline_keyboard
    assert.equal(buttons[0][0].web_app.url, c.url)
    assert.equal(buttons[1][0].callback_data, 'snooze:' + store.family().revision)
  }
  worker.stop()
  clock += 1000
  worker = start()
  await worker.flush()
  assert.deepEqual(hits.slice(2).map((body) => body.chat_id), c.ids)
  for (const body of hits.slice(2)) {
    assert.equal(body.disable_notification, true)
    assert.deepEqual(body.reply_markup, { remove_keyboard: true })
  }
  worker.stop()
  worker = start()
  clock += 60 * minute
  await worker.flush()
  clock += minute
  await worker.flush()
  assert.equal(hits.length, 6)
  for (const body of hits.slice(4)) assert.ok(body.reply_markup.inline_keyboard)
})
test('После /feed команда /status отменяет лишнее сообщение об удалении клавиатуры', async (t) => {
  const store = fresh()
  let clock = now
  const hits = []
  const worker = new Delivery(store, c.url, async (_, body) => hits.push(body), () => clock)
  t.after(() => {
    worker.stop()
    store.db.close()
  })
  telegramText(store, one, '/feed', 1)
  await worker.flush()
  telegramText(store, one, '/status', 2)
  clock += minute
  await worker.flush()
  assert.equal(hits.length, 2)
  assert.equal(hits[0].reply_markup.inline_keyboard[0][0].web_app.url, c.url)
  assert.deepEqual(hits[1].reply_markup, { remove_keyboard: true })
})
function changeSettings(store, changes) {
  const { family, personal } = store.snapshot(one, now, true)
  store.mutate(one, randomUUID(), 'settings', { family: { ...family, ...changes }, personal }, now)
}
function roles(store, parents = { mom: two, dad: one }) {
  changeSettings(store, { parents })
}
function assignment(store, role) {
  const { revision, assignmentVersion } = store.family()
  return { role, revision, assignmentVersion }
}
test('Роли доступны только для двух разных подключённых аккаунтов и необязательны для старой базы', () => {
  const store = fresh()
  const { parents, assigned, assignmentVersion, ...legacy } = store.family()
  store.put('family', legacy)
  assert.equal(store.family().assigned, null)
  store.put(one, { ...store.user(one), registered: true })
  assert.throws(() => roles(store))
  store.put(two, { ...store.user(two), registered: true })
  for (const mom of [one, '303', 202, null]) assert.throws(() => roles(store, { mom, dad: one }))
  assert.throws(() => store.mutate(one, 'assign', 'assign', assignment(store, 'dad'), now))
  roles(store)
  assert.deepEqual(store.family().parents, { mom: two, dad: one })
  store.db.close()
})
test('Два сеанса назначают партнёра, снимают выбор и видят конфликт устаревшего экрана', async (t) => {
  const store = reminders()
  const app = await makeApp(config(true), store, () => now)
  t.after(async () => {
    await app.close()
    store.db.close()
  })
  async function session(query) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/session' + query,
      payload: {},
      headers: { 'x-zhrat': '1' },
    })
    return { 'x-zhrat': '1', cookie: res.headers['set-cookie'].split(';')[0] }
  }
  const a = await session('')
  const b = await session('?second=1')
  const assign = (headers, payload, key = randomUUID()) =>
    app.inject({
      method: 'PUT',
      url: '/api/reminders/assignment' + (headers === b ? '?second=1' : ''),
      headers: { ...headers, 'idempotency-key': key },
      payload,
    })
  assert.equal((await assign(a, assignment(store, 'dad'))).statusCode, 400)
  roles(store)
  assert.equal((await assign(b, assignment(store, 'unknown'))).statusCode, 400)
  const payload = assignment(store, 'mom')
  const key = randomUUID()
  assert.equal((await assign(a, payload, key)).statusCode, 200)
  assert.equal((await assign(b, { ...payload, role: 'dad' })).statusCode, 409)
  const snapshot = (await app.inject({ url: '/api/status?second=1', headers: b })).json()
  assert.equal(snapshot.family.assigned, 'mom')
  assert.equal(snapshot.accounts.find((account) => account.self).id, two)
  assert.equal((await assign(b, assignment(store, null))).statusCode, 200)
  assert.equal((await assign(a, payload, key)).json().state.family.assigned, null)
})
test('По умолчанию новая запись сохраняет выбор или его отсутствие, включая старую базу', () => {
  const store = reminders()
  roles(store)
  assert.equal(store.family().resetAssignee, false)
  store.mutate(two, 'unassigned', 'add', { ml: 100 }, now + minute)
  assert.equal(store.family().assigned, null)
  store.mutate(two, 'select', 'assign', assignment(store, 'dad'), now + minute)
  const { resetAssignee, ...legacy } = store.family()
  store.put('family', legacy)
  assert.equal(store.snapshot(one, now + minute, true).family.resetAssignee, false)
  store.mutate(two, 'feed', 'add', { ml: 90 }, now + 2 * minute)
  assert.equal(store.family().assigned, 'dad')
  store.mutate(one, 'feedAgain', 'add', { ml: 110 }, now + 3 * minute)
  assert.equal(store.family().assigned, 'dad')
  store.db.close()
})
test('Режим общий, проверяется сервером и не сбивается при сохранении из старого клиента', () => {
  const store = reminders()
  roles(store)
  store.mutate(one, 'choose', 'assign', assignment(store, 'mom'), now)
  const before = store.snapshot(two, now, true)
  for (const resetAssignee of [null, 'false', 1]) {
    assert.throws(() => changeSettings(store, { resetAssignee }), { status: 400 })
  }
  changeSettings(store, { resetAssignee: true })
  const { family, personal } = store.snapshot(two, now, true)
  assert.equal(family.resetAssignee, true)
  assert.equal(family.assigned, 'mom')
  assert.equal(family.revision, before.family.revision)
  assert.equal(family.version, before.family.version + 1)
  assert.throws(() => store.mutate(two, 'stale', 'settings', before, now), { status: 409 })
  const { resetAssignee, ...legacy } = family
  store.mutate(two, 'old', 'settings', { family: { ...legacy, snooze: 20 }, personal }, now)
  assert.equal(store.family().resetAssignee, true)
  changeSettings(store, { resetAssignee: false })
  store.mutate(two, 'feed', 'add', { ml: 110 }, now + minute)
  assert.equal(store.family().assigned, 'mom')
  store.db.close()
})
test('В режиме сброса перенос и правки сохраняют выбор, смена последней записи сбрасывает его', () => {
  const store = reminders()
  roles(store)
  changeSettings(store, { resetAssignee: true })
  store.mutate(one, 'assign', 'assign', assignment(store, 'mom'), now)
  store.mutate(
    two,
    'move',
    'next',
    { revision: store.family().revision, zone: defaults.zone, local: '2026-03-10 15:20' },
    now,
  )
  store.mutate(one, 'old', 'add', { ml: 90, local: '2026-03-09 22:30', zone: defaults.zone }, now)
  const { id, version } = store.latest()
  store.mutate(one, 'edit', 'edit', { id, version, ml: 150 }, now)
  assert.equal(store.family().assigned, 'mom')
  const stale = assignment(store, 'dad')
  store.mutate(one, 'feed', 'add', { ml: 120 }, now + minute)
  assert.equal(store.family().assigned, null)
  assert.throws(() => store.mutate(two, 'stale', 'assign', stale, now + minute))
  store.mutate(one, 'again', 'assign', assignment(store, 'dad'), now + minute)
  store.mutate(two, 'delete', 'delete', store.latest(), now + minute)
  assert.equal(store.family().assigned, null)
  store.db.close()
})
test('Напоминания после записи идут выбранному родителю, а в режиме сброса снова обоим', async (t) => {
  const store = reminders()
  roles(store)
  store.mutate(one, 'assign', 'assign', assignment(store, 'mom'), now)
  let clock = now
  const hits = []
  const worker = new Delivery(
    store,
    c.url,
    async (_, body) => hits.push(body.chat_id),
    () => clock,
  )
  t.after(() => {
    worker.stop()
    store.db.close()
  })
  for (const offset of [165, 180, 240]) {
    clock = now + offset * minute
    await worker.flush()
  }
  assert.deepEqual(hits, [two, two, two])
  store.mutate(two, 'later', 'snooze', { revision: store.family().revision }, clock)
  clock += 15 * minute
  await worker.flush()
  assert.deepEqual(hits, [two, two, two, two])
  store.mutate(one, 'new', 'add', { ml: 100 }, clock)
  clock += 180 * minute
  await worker.flush()
  assert.deepEqual(hits.slice(4), [two])
  changeSettings(store, { resetAssignee: true })
  store.mutate(two, 'resetOnFeed', 'add', { ml: 120 }, clock)
  clock += 180 * minute
  await worker.flush()
  assert.deepEqual(hits.slice(5), [one, two])
})
test('Переназначение и отмена после срока не дублируют отправку, личное отключение сохраняется', async (t) => {
  const store = reminders()
  roles(store)
  const clock = now + 180 * minute
  const hits = []
  const worker = new Delivery(
    store,
    c.url,
    async (_, body) => hits.push(body.chat_id),
    () => clock,
  )
  t.after(() => {
    worker.stop()
    store.db.close()
  })
  store.mutate(two, 'choose', 'assign', assignment(store, 'dad'), now)
  const { family, personal } = store.snapshot(one, now, true)
  store.mutate(one, 'mute', 'settings', { family, personal: { ...personal, enabled: false } }, now)
  await worker.flush()
  assert.deepEqual(hits, [])
  store.mutate(one, 'switch', 'assign', assignment(store, 'mom'), clock)
  await worker.flush()
  store.mutate(one, 'clear', 'assign', assignment(store, null), clock)
  await worker.flush()
  assert.deepEqual(hits, [two])
})
test('Смена аккаунтов во время отправки сохраняет роль и перенаправляет напоминание после 429', async (t) => {
  const store = reminders()
  roles(store)
  store.mutate(one, 'assign', 'assign', assignment(store, 'mom'), now)
  let clock = now + 180 * minute
  const hits = []
  const worker = new Delivery(
    store,
    c.url,
    async (_, body) => {
      hits.push(body.chat_id)
      if (hits.length === 1) {
        roles(store, { mom: one, dad: two })
        throw new TelegramError(429, 30)
      }
    },
    () => clock,
  )
  t.after(() => {
    worker.stop()
    store.db.close()
  })
  await worker.flush()
  clock += minute
  await worker.flush()
  assert.equal(store.family().assigned, 'mom')
  assert.deepEqual(hits, [two, one])
  roles(store, null)
  assert.equal(store.family().assigned, null)
  await worker.flush()
  assert.deepEqual(hits, [two, one, two])
})
test('Предварительное, 429, независимая доставка, повтор и отсрочка', async () => {
  const store = reminders()
  let clock = now + 165 * minute
  const hits = []
  const worker = new Delivery(
    store,
    c.url,
    async (method, body) => {
      hits.push(body.chat_id)
      if (hits.length === 3) throw new TelegramError(429, 30)
      return {}
    },
    () => clock,
  )
  await worker.flush()
  assert.deepEqual(hits, [one, two])
  clock += 15 * minute
  await worker.flush()
  assert.deepEqual(hits, [one, two, one, two])
  clock += 30000
  await worker.flush()
  assert.equal(hits[4], one)
  clock += 60 * minute
  await worker.flush()
  assert.equal(hits.length, 7)
  const revision = store.family().revision
  store.mutate(one, 'snooze', 'snooze', { revision }, clock)
  assert.equal(store.family().snoozeUntil, clock + 15 * minute)
  assert.throws(() => store.mutate(two, 'stale', 'snooze', { revision }, clock))
  worker.stop()
})
test('После перезапуска пропускаются устаревшие предупреждения и неопределённые доставки', async () => {
  const store = reminders()
  store.db.exec("UPDATE jobs SET status='sending' WHERE uid='101' AND kind='main'")
  let count = 0
  for (let i = 0; i < 2; i++) {
    const worker = new Delivery(
      store,
      c.url,
      async () => {
        count++
        throw Error()
      },
      () => now + 181 * minute,
    )
    await worker.flush()
    worker.stop()
  }
  assert.equal(count, 1)
  assert.equal(store.db.prepare("SELECT count(*) n FROM jobs WHERE status='uncertain'").get().n, 2)
})
test('Снимок V1, ошибка в конце импорта, повтор, копирование и восстановление SQLite', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'zhrat-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'test.sqlite')
  const store = new Store(file, c.ids)
  const save = (table, rows) => writeFileSync(join(folder, table + '.csv'), rows.join('\n'))
  const time = new Date(now).toISOString()
  save('Users', [
    'telegram_user_id,chat_id,display_name,notifications_enabled,partner_updates_enabled,created_at_utc',
    ...c.ids.map((id) => [id, id, 'Test' + id, true, false, time].join(',')),
  ])
  save('Settings', [
    'key,value',
    'interval,180',
    'volumes,"[60,90,120,150]"',
    'schedule,"{""revision"":1,""snoozeUntil"":null}"',
  ])
  save('Feedings', [
    'id,fed_at_utc,volume_ml,created_by,created_at_utc,updated_at_utc,comment,source_update_id,deleted_at_utc',
    ['f1', time, 90, one, time, time, '', 1, ''].join(','),
    ['f2', time, 150, two, time, time, '', 2, time].join(','),
  ])
  const header =
    'reminder_key,feeding_id,revision,recipient_id,scheduled_at_utc,status,attempts,sent_at_utc,last_error_code'
  save('ReminderDeliveries', [header, 'f1/1/101/1,f1,1,101,bad,sent,1,bad,'])
  assert.throws(() => importSheets(store, folder), /строка 2/)
  assert.equal(store.list().length, 0)
  save('ReminderDeliveries', [header, ['f1/1/101/1', 'f1', 1, 101, time, 'sent', 1, time, ''].join(',')])
  const report = importSheets(store, folder)
  assert.equal(report.active, 1)
  assert.equal(report.deleted, 1)
  assert.equal(store.user(one).registered, false)
  assert.equal(importSheets(store, folder).alreadyImported, true)
  assert.equal(store.db.prepare("SELECT status FROM jobs WHERE kind='main'").get().status, 'sent')
  const copy = await makeBackup(file, c.ids)
  store.db.close()
  const target = join(folder, 'restored.sqlite')
  assert.throws(() => restore(target, ['303', '404'], copy))
  assert.equal(existsSync(target), false)
  restore(target, c.ids, copy)
  assert.equal(readdirSync(join(folder, 'backups')).length, 1)
  assert.ok(readdirSync(folder).every((name) => !name.includes('.tmp')))
  assert.throws(() => restore(target, c.ids, copy))
  const restored = new Store(target, c.ids)
  assert.equal(restored.latest().ml, 90)
  restored.db.close()
})
