import { local, shift } from './domain.js'

export function dateLabel(date: string) {
  return date.slice(8, 10) + '.' + date.slice(5, 7) + '.' + date.slice(0, 4)
}

export function dateTimeLabel(time: number, zone: string) {
  const stamp = local(time, zone)
  return dateLabel(stamp) + ' ' + stamp.slice(11)
}

export function when(time: number, zone: string, now: number) {
  const stamp = local(time, zone)
  const today = local(now, zone).slice(0, 10)
  if (stamp.startsWith(today)) return stamp.slice(11)
  return (stamp.startsWith(shift(today, 1)) ? 'Завтра' : dateLabel(stamp)) + ' ' + stamp.slice(11)
}

export const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
export const months = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
]
export const twoDigits = (n: number) => String(n).padStart(2, '0')

export function timeFromDigits(hour: string, minute: string) {
  if (!/^\d{1,2}$/.test(hour) || !/^\d{1,2}$/.test(minute)) return null
  if (Number(hour) > 23 || Number(minute) > 59) return null
  return twoDigits(Number(hour)) + ':' + twoDigits(Number(minute))
}

export function wheelValue(index: number, count: number) {
  return ((index % count) + count) % count
}

// Calendar dates are civil days in the family zone, independent of the device's UTC offset.
export function monthGrid(month: string) {
  const first = new Date(month + '-01T00:00Z')
  const offset = (first.getUTCDay() + 6) % 7
  const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return { offset, days: Array.from({ length: count }, (_, i) => month + '-' + twoDigits(i + 1)) }
}
