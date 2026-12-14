export const minute = 60_000
export const day = 1440 * minute
export const defaults = {
  zone: 'Europe/Moscow',
  interval: 180,
  nightMinutes: 240,
  nightStart: '00:00',
  nightEnd: '08:00',
  volumes: [90, 120, 150, 180],
  snooze: 15,
  repeat: false,
  resetAssignee: false,
}
export type Settings = typeof defaults
export type Schedule = Pick<Settings, 'zone' | 'interval' | 'nightMinutes' | 'nightStart' | 'nightEnd'>
export type Role = 'mom' | 'dad'
export type Parents = Record<Role, string>
export type Account = { id: string; name: string; enabled: boolean; self: boolean }
export type Family = Settings & {
  parents: Parents | null
  assigned: Role | null
  assignmentVersion: number
  version: number
  revision: number
  manual: number | null
  snoozeUntil: number | null
  generation: number
}
export type Personal = { enabled: boolean; advance: boolean; partner: boolean; version: number }
export type Feeding = {
  id: string
  time: number
  ml: number
  author: string
  created: number
  updated: number
  note: string
  version: number
}
export type Snapshot = {
  accounts: Account[]
  profile: import('./nutrition.js').Profile
  family: Family
  personal: Personal
  now: number
  me: string
  registered: boolean
  latest: Feeding | null
  recent: Feeding[]
  days: { date: string; total: number; count: number }[]
  demo: boolean
}
export type Outcome = { id?: string; version?: number; similar?: string }
export class Problem extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}
export function check(ok: unknown, message = 'Проверьте введённые данные.', status = 400): asserts ok {
  if (!ok) throw new Problem(message, status)
}
export function integer(n: unknown, max = Number.MAX_SAFE_INTEGER): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= max
}
export function scheduleError({ interval, nightMinutes, nightStart, nightEnd }: Schedule) {
  if (!integer(interval, 1440) || !integer(nightMinutes, 1440))
    return 'Укажите оба интервала в целых минутах от 1 до 1440.'
  if (![nightStart, nightEnd].every((t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))
    return 'Проверьте границы ночи.'
  return nightStart === nightEnd ? 'Начало и конец ночи должны различаться.' : ''
}
export function settings(input: Settings): Settings {
  const { zone, interval, nightMinutes, nightStart, nightEnd, volumes, snooze, repeat, resetAssignee } =
    input
  check(
    typeof zone === 'string' && (zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(zone)),
    'Проверьте часовой пояс.',
  )
  const error = scheduleError(input)
  check(!error, error)
  check(integer(snooze, 1440), 'Укажите от 1 до 1440 минут.')
  check(
    Array.isArray(volumes) &&
      volumes.length === 4 &&
      volumes.every((v) => integer(v)) &&
      new Set(volumes).size === 4,
    'Нужны четыре разных объёма в мл.',
  )
  check(typeof repeat === 'boolean' && typeof resetAssignee === 'boolean')
  return { zone, interval, nightMinutes, nightStart, nightEnd, volumes, snooze, repeat, resetAssignee }
}
const formatters = new Map<string, Intl.DateTimeFormat>()
export function local(time: number, zone: string) {
  let formatter = formatters.get(zone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('ru-RU', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formatters.set(zone, formatter)
  }
  // Keep the API and storage representation independent of locale punctuation and field order.
  const parts = Object.fromEntries(formatter.formatToParts(time).map(({ type, value }) => [type, value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}
export function shift(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00Z') + day * days).toISOString().slice(0, 10)
}
// Different offsets around a DST change can yield zero or two matches for a wall clock time.
export function instant(input: string, zone: string) {
  check(typeof input === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(input))
  const wall = Date.parse(input.replace(' ', 'T') + 'Z')
  check(Number.isFinite(wall))
  const matches = new Set<number>()
  for (const sample of [wall - 1.5 * day, wall, wall + 1.5 * day]) {
    const offset = Date.parse(local(sample, zone).replace(' ', 'T') + 'Z') - sample
    if (local(wall - offset, zone) === input) matches.add(wall - offset)
  }
  check(matches.size === 1, 'Это местное время пропущено или неоднозначно. Выберите другое время.')
  return [...matches][0]
}
export function automatic(time: number, s: Schedule) {
  const at = local(time, s.zone).slice(11)
  const night =
    s.nightStart < s.nightEnd
      ? at >= s.nightStart && at < s.nightEnd
      : at >= s.nightStart || at < s.nightEnd
  return time + (night ? s.nightMinutes : s.interval) * minute
}
export function due(time: number, s: Family) {
  return s.manual ?? automatic(time, s)
}
export function receivesReminder(f: Family, uid: string) {
  return !f.assigned || f.parents?.[f.assigned] === uid
}
export function metrics(rows: Feeding[]) {
  const count = rows.length
  const total = rows.reduce((sum, row) => sum + row.ml, 0)
  const times = rows.map((row) => row.time)
  return {
    count,
    total,
    mean: count ? Math.round(total / count) : null,
    interval:
      count > 1 ? Math.round((Math.max(...times) - Math.min(...times)) / (count - 1) / minute) : null,
  }
}
export function summarize(rows: Feeding[], now: number, zone: string) {
  const today = local(now, zone).slice(0, 10)
  const days = Array.from({ length: 30 }, (_, i) => ({ date: shift(today, -i), total: 0, count: 0 }))
  const byDate = new Map(days.map((entry) => [entry.date, entry]))
  for (const row of rows) {
    if (row.time > now) continue
    const entry = byDate.get(local(row.time, zone).slice(0, 10))
    if (entry) {
      entry.total += row.ml
      entry.count++
    }
  }
  return days
}
export function csv(rows: Feeding[], zone: string) {
  function cell(value: string | number) {
    let text = String(value)
    if (/^[\p{White_Space}\p{Cf}]*[=+\-@\t\r\n＝＋－＠]/u.test(text)) text = "'" + text
    return '"' + text.replaceAll('"', '""') + '"'
  }
  const lines = [
    ['ID', 'Время UTC', 'Местное время', 'Часовой пояс', 'Мл', 'Автор', 'Комментарий'],
    ...rows.map((r) => [
      r.id,
      new Date(r.time).toISOString(),
      local(r.time, zone),
      zone,
      r.ml,
      r.author,
      r.note,
    ]),
  ]
  return '\uFEFF' + lines.map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n'
}
