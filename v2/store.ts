import { DatabaseSync } from 'node:sqlite'
import { emptyProfile, updateProfile, type Profile } from './nutrition.js'
import { createHash, randomUUID } from 'node:crypto'
import {
  check,
  day,
  defaults,
  due,
  instant,
  integer,
  local,
  minute,
  receivesReminder,
  settings,
  summarize,
} from './domain.js'
import type { Family, Feeding, Personal, Snapshot, Outcome } from './domain.js'

export type Data = Record<string, unknown>
export type Job = {
  id: string
  uid: string
  kind: string
  revision: number
  at: number
  attempts: number
  body: string
}
export type User = Personal & { registered: boolean; name: string; account?: string }
const unassigned = { parents: null, assigned: null, assignmentVersion: 1 }
const conflict = 'Данные изменились. Проверьте свежую версию перед сохранением.'
const columns = 'id,time,ml,author,created,updated,note,version'
const order = ' ORDER BY time DESC,created DESC,rowid DESC'
export function object(body: unknown): Data {
  check(body && typeof body === 'object' && !Array.isArray(body))
  return body as Data
}
export class Store {
  db: DatabaseSync
  ids: string[]
  changed = () => {}
  constructor(file: string, ids: string[]) {
    this.ids = ids
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
    const schema = this.db.prepare('PRAGMA user_version').get()!.user_version
    check(schema === 0 || schema === 1, 'Неизвестная версия базы.')
    if (!schema)
      this.transaction(() => {
        this.db.exec(`
        CREATE TABLE state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE feedings(id TEXT PRIMARY KEY,time INTEGER NOT NULL, ml INTEGER NOT NULL CHECK(ml>0),
          author TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,note TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,deleted INTEGER,source TEXT);
        CREATE INDEX by_time ON feedings(time DESC,created DESC) WHERE deleted IS NULL;
        CREATE TABLE operations(key TEXT PRIMARY KEY,digest TEXT NOT NULL,result TEXT NOT NULL);
        CREATE TABLE jobs(id TEXT PRIMARY KEY,uid TEXT NOT NULL,kind TEXT NOT NULL,revision INTEGER NOT NULL,
          at INTEGER NOT NULL,status TEXT DEFAULT 'pending', attempts INTEGER DEFAULT 0,body TEXT NOT NULL,sent INTEGER);
        CREATE INDEX pending ON jobs(at) WHERE status='pending';
        PRAGMA user_version=1;
      `)
        this.put('family', {
          ...defaults,
          ...unassigned,
          version: 1,
          revision: 1,
          generation: 1,
          manual: null,
          snoozeUntil: null,
        })
        this.put('ids', ids)
      })
    check(
      JSON.stringify(this.read('ids')) === JSON.stringify(ids),
      'Состав пользователей отличается от настроек БД.',
    )
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  read<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM state WHERE key=?').get(key)
    return row ? JSON.parse(String(row.value)) : undefined
  }
  put(key: string, value: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO state VALUES(?,?)').run(key, JSON.stringify(value))
  }
  family(): Family {
    // Older databases may lack parent roles or the reset preference.
    return Object.assign({}, defaults, unassigned, this.read<Family>('family')!)
  }
  parents(input: unknown) {
    if (input === null) return null
    const { mom, dad } = object(input)
    check(
      typeof mom === 'string' &&
        typeof dad === 'string' &&
        mom !== dad &&
        this.ids.includes(mom) &&
        this.ids.includes(dad) &&
        this.user(mom).registered &&
        this.user(dad).registered,
      'Выберите два разных подключённых аккаунта.',
    )
    return { mom, dad }
  }
  user(uid: string): User {
    check(this.ids.includes(uid), 'Нет доступа.', 403)
    return (
      this.read<User>(uid) ?? {
        registered: false,
        name: 'Родитель ' + (this.ids.indexOf(uid) + 1),
        enabled: true,
        advance: false,
        partner: false,
        version: 1,
      }
    )
  }
  updateAccount(uid: string, name: string) {
    const user = this.user(uid)
    if (!name || !user.registered || user.account === name) return
    this.transaction(() => {
      this.put(uid, { ...user, account: name })
      const family = this.family()
      family.generation++
      this.put('family', family)
    })
    this.changed()
  }
  list(since = 0, limit = -1, until = Number.MAX_SAFE_INTEGER) {
    const rows = this.db
      .prepare(
        'SELECT ' +
          columns +
          ' FROM feedings WHERE deleted IS NULL AND time BETWEEN ? AND ?' +
          order +
          ' LIMIT ?',
      )
      .all(since, until, limit)
    const names = new Map(this.ids.map((id) => [id, this.user(id).name]))
    return (rows as unknown as Feeding[]).map((row) => ({ ...row, author: names.get(row.author)! }))
  }
  latest() {
    return this.list(0, 1)[0] ?? null
  }
  find(id: string) {
    const row = this.db
      .prepare('SELECT ' + columns + ' FROM feedings WHERE id=? AND deleted IS NULL')
      .get(id) as unknown as Feeding | undefined
    return row ? { ...row, author: this.user(row.author).name } : null
  }
  profile() {
    return this.read<Profile>('profile') ?? emptyProfile()
  }
  snapshot(uid: string, now: number, demo: boolean): Snapshot {
    const family = this.family()
    const { name, registered, account, ...personal } = this.user(uid)
    const accounts = this.ids.flatMap((id) => {
      const user = this.user(id)
      return user.registered
        ? [{ id, name: user.account || user.name, enabled: user.enabled, self: id === uid }]
        : []
    })
    const recent = this.list(now - 32 * day)
    return {
      family,
      accounts,
      profile: this.profile(),
      personal,
      registered,
      me: name,
      latest: recent[0] ?? this.latest(),
      now,
      demo,
      recent: recent.filter((r) => r.time >= now - 2 * day),
      days: summarize(recent, now, family.zone),
    }
  }
  enqueue(id: string, uid: string, kind: string, at: number, revision: number, body = '') {
    this.db
      .prepare('INSERT OR IGNORE INTO jobs(id,uid,kind,at,revision,body) VALUES(?,?,?,?,?,?)')
      .run(id, uid, kind, at, revision, body)
  }
  plan(f: Family, now: number) {
    this.db
      .prepare(
        "UPDATE jobs SET status='cancelled' WHERE revision>0 AND revision<>? AND status IN ('pending','paused')",
      )
      .run(f.revision)
    const last = this.latest()
    if (!last) return
    const deadline = Math.max(due(last.time, f), f.snoozeUntil ?? 0)
    for (const uid of this.ids) {
      const user = this.user(uid)
      const prefix = f.revision + '/' + uid + '/'
      // Changing recipients must not resend a reminder already delivered for this deadline.
      const eligible = user.enabled && user.registered && receivesReminder(f, uid)
      this.db
        .prepare('UPDATE jobs SET status=? WHERE revision=? AND uid=? AND status=?')
        .run(eligible ? 'pending' : 'paused', f.revision, uid, eligible ? 'paused' : 'pending')
      if (!eligible) continue
      this.enqueue(prefix + 'main', uid, 'main', deadline, f.revision)
      if (!f.snoozeUntil && user.advance && deadline - 15 * minute > now)
        this.enqueue(prefix + 'advance', uid, 'advance', deadline - 15 * minute, f.revision)
      const sent = this.db
        .prepare("SELECT sent FROM jobs WHERE id=? AND status='sent'")
        .get(prefix + 'main')
      if (f.repeat && sent)
        this.enqueue(prefix + 'repeat', uid, 'repeat', Number(sent.sent) + 60 * minute, f.revision)
    }
  }
  mutate(
    uid: string,
    key: string,
    action: string,
    body: Data,
    now: number,
    work?: (f: Family) => Outcome,
  ) {
    check(this.ids.includes(uid), 'Нет доступа.', 403)
    check(typeof key === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(key), 'Отсутствует ключ операции.')
    const digest = createHash('sha256')
      .update(JSON.stringify([uid, action, body]))
      .digest('hex')
    const result = this.transaction(() => {
      const previous = this.db.prepare('SELECT * FROM operations WHERE key=?').get(key)
      if (previous) {
        check(previous.digest === digest, 'Повтор запроса с другими параметрами.', 409)
        return JSON.parse(String(previous.result)) as Outcome
      }
      const f = this.family()
      const outcome = work ? work(f) : this.apply(uid, action, body, f, now)
      f.generation++
      this.put('family', f)
      this.plan(f, now)
      this.db.prepare('INSERT INTO operations VALUES(?,?,?)').run(key, digest, JSON.stringify(outcome))
      return outcome
    })
    this.changed()
    return result
  }
  snooze(f: Family, revision: unknown, now: number) {
    const last = this.latest()
    check(
      last && revision === f.revision && now >= Math.max(due(last.time, f), f.snoozeUntil ?? 0),
      'Напоминание уже неактуально.',
      409,
    )
    f.snoozeUntil = now + f.snooze * minute
    f.revision++
  }
  apply(uid: string, action: string, b: Data, f: Family, now: number): Outcome {
    if (action === 'profile' || action === 'weigh' || action === 'removeWeight') {
      const profile = updateProfile(this.profile(), action, b, local(now, f.zone).slice(0, 10))
      this.put('profile', profile)
      return { version: profile.version }
    }
    const last = this.latest()
    if (action === 'assign') {
      check(
        last && b.revision === f.revision && b.assignmentVersion === f.assignmentVersion,
        conflict,
        409,
      )
      const role = b.role
      check(role === null || role === 'mom' || role === 'dad')
      check(
        role === null || (f.parents && this.user(f.parents[role]).registered),
        'Укажите родителей в настройках.',
      )
      if (f.assigned !== role) {
        f.assigned = role
        f.assignmentVersion++
      }
      return {}
    }
    if (action === 'settings') {
      const input = object(b.family)
      const prefs = object(b.personal)
      const user = this.user(uid)
      check(input.version === f.version && prefs.version === user.version, conflict, 409)
      // Older clients omit the preference when saving unrelated settings.
      const values = settings({ resetAssignee: f.resetAssignee, ...input } as SettingsInput)
      const parents = input.parents === undefined ? f.parents : this.parents(input.parents)
      const rolesChanged = f.parents?.mom !== parents?.mom || f.parents?.dad !== parents?.dad
      if (rolesChanged) {
        f.parents = parents
        if (!parents) f.assigned = null
        f.assignmentVersion++
      }
      const old = last && due(last.time, f)
      const { enabled, partner, advance } = prefs
      check(typeof enabled === 'boolean' && typeof partner === 'boolean' && typeof advance === 'boolean')
      if (user.enabled !== enabled || user.partner !== partner || user.advance !== advance) {
        Object.assign(user, { enabled, partner, advance, version: user.version + 1 })
        this.put(uid, user)
      }
      if (rolesChanged || JSON.stringify(settings(f)) !== JSON.stringify(values))
        Object.assign(f, values, { version: f.version + 1 })
      if (last && old !== due(last.time, f)) {
        f.revision++
        f.snoozeUntil = null
      }
      return {}
    }
    if (action === 'snooze') {
      this.snooze(f, b.revision, now)
      return {}
    }
    if (action === 'next' || action === 'reset') {
      check(last && b.revision === f.revision && b.zone === f.zone, conflict, 409)
      const time = action === 'reset' ? null : instant(b.local as string, f.zone)
      check(time === null || (time > now && time <= now + 2 * day), 'Выберите ближайшее будущее время.')
      f.manual = time
      this.put('manualBy', time === null ? null : uid)
      f.snoozeUntil = null
      f.revision++
      return {}
    }
    const adding = action === 'add'
    const id = adding ? randomUUID() : b.id
    check(typeof id === 'string')
    const row = adding
      ? undefined
      : this.db.prepare('SELECT * FROM feedings WHERE id=? AND deleted IS NULL').get(id)
    check(adding || (row && row.version === b.version), conflict, 409)
    const version = Number(row?.version ?? 0) + 1
    let similar: string | undefined
    if (action === 'delete') {
      this.db
        .prepare('UPDATE feedings SET deleted=?,updated=?,version=? WHERE id=?')
        .run(now, now, version, id)
    } else {
      check(action === 'edit' || adding)
      const { ml, note = '' } = b
      check(integer(ml), 'Введите положительный целый объём.')
      check(typeof note === 'string' && note.length <= 500, 'Комментарий до 500 символов.')
      if (b.local !== undefined) check(b.zone === f.zone, conflict, 409)
      const time = b.local === undefined ? Number(row?.time ?? now) : instant(b.local as string, f.zone)
      check(time <= now && time > 0, 'Время кормления должно быть в прошлом или сейчас.')
      if (adding) {
        this.db
          .prepare('INSERT INTO feedings(' + columns + ') VALUES(?,?,?,?,?,?,?,?)')
          .run(id, time, ml, uid, now, now, note, version)
        for (const other of this.ids) {
          const partner = this.user(other)
          if (other !== uid && partner.registered && partner.partner)
            this.enqueue('partner/' + id, other, 'partner', now, 0, id)
        }
      } else
        this.db
          .prepare('UPDATE feedings SET time=?,ml=?,note=?,updated=?,version=? WHERE id=?')
          .run(time, ml, note, now, version, id)
      const match = this.db
        .prepare(
          'SELECT author,time FROM feedings WHERE id<>? AND deleted IS NULL AND author<>? AND ml=? AND time BETWEEN ? AND ? LIMIT 1',
        )
        .get(id, row?.author ?? uid, ml, time - 5 * minute, time + 5 * minute)
      if (match)
        similar =
          this.user(String(match.author)).name +
          ' · ' +
          local(Number(match.time), f.zone).slice(11) +
          ' · ' +
          ml +
          ' мл'
    }
    const latest = this.latest()
    if (last?.id !== latest?.id && (!adding || f.resetAssignee)) f.assigned = null
    if (last?.id !== latest?.id || last?.time !== latest?.time) {
      f.manual = null
      f.snoozeUntil = null
      f.revision++
      this.put('manualBy', null)
    }
    return { id, version, similar }
  }
}
type SettingsInput = Parameters<typeof settings>[0]
