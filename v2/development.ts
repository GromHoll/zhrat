import { day, shift } from './domain.js'
import { weeks } from './weeks.js'

// Both inputs are civil dates in the family zone. DST must not shorten a week.
export function currentWeek(birth: string, today: string) {
  const week = 1 + Math.floor((Date.parse(today) - Date.parse(birth)) / (7 * day))
  return week >= 1 && week <= weeks.length ? week : null
}

export function weekDates(birth: string, week: number) {
  const start = shift(birth, (week - 1) * 7)
  return { start, end: shift(start, 6) }
}
