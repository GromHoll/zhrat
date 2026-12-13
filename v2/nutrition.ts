import { automatic, check, integer, local, shift, type Snapshot } from './domain.js'

export type Weight = { date: string; grams: number }
export type Rule = {
  mode: 'off' | 'auto' | 'manual'
  diet: 'formula' | 'mixed' | 'solids' | 'other'
  eligible: boolean
  manual: number | null
}
export type Profile = {
  version: number
  birth: string
  birthWeight: number | null
  weights: Weight[]
  rules: (Rule & { date: string })[]
}
export const inactive: Rule = { mode: 'off', diet: 'other', eligible: false, manual: null }
export function emptyProfile(): Profile {
  return { version: 0, birth: '', birthWeight: null, weights: [], rules: [] }
}
function validDate(date: unknown, today: string): asserts date is string {
  check(
    typeof date === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(date) &&
      date >= '1900-01-01' &&
      date <= today &&
      Number.isFinite(Date.parse(date)) &&
      shift(date, 0) === date,
    'Проверьте дату. Будущие даты недоступны.',
  )
}
function validWeight(grams: unknown): asserts grams is number {
  check(integer(grams, 50000) && grams >= 100, 'Укажите вес в граммах от 100 до 50 000.')
}
export function updateProfile(
  old: Profile,
  action: 'profile' | 'weigh' | 'removeWeight',
  body: Record<string, unknown>,
  today: string,
): Profile {
  check(body.version === old.version, 'Профиль изменился. Откройте свежие данные.', 409)
  const next = { ...old, version: old.version + 1 }
  if (action === 'profile') {
    const { birth, birthWeight, mode, diet, eligible, manual } = body
    validDate(birth, today)
    if (birthWeight !== null) validWeight(birthWeight)
    check(
      old.weights.every((w) => w.date >= birth),
      'Есть взвешивание раньше указанной даты рождения.',
    )
    check(mode === 'off' || mode === 'manual' || mode === 'auto')
    check(diet === 'formula' || diet === 'mixed' || diet === 'solids' || diet === 'other')
    check(typeof eligible === 'boolean')
    check(manual === null || integer(manual, 5000), 'Проверьте объём за сутки в мл.')
    check(mode !== 'manual' || manual !== null, 'Задайте суточный объём.')
    next.birth = birth
    next.birthWeight = birthWeight
    const rule: Rule = { mode, diet, eligible: eligible && diet === 'formula', manual }
    // One rule per local day. Earlier days retain their original mode and manual amount.
    next.rules = old.rules.filter((r) => r.date !== today)
    next.rules.push({ ...rule, date: today })
    next.rules.sort((a, b) => a.date.localeCompare(b.date))
    if (body.grams === undefined) return next
    check(!old.weights.length, 'Для нового замера откройте историю веса.')
  }
  check(next.birth, 'Сначала укажите дату рождения в профиле.')
  const { date, grams, previous } = body
  if (action === 'removeWeight' || previous !== undefined) {
    check(action !== 'profile' && old.weights.some((w) => w.date === previous), 'Замер не найден.', 409)
    next.weights = old.weights.filter((w) => w.date !== previous)
    if (action === 'removeWeight') return next
  }
  validDate(date, today)
  check(date >= next.birth, 'Замер раньше даты рождения.')
  validWeight(grams)
  check(
    !next.weights.some((w) => w.date === date),
    'На эту дату уже есть замер. Измените его в истории веса.',
  )
  next.weights = [...next.weights, { date, grams }].sort((a, b) => a.date.localeCompare(b.date))
  return next
}

function anniversary(birth: string, months: number) {
  const d = new Date(birth)
  const day = d.getUTCDate()
  d.setUTCMonth(d.getUTCMonth() + months, 1)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(day, last))
  return d.toISOString().slice(0, 10)
}
export function dailyGuide(p: Profile, date: string) {
  const rule = p.rules.findLast((r) => r.date <= date) ?? inactive
  const weight = p.weights.findLast((w) => w.date <= date)
  let daily: number | null = null
  let factor: number | null = null
  let reason = ''
  if (rule.mode === 'off' || date < p.birth) reason = 'Ориентиры выключены.'
  else if (rule.mode === 'manual') daily = rule.manual
  else if (rule.diet !== 'formula' || !rule.eligible)
    reason = 'Авторасчёт доступен только для здоровых доношенных детей на смеси без прикорма.'
  else if (date < shift(p.birth, 10) || date >= anniversary(p.birth, 6))
    reason = 'Авторасчёт доступен с 11-го дня жизни до шести месяцев.'
  else if (!weight) reason = 'Добавьте взвешивание для расчёта.'
  else if (shift(weight.date, 30) < date) reason = 'Замеру больше 30 дней. Обновите вес.'
  else {
    factor = date < anniversary(p.birth, 2) ? 5 : date < anniversary(p.birth, 4) ? 6 : 7
    if (weight.grams / factor > 960)
      reason = 'Расчёт выше 960 мл за сутки. Уточните ориентир у педиатра.'
    else daily = Math.round(weight.grams / factor)
  }
  return { rule, weight, daily, factor, reason }
}
export function nutrition({ family, recent, profile, now }: Snapshot) {
  const today = local(now, family.zone).slice(0, 10)
  const guide = dailyGuide(profile, today)
  const slots: string[] = []
  const first = recent.findLast((r) => r.time <= now && local(r.time, family.zone).startsWith(today))
  if (guide.daily && first) {
    for (
      let time = first.time;
      local(time, family.zone).startsWith(today);
      time = automatic(time, family)
    )
      slots.push(local(time, family.zone).slice(11))
  }
  // An incomplete day should never turn into a very large suggested bottle.
  const average = guide.daily && slots.length ? guide.daily / slots.length : 0
  const [hours, minutes] = (slots[0] ?? '00:00').split(':').map(Number)
  const lateStart = hours * 60 + minutes >= Math.max(family.interval, family.nightMinutes)
  const each = !lateStart && average >= 1 && average <= 240 ? Math.round(average) : null
  const distances = family.volumes.map((v) => Math.abs(v - average))
  const closest = each ? family.volumes.filter((_, i) => distances[i] === Math.min(...distances)) : []
  return { ...guide, slots, each, closest, lateStart }
}
