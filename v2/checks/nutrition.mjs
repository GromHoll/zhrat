import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaults, instant, shift } from '../dist/domain.js'
import {
  dailyGuide,
  emptyProfile,
  nutrition,
  schedulePreview,
  updateProfile,
} from '../dist/nutrition.js'
import { Store } from '../dist/store.js'
import { makeApp } from '../dist/api.js'
import { config } from '../dist/auth.js'
import { makeBackup } from '../dist/backup.js'

const today = '2026-05-31'
const time = (hhmm) => instant(today + ' ' + hhmm, defaults.zone)
const now = time('19:00')
const data = {
  version: 0,
  birth: '2026-02-28',
  birthWeight: 3250,
  mode: 'auto',
  diet: 'formula',
  eligible: true,
  manual: null,
}
function profile(changes = {}, date = today) {
  return updateProfile(emptyProfile(), 'profile', { ...data, grams: 5040, date, ...changes }, date)
}
function state(overrides = {}) {
  return {
    now,
    profile: profile(),
    family: defaults,
    recent: [
      { time: time('15:00'), ml: 90 },
      { time: time('02:45'), ml: 120 },
      { time: time('00:00') - 60000, ml: 110 },
    ],
    ...overrides,
  }
}
test('Возраст по календарю, включая 29 февраля и короткий месяц', () => {
  const birth = '2023-12-31'
  for (const [date, factor] of [
    ['2024-01-09', null],
    ['2024-01-10', 5],
    ['2024-02-28', 5],
    ['2024-02-29', 6],
    ['2024-04-29', 6],
    ['2024-04-30', 7],
    ['2024-06-29', 7],
    ['2024-06-30', null],
  ]) {
    const ref = dailyGuide(profile({ birth, grams: 4200 }, date), date)
    assert.equal(ref.daily, factor ? 4200 / factor : null, date)
  }
})
test('Режимы и ограничения авторасчёта, срок взвешивания, округление', () => {
  assert.equal(dailyGuide(emptyProfile(), today).daily, null)
  for (const changes of [
    { diet: 'mixed' },
    { diet: 'other' },
    { diet: 'solids' },
    { eligible: false },
    { mode: 'off' },
    { grams: undefined },
    { grams: 5761 },
  ]) {
    assert.equal(dailyGuide(profile(changes), today).daily, null)
  }
  assert.equal(dailyGuide(profile({ grams: 5760 }), today).daily, 960)
  const p = profile({ grams: 5043 })
  assert.equal(dailyGuide(p, today).daily, 841)
  // The baby turns four months old while this measurement is still current.
  assert.equal(dailyGuide(p, shift(today, 30)).daily, 720)
  assert.equal(dailyGuide(p, shift(today, 31)).daily, null)
  const manual = profile({ mode: 'manual', manual: 750, diet: 'mixed', birth: today, grams: undefined })
  assert.equal(dailyGuide(manual, today).daily, 750)
})
test('Средняя порция считается от первой записи и сохраняется при изменении объёма и напоминания', () => {
  const ref = nutrition(state())
  assert.deepEqual(ref.slots, ['02:45', '06:45', '10:45', '13:45', '16:45', '19:45', '22:45'])
  assert.deepEqual([ref.daily, ref.each], [840, 120])
  const other = state()
  other.recent[0].ml = 180
  other.family = { ...defaults, manual: time('17:00'), snoozeUntil: time('17:15') }
  assert.deepEqual(nutrition(other), ref)
  const crossing = nutrition(
    state({
      family: {
        ...defaults,
        nightStart: '22:00',
        nightEnd: '06:00',
        interval: 185,
        volumes: [90, 110, 130, 165],
      },
    }),
  )
  assert.deepEqual(crossing.slots, ['02:45', '06:45', '09:50', '12:55', '16:00', '19:05', '22:10'])
})

test('При 810 из 843 мл на последнее кормление предлагается 90 мл', () => {
  const recent = [
    ['00:08', 120], ['04:08', 120], ['08:08', 120], ['11:08', 120],
    ['14:08', 90], ['17:08', 120], ['20:08', 120],
  ].reverse().map(([at, ml]) => ({ time: time(at), ml }))
  const s = state({ now: time('22:35'), profile: profile({ grams: 5058 }), recent })
  const guide = nutrition(s)
  assert.deepEqual([guide.daily, guide.each, guide.suggested], [843, 105, 90])
  for (const ml of [33, 90]) {
    assert.equal(nutrition({ ...s, recent: [{ time: s.now, ml }, ...recent] }).suggested, null)
  }
})

test('Подсказка балансирует готовые объёмы после каждой записи', () => {
  const recent = [{ time: time('00:00') - 60000, ml: 180 }]
  const s = state({ family: { ...defaults, nightMinutes: 180 }, profile: profile({ grams: 5058 }), recent })
  for (const [i, ml] of [120, 90, 120, 90, 120, 90, 120, 90].entries()) {
    const now = time('00:15') + i * 180 * 60000
    assert.equal(nutrition({ ...s, now }).suggested, ml)
    recent.unshift({ time: now, ml })
  }
  assert.equal(recent.slice(0, -1).reduce((sum, r) => sum + r.ml, 0), 840)
})

