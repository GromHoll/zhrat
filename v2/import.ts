import { parse } from 'csv-parse/sync'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { check, integer, settings, Problem, local, due } from './domain.js'
import { Store } from './store.js'

const headers = {
  Feedings:
    'id,fed_at_utc,volume_ml,created_by,created_at_utc,updated_at_utc,comment,source_update_id,deleted_at_utc',
  Users:
    'telegram_user_id,chat_id,display_name,notifications_enabled,partner_updates_enabled,created_at_utc',
  Settings: 'key,value',
  ReminderDeliveries:
    'reminder_key,feeding_id,revision,recipient_id,scheduled_at_utc,status,attempts,sent_at_utc,last_error_code',
}
type Row = Record<string, string>
function utc(text: string) {
  const time = Date.parse(text)
  check(Number.isFinite(time) && new Date(time).toISOString() === text, 'Некорректное время UTC.')
  return time
}
function bool(text: string) {
  check(/^(true|false|истина|ложь)$/i.test(text), 'Некорректный переключатель.')
  return /^(true|истина)$/i.test(text)
}
function number(text: string) {
  check(/^\d+$/.test(text) && integer(Number(text)), 'Ожидается положительное целое число.')
  return Number(text)
}
export function importSheets(store: Store, dir: string, sameBot = false) {
  const hash = createHash('sha256').update(String(sameBot))
  function read(name: keyof typeof headers) {
    const text = readFileSync(join(dir, name + '.csv'), 'utf8')
    hash.update(name).update(text)
    try {
      const data = parse(text, { bom: true, skip_empty_lines: true }) as string[][]
      const columns = data.shift()
      check(columns && columns.join(',') === headers[name], 'Проверьте заголовки.')
      return data.map((line) => Object.fromEntries(columns.map((key, i) => [key, line[i]])) as Row)
    } catch {
      throw new Problem(name + ' · Проверьте заголовки и формат CSV.')
    }
  }
  const input = {
    Users: read('Users'),
    Settings: read('Settings'),
    Feedings: read('Feedings'),
    ReminderDeliveries: read('ReminderDeliveries'),
  }
  const digest = hash.digest('hex')
  function each(name: keyof typeof input, apply: (row: Row) => void) {
    const seen = new Set<string>()
    input[name].forEach((row, index) => {
      try {
        const id = Object.values(row)[0]
        check(id && !seen.has(id), 'Пустой или повторный ключ.')
        seen.add(id)
        apply(row)
      } catch (error) {
        throw new Problem(
          name +
            ' · строка ' +
            (index + 2) +
            ' · ' +
            (error instanceof Problem ? error.message : 'Ошибка формата.'),
        )
      }
    })
  }
  return store.transaction(() => {
    const db = store.db
    const saved = store.read<string>('import')
    if (saved === digest) return { alreadyImported: true }
    check(
      !saved && !db.prepare('SELECT 1 FROM feedings UNION ALL SELECT 1 FROM operations LIMIT 1').get(),
      'Нужна пустая база для импорта.',
    )
    check(input.Users.length === 2, 'Проверьте число пользователей.')
    each('Users', (r) => {
      const uid = r.telegram_user_id
      check(
        store.ids.includes(uid) && (!r.chat_id || uid === r.chat_id),
        'Проверьте идентификаторы родителей.',
      )
      utc(r.created_at_utc)
      store.put(uid, {
        ...store.user(uid),
        registered: sameBot && !!r.chat_id,
        name: r.display_name || store.user(uid).name,
        enabled: bool(r.notifications_enabled),
        partner: bool(r.partner_updates_enabled),
      })
    })
    const family = store.family()
    const old: Record<string, unknown> = {}
    each('Settings', (r) => {
      check(
        ['zone', 'interval', 'volumes', 'snooze', 'repeat', 'schedule'].includes(r.key),
        'Неизвестный параметр.',
      )
      const value = JSON.parse(r.value)
      old[r.key] = value
      if (r.key === 'schedule') {
        check(
          value && integer(value.revision) && (value.snoozeUntil === null || integer(value.snoozeUntil)),
        )
        family.revision = value.revision
        family.snoozeUntil = value.snoozeUntil
      } else if (r.key === 'volumes') {
        check(
          Array.isArray(value) &&
            value.length >= 1 &&
            value.length <= 8 &&
            value.every((n) => integer(n)) &&
            new Set(value).size === value.length,
        )
        if (value.length === 4 && value.join(',') !== '60,90,120,150') family.volumes = value
      } else Object.assign(family, { [r.key]: value })
      settings(family)
    })
    store.put('family', family)
    const sourceIds = new Set<string>()
    const insert = db.prepare(
      'INSERT INTO feedings(id,time,ml,author,created,updated,note,source,deleted) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    each('Feedings', (r) => {
      check(
        /^[A-Za-z0-9_-]+$/.test(r.id) && store.ids.includes(r.created_by),
        'Проверьте ID записи и автора.',
      )
      check(r.comment.length <= 500, 'Слишком длинный комментарий.')
      number(r.source_update_id)
      check(!sourceIds.has(r.source_update_id), 'Повтор события Telegram.')
      sourceIds.add(r.source_update_id)
      insert.run(
        r.id,
        utc(r.fed_at_utc),
        number(r.volume_ml),
        r.created_by,
        utc(r.created_at_utc),
        utc(r.updated_at_utc),
        r.comment,
        r.source_update_id,
        r.deleted_at_utc ? utc(r.deleted_at_utc) : null,
      )
    })
    const latest = store.latest()
    each('ReminderDeliveries', (r) => {
      const rev = number(r.revision)
      const uid = r.recipient_id
      const part = r.reminder_key.split('/').pop()
      check(
        store.ids.includes(uid) && db.prepare('SELECT 1 FROM feedings WHERE id=?').get(r.feeding_id),
        'Проверьте ссылки доставки.',
      )
      check(
        (part === '1' || part === '2') && r.reminder_key === [r.feeding_id, rev, uid, part].join('/'),
        'Некорректный ключ доставки.',
      )
      check(
        ['sending', 'sent', 'uncertain', 'retry', 'failed'].includes(r.status),
        'Неизвестное состояние доставки.',
      )
      const at = utc(r.scheduled_at_utc)
      const sent = r.sent_at_utc ? utc(r.sent_at_utc) : null
      check(r.status !== 'sent' || sent, 'Нет времени доставки.')
      const attempts = number(r.attempts)
      if (latest?.id !== r.feeding_id || rev !== family.revision) return
      const kind = part === '1' ? 'main' : 'repeat'
      const status = r.status === 'sending' ? 'uncertain' : r.status === 'retry' ? 'pending' : r.status
      db.prepare(
        'INSERT INTO jobs(id,uid,kind,revision,at,status,attempts,sent,body) VALUES(?,?,?,?,?,?,?,?,?)',
      ).run([rev, uid, kind].join('/'), uid, kind, rev, at, status, attempts, sent, '')
    })
    store.put('import', digest)
    const all = store.list()
    const byDay: Record<string, number> = {}
    for (const row of all) {
      const date = local(row.time, family.zone).slice(0, 10)
      byDay[date] = (byDay[date] ?? 0) + row.ml
    }
    return {
      active: all.length,
      deleted: input.Feedings.length - all.length,
      users: input.Users.length,
      byDay,
      first: all.at(-1)?.time,
      last: latest?.time,
      original: { interval: old.interval, volumes: old.volumes },
      next: latest ? Math.max(family.snoozeUntil ?? 0, due(latest.time, family)) : null,
      settings: family,
    }
  })
}
