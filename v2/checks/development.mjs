import test from 'node:test'
import assert from 'node:assert/strict'
import { currentWeek, weekDates } from '../dist/development.js'
import { dateLabel } from '../dist/dates.js'
import { local, shift } from '../dist/domain.js'
import { sources, tones, weeks } from '../dist/weeks.js'

test('53 полные недели от рождения, в том числе в високосном году', () => {
  for (const birth of ['2024-02-29', '2025-12-31']) {
    assert.equal(currentWeek('', birth), null)
    assert.equal(currentWeek(birth, shift(birth, -1)), null)
    for (let i = 0; i < 53 * 7; i++) {
      const expected = Math.floor(i / 7) + 1
      const date = shift(birth, i)
      assert.equal(currentWeek(birth, date), expected)
      const { start, end } = weekDates(birth, expected)
      assert.ok(start <= date && date <= end)
      assert.equal(shift(start, 6), end)
    }
    assert.equal(currentWeek(birth, shift(birth, 371)), null)
  }
  assert.equal(currentWeek('2024-02-29', '2025-02-28'), 53)
  assert.equal(currentWeek('2025-12-31', '2026-12-31'), 53)
})

test('Переход к следующей неделе в полночь семьи, включая перевод часов и смену года', () => {
  for (const [birth, zone, iso] of [
    ['2026-12-25', 'Europe/Moscow', '2026-12-31T21:00Z'],
    ['2026-03-03', 'America/New_York', '2026-03-10T04:00Z'],
    ['2026-10-27', 'America/New_York', '2026-11-03T05:00Z'],
  ]) {
    const at = (time) => currentWeek(birth, local(time, zone).slice(0, 10))
    assert.equal(at(Date.parse(iso) - 1), 1)
    assert.equal(at(Date.parse(iso)), 2)
  }
  const range = weekDates('2026-12-29', 1)
  assert.equal(dateLabel(range.start), '29.12.2026')
  assert.equal(dateLabel(range.end), '04.01.2027')
})

test('У каждой недели своё название, короткие блоки с идеями и проверяемые ссылки', () => {
  assert.equal(weeks.length, 53)
  assert.equal(new Set(weeks.map((week) => week.title)).size, weeks.length)
  assert.deepEqual(new Set(weeks.map((week) => week.tone)), new Set(Object.keys(tones)))
  assert.ok(weeks.some((week) => week.blocks.length > 2))
  for (const { title, refs, blocks } of weeks) {
    assert.ok(title.trim() && refs.length > 0)
    for (const id of refs) {
      const [label, url] = sources[id]
      assert.ok(label.trim())
      assert.equal(new URL(url).protocol, 'https:')
    }
    assert.ok(blocks.length >= 2, title)
    assert.ok(blocks.flat().join(' ').split(/\s+/).length <= 220, title)
    for (const [heading, fact, idea] of blocks) {
      assert.ok(heading.trim() && fact.trim() && idea.trim(), title)
    }
    if (blocks.some(([heading]) => heading.includes('скачок роста'))) {
      assert.ok(refs.includes('first') || refs.includes('spurts'), title)
    }
  }
})