test('Прогноз от текущего времени исключает следующую полночь, а при равенстве выбирается меньшая кнопка', () => {
  const recent = [
    ['00:08', 120], ['04:08', 120], ['08:08', 120], ['11:08', 120], ['14:08', 90], ['17:08', 90],
  ].reverse().map(([at, ml]) => ({ time: time(at), ml }))
  const s = state({ profile: profile({ grams: 5058 }), recent })
  assert.equal(nutrition({ ...s, now: time('20:59') }).suggested, 90)
  assert.equal(nutrition({ ...s, now: time('21:00') }).suggested, 120)
  const midnight = time('23:59') + 60000
  const family = { ...defaults, volumes: [180, 120, 90, 150] }
  assert.equal(nutrition(state({ family, now: midnight, recent })).suggested, 90)
})

test('Полночь, пропущенное начало дня и крайние интервалы не дают завышенной порции', () => {
  for (const overrides of [
    { recent: [] },
    { recent: [{ time: time('08:00') }] },
    { family: { ...defaults, nightMinutes: 1440 } },
    { family: { ...defaults, interval: 1, nightMinutes: 1 }, recent: [{ time: time('00:00') }] },
  ]) {
    const r = nutrition(state(overrides))
    assert.equal(r.daily, 840)
    assert.equal(r.each, null)
    assert.equal(r.suggested, null)
  }
})
test('Прогноз на неделю продолжает расписание через полночь и округляет только итоговую порцию', () => {
  const current = state()
  const baseline = nutrition(current)
  const estimate = schedulePreview(current, defaults)
  assert.equal(estimate.start, '02:45')
  assert.equal(estimate.hasFirst, true)
  assert.equal(estimate.total, 52)
  assert.equal(estimate.perDay, 52 / 7)
  assert.equal(estimate.daily, 840)
  assert.equal(estimate.each, 113)
  const crossing = schedulePreview(current, { ...defaults, nightStart: '22:30', nightEnd: '07:00' })
  assert.deepEqual([crossing.total, crossing.perDay, crossing.each], [49, 7, 120])
  const shorter = schedulePreview(current, { ...defaults, nightMinutes: 180 })
  assert.deepEqual([shorter.total, shorter.perDay, shorter.each], [56, 8, 105])
  const longer = schedulePreview(current, { ...defaults, interval: 240 })
  assert.deepEqual([longer.total, longer.perDay, longer.each], [42, 6, 140])
  assert.deepEqual(nutrition(current), baseline)
  assert.equal(baseline.each, 120)
})
test('Без записей доступен прогноз от текущего времени, без ориентира видна только частота', () => {
  const manual = profile({ mode: 'manual', manual: 750, grams: undefined })
  const draft = { ...defaults, nightMinutes: 180 }
  const estimate = schedulePreview(state({ recent: [], profile: manual }), draft)
  assert.deepEqual(
    [estimate.start, estimate.hasFirst, estimate.perDay, estimate.each],
    ['19:00', false, 8, 94],
  )
  const noGuide = schedulePreview(state({ profile: emptyProfile(), recent: [] }), draft)
  assert.equal(noGuide.perDay, 8)
  assert.equal(noGuide.each, null)
  assert.match(noGuide.reason, /профиле/)
  const noWeight = schedulePreview(state({ profile: profile({ grams: undefined }) }), draft)
  assert.equal(noWeight.each, null)
  assert.match(noWeight.reason, /взвешивание/)
  const changedZone = schedulePreview(state(), { ...draft, zone: 'UTC' })
  assert.equal(changedZone.start, '12:00')
})
test('Прогноз скрыт для незаполненных полей, а порция ограничена как на главной', () => {
  for (const change of [
    { interval: NaN },
    { interval: 0 },
    { nightMinutes: 1.5 },
    { nightMinutes: 1441 },
    { nightEnd: '00:00' },
  ]) {
    const result = schedulePreview(state(), { ...defaults, ...change })
    assert.ok(result.error)
    assert.equal(result.perDay, undefined)
  }
  for (const interval of [1, 1440]) {
    const result = schedulePreview(state(), { ...defaults, interval, nightMinutes: interval })
    assert.equal(result.perDay, 1440 / interval)
    assert.equal(result.each, null)
  }
})
test('Прошлые дни используют вес и режим на дату, без переноса будущих измерений', () => {
  const earlier = shift(today, -10)
  let p = profile({ grams: 4800 }, earlier)
  const mid = shift(today, -5)
  p = updateProfile(p, 'weigh', { version: 1, date: today, grams: 5100 }, today)
  p = updateProfile(p, 'weigh', { version: 2, date: mid, grams: 4920 }, today)
  assert.deepEqual(
    [earlier, mid, today].map((d) => dailyGuide(p, d).daily),
    [800, 820, 850],
  )
  assert.equal(dailyGuide(p, shift(earlier, -1)).daily, null)
  p = updateProfile(p, 'profile', { ...data, version: 3, mode: 'manual', manual: 700 }, today)
  assert.deepEqual(
    [earlier, mid, today].map((d) => dailyGuide(p, d).daily),
    [800, 820, 700],
  )
  p = updateProfile(p, 'profile', { ...data, version: 4, mode: 'off' }, today)
  assert.equal(dailyGuide(p, today).daily, null)
  assert.equal(dailyGuide(p, mid).daily, 820)
})
test('Валидация профиля, невозможных дат и конфликтов при редактировании', () => {
  for (const changes of [
    { birth: '2026-02-29' },
    { birth: 'bad' },
    { birth: shift(today, 1) },
    { mode: 'manual' },
    { mode: 'unknown' },
    { eligible: 1 },
    { birthWeight: -5 },
    { grams: 3.4 },
    { grams: '4000' },
    { date: '2026-02-27' },
    { date: shift(today, 1) },
  ])
    assert.throws(() => profile(changes))
  const p = profile()
  const row = { version: 1, grams: 4900, date: today }
  assert.throws(() => updateProfile(p, 'weigh', row, today))
  assert.throws(() => updateProfile(p, 'removeWeight', { version: 1 }, today))
  const edited = updateProfile(p, 'weigh', { ...row, previous: today, date: shift(today, -1) }, today)
  assert.equal(dailyGuide(edited, today).daily, 817)
  assert.throws(() => updateProfile(edited, 'profile', { ...data, birth: today, version: 2 }, today))
  const removed = updateProfile(
    edited,
    'removeWeight',
    { version: 2, previous: shift(today, -1) },
    today,
  )
  assert.equal(dailyGuide(removed, today).daily, null)
  assert.equal(removed.birthWeight, data.birthWeight)
})
test('Оба родителя видят профиль, повтор запроса безопасен, конфликт не меняет запись или напоминание', async (t) => {
  const c = config(true)
  const db = new Store(':memory:', c.ids)
  db.mutate(c.ids[0], 'sample', 'add', { ml: 120 }, now)
  const before = db.family()
  const app = await makeApp(c, db, () => now)
  t.after(async () => {
    await app.close()
    db.db.close()
  })
  async function login(suffix) {
    const res = await app.inject({
      url: '/api/session' + suffix,
      method: 'POST',
      headers: { 'x-zhrat': '1' },
      payload: {},
    })
    assert.equal(res.statusCode, 200)
    return res.headers['set-cookie'].split(';')[0]
  }
  const a = await login(''),
    b = await login('?second=1')
  function call(method, path, cookie, payload, key = randomUUID()) {
    return app.inject({
      method,
      url: '/api/' + path + (cookie === b ? '?second=1' : ''),
      headers: { cookie, 'x-zhrat': '1', 'idempotency-key': key },
      payload,
    })
  }
  assert.equal((await call('PATCH', 'profile', '', data)).statusCode, 401)
  assert.equal((await call('PATCH', 'profile', a, data)).statusCode, 200)
  const row = { date: today, grams: 5040, version: 1 }
  const key = randomUUID()
  for (let i = 0; i < 2; i++) assert.equal((await call('PUT', 'weights', b, row, key)).statusCode, 200)
  assert.equal((await call('PUT', 'weights', a, { ...row, grams: 5555 })).statusCode, 409)
  const snapshot = (await call('GET', 'status', a)).json()
  assert.equal(snapshot.profile.weights.length, 1)
  assert.equal(nutrition(snapshot).daily, 840)
  assert.equal((await call('DELETE', 'weights', a, { version: 2, previous: today })).statusCode, 200)
  assert.equal((await call('GET', 'status', b)).json().profile.weights.length, 0)
  assert.deepEqual(db.family(), { ...before, generation: before.generation + 3 })
})
test('Старая база без профиля, перезапуск и копия SQLite сохраняют кормления и историю веса', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'zhrat-profile-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'sample.sqlite')
  const { ids } = config(true)
  const initial = new Store(file, ids)
  initial.mutate(ids[0], 'feeding', 'add', { ml: 110 }, now)
  assert.equal(initial.read('profile'), undefined)
  initial.db.close()
  const db = new Store(file, ids)
  assert.deepEqual(db.snapshot(ids[1], now, false).profile, emptyProfile())
  db.mutate(ids[1], 'setup', 'profile', { ...data, date: today, grams: 5040 }, now)
  db.db.close()
  const copy = await makeBackup(file, ids)
  for (const path of [file, copy]) {
    const restored = new Store(path, ids)
    try {
      const s = restored.snapshot(ids[0], now, false)
      assert.equal(s.latest.ml, 110)
      assert.equal(nutrition(s).daily, 840)
      assert.deepEqual(s.profile, profile())
    } finally {
      restored.db.close()
    }
  }
})
