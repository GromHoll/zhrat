import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dateLabel,
  dateTimeLabel,
  monthGrid,
  months,
  timeFromDigits,
  twoDigits,
  weekdays,
  wheelValue,
  when,
} from '../dist/dates.js'
import { instant, local, minute } from '../dist/domain.js'
import { Store } from '../dist/store.js'
import { incoming, Delivery } from '../dist/telegram.js'

test('Полночь по времени семьи, смена года и 24-часовой формат независимо от локали устройства', () => {
  const zone = 'Europe/Moscow'
  const midnight = Date.parse('2026-12-31T21:00:00Z')
  assert.equal(dateTimeLabel(midnight - minute, zone), '31.12.2026 23:59')
  assert.equal(dateTimeLabel(midnight, zone), '01.01.2027 00:00')
  assert.equal(dateTimeLabel(midnight, 'UTC'), '31.12.2026 21:00')
  assert.equal(dateTimeLabel(midnight, 'Asia/Kathmandu'), '01.01.2027 02:45')
  assert.equal(when(midnight, zone, midnight - minute), 'Завтра 00:00')
  assert.equal(when(midnight, zone, midnight), '00:00')
  assert.equal(when(midnight - minute, zone, midnight), '31.12.2026 23:59')
  assert.equal(local(midnight, zone), '2027-01-01 00:00')
  for (let h = 0; h < 24; h++) {
    const time = midnight + (60 * h + 5) * minute
    assert.equal(when(time, zone, midnight), twoDigits(h) + ':05')
    assert.equal(instant(local(time, zone), zone), time)
  }
})

test('Колёса времени проходят через ноль в обе стороны без потери точности', () => {
  for (const count of [24, 60]) {
    assert.equal(wheelValue(-1, count), count - 1)
    assert.equal(wheelValue(count, count), 0)
    for (let i = 0; i < count; i++) {
      assert.equal(wheelValue(count + i, count), i)
      assert.equal(wheelValue(2 * count + i, count), i)
    }
  }
})

test('С клавиатуры принимаются только часы 0–23 и минуты 0–59', () => {
  assert.equal(timeFromDigits('0', '0'), '00:00')
  assert.equal(timeFromDigits('7', '03'), '07:03')
  assert.equal(timeFromDigits('23', '59'), '23:59')
  for (const [h, m] of [
    ['', '30'],
    ['11', ''],
    ['24', '00'],
    ['12', '60'],
    ['1a', '5'],
    ['12', '002'],
  ]) {
    assert.equal(timeFromDigits(h, m), null)
  }
})

test('Календарь начинается с понедельника и учитывает високосные годы', () => {
  assert.deepEqual(weekdays, ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'])
  assert.equal(months[1], 'Февраль')
  assert.equal(monthGrid('2026-06').offset, 0)
  assert.equal(monthGrid('2026-02').offset, 6)
  assert.equal(monthGrid('2026-02').days.length, 28)
  assert.equal(monthGrid('1900-02').days.length, 28)
  assert.equal(dateLabel(monthGrid('2024-02').days.at(-1)), '29.02.2024')
  assert.equal(monthGrid('2026-12').days.at(-1), '2026-12-31')
})

test('Статус и напоминания Telegram показывают русские даты и время семьи', async (t) => {
  const db = new Store(':memory:', ['101', '202'])
  const now = Date.parse('2026-12-31T20:45:00Z')
  db.put('101', { ...db.user('101'), registered: true, advance: true })
  db.mutate('101', 'first', 'add', { ml: 100 }, now)
  incoming(
    db,
    {
      update_id: 1,
      message: { text: '/status', from: { id: 101 }, chat: { id: 101, type: 'private' } },
    },
    now,
  )
  const messages = []
  let clock = now + 165 * minute
  const worker = new Delivery(
    db,
    'https://test.example',
    async (_, body) => messages.push(body.text),
    () => clock,
  )
  t.after(() => {
    worker.stop()
    db.db.close()
  })
  await worker.flush()
  clock += 15 * minute
  await worker.flush()
  assert.equal(messages.length, 3)
  for (const message of messages) assert.match(message, /31\.12\.2026 23:45/)
  for (const message of messages.slice(0, 2)) assert.match(message, /01\.01\.2027 02:45/)
})
