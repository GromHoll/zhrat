import { check, due, minute, Problem, receivesReminder } from './domain.js'
import { dateTimeLabel } from './dates.js'
import { accountName, type Config, type TelegramUser } from './auth.js'
import type { Data, Job, Store } from './store.js'

export class TelegramError extends Error {
  code: number
  delay: number
  constructor(code: number, delay = 0) {
    super('Telegram API ' + code)
    this.code = code
    this.delay = delay
  }
}
export function bot(c: Config) {
  return async (method: string, body: Data) => {
    if (c.demo) return {}
    const response = await fetch('https://api.telegram.org/bot' + c.token + '/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    })
    const data = (await response.json()) as {
      ok: boolean
      result: Data
      error_code: number
      parameters?: { retry_after: number }
    }
    if (!data.ok) throw new TelegramError(data.error_code, Number(data.parameters?.retry_after) || 0)
    return data.result
  }
}
export async function inspectBot(c: Config) {
  const api = bot(c)
  const me = await api('getMe', {})
  if (String(me.username).toLowerCase() !== c.username.toLowerCase())
    throw new Problem('Имя бота не совпало.')
  const webhook = await api('getWebhookInfo', {})
  return {
    username: c.username,
    webhook: !webhook.url ? 'none' : webhook.url === c.url + '/telegram/webhook' ? 'current' : 'other',
    pending: webhook.pending_update_count,
    lastErrorAt: webhook.last_error_date ?? null,
  }
}
export async function setup(c: Config) {
  const api = bot(c)
  const info = await inspectBot(c)
  const url = c.url + '/telegram/webhook'
  if (info.webhook === 'other') throw new Problem('У бота уже настроен другой webhook.')
  const health = await fetch(c.url + '/health', { signal: AbortSignal.timeout(10000) })
  if (!health.ok || ((await health.json()) as Data).bot !== c.username)
    throw new Problem('Проверьте адрес и готовность приложения.')
  await api('setWebhook', {
    url,
    secret_token: c.webhook,
    allowed_updates: ['message', 'callback_query'],
  })
  await api('setChatMenuButton', {
    menu_button: { type: 'web_app', text: 'ЖРАТ!', web_app: { url: c.url } },
  })
  await api('setMyCommands', {
    commands: [
      { command: 'start', description: 'Подключить напоминания' },
      { command: 'status', description: 'Последнее кормление' },
      { command: 'feed', description: 'Открыть журнал' },
      { command: 'help', description: 'Помощь' },
    ],
  })
}
type Message = { chat?: { id: number; type: string }; from?: TelegramUser; text?: string }
type Update = {
  update_id: number
  message?: Message
  callback_query?: { id: string; data: string; from: { id: number }; message: Message }
}
const oldKeyboard = /^(Главная|История|Статистика|Настройки|Другой объём|\d+ мл)$/
const openJournal = 'Нажмите «ЖРАТ!» рядом с полем ввода, чтобы открыть журнал.'
const keyboardKey = (uid: string) => 'keyboardRemoved/' + uid

export function incoming(store: Store, input: Data, now: number) {
  const update = input as unknown as Update
  const cb = update.callback_query
  const msg = cb?.message ?? update.message
  const uid = String((cb?.from ?? msg?.from)?.id)
  if (
    !Number.isSafeInteger(update.update_id) ||
    msg?.chat?.type !== 'private' ||
    String(msg.chat.id) !== uid ||
    !store.ids.includes(uid)
  )
    return
  const command = msg.text?.split(/[ @]/)[0]
  const oldButton = !cb && oldKeyboard.test(msg.text ?? '')
  if (!cb && !oldButton && !['/start', '/help', '/feed', '/status'].includes(command ?? '')) return
  const key = 'tg_' + update.update_id
  store.mutate(uid, key, 'telegram', input, now, (f) => {
    const user = store.user(uid)
    let text = openJournal + ' /status — ближайшее время. /start — подключить напоминания.'
    if (oldButton) {
      text = 'Старые кнопки отключены. ' + openJournal
      if (msg.text?.endsWith(' мл') || msg.text === 'Другой объём')
        text = 'Кормление не записано. ' + openJournal
    } else if (cb) {
      if (!/^snooze:\d+$/.test(cb.data)) return {}
      try {
        check(receivesReminder(f, uid), 'Напоминание уже неактуально.', 409)
        store.snooze(f, Number(cb.data.split(':')[1]), now)
        text = 'Напоминание отложено до ' + dateTimeLabel(f.snoozeUntil!, f.zone) + '.'
      } catch (error) {
        if (!(error instanceof Problem)) throw error
        text = error.message
      }
      store.enqueue(key + 'ack', uid, 'callback', now, 0, cb.id)
    } else if (command === '/start') {
      store.put(uid, { ...user, registered: true, account: accountName(msg.from!) || user.account })
      store.enqueue(
        key,
        uid,
        'start',
        now,
        0,
        'Журнал подключён. Нажмите «ЖРАТ!» рядом с полем ввода, чтобы открыть приложение.',
      )
      return {}
    } else if (command === '/status') {
      const last = store.latest()
      text = last
        ? 'Последнее кормление ' +
          dateTimeLabel(last.time, f.zone) +
          ', ' +
          last.ml +
          ' мл. Следующее ' +
          dateTimeLabel(due(last.time, f), f.zone) +
          '.'
        : 'В журнале ещё нет кормлений.'
      if (f.snoozeUntil) text += ' Напоминание отложено до ' + dateTimeLabel(f.snoozeUntil, f.zone) + '.'
      if (f.assigned) text += f.assigned === 'mom' ? ' Кормит мама.' : ' Кормит папа.'
    } else if (command === '/feed') text = 'Записать кормление в общий журнал'
    store.enqueue(key, uid, !cb && command === '/feed' ? 'message' : 'reply', now, 0, text)
    return {}
  })
}
export class Delivery {
  timer?: NodeJS.Timeout
  running = false
  stopped = false
  store: Store
  api: ReturnType<typeof bot>
  url: string
  now: () => number
  constructor(store: Store, url: string, api: ReturnType<typeof bot>, now = Date.now) {
    this.store = store
    this.api = api
    this.url = url
    this.now = now
    store.db.exec("UPDATE jobs SET status='uncertain' WHERE status='sending'")
    store.plan(store.family(), now())
  }
  schedule() {
    if (this.running || this.stopped) return
    clearTimeout(this.timer)
    const row = this.store.db
      .prepare("SELECT at FROM jobs WHERE status='pending' ORDER BY at LIMIT 1")
      .get()
    if (row) this.timer = setTimeout(() => void this.flush(), Math.max(0, Number(row.at) - this.now()))
  }
  stop() {
    this.stopped = true
    clearTimeout(this.timer)
  }
  async flush() {
    if (this.running || this.stopped) return
    this.running = true
    try {
      while (!this.stopped) {
        const job = this.store.db
          .prepare("SELECT * FROM jobs WHERE status='pending' AND at<=? ORDER BY at,rowid LIMIT 1")
          .get(this.now()) as unknown as Job | undefined
        if (!job) break
        await this.send(job)
      }
    } finally {
      this.running = false
      this.schedule()
    }
  }
  message(job: Job) {
    if (job.kind === 'clearKeyboard') {
      if (this.store.read(keyboardKey(job.uid))) return
      return {
        chat_id: job.uid,
        text: openJournal,
        disable_notification: true,
        reply_markup: { remove_keyboard: true },
      }
    }
    if (job.kind === 'start' || job.kind === 'reply')
      return { chat_id: job.uid, text: job.body, reply_markup: { remove_keyboard: true } }
    const f = this.store.family()
    const user = this.store.user(job.uid)
    const open = { text: 'Открыть журнал', web_app: { url: this.url } }
    const keyboard: Data[][] = [[open]]
    let text = job.body
    if (job.kind === 'partner') {
      const row = this.store.db
        .prepare('SELECT ml,time FROM feedings WHERE id=? AND deleted IS NULL')
        .get(job.body)
      if (!row || !user.partner || !user.registered) return
      text = 'Новая запись · ' + dateTimeLabel(Number(row.time), f.zone) + ' · ' + row.ml + ' мл'
    }
    if (job.revision) {
      const last = this.store.latest()
      if (
        !last ||
        job.revision !== f.revision ||
        !user.enabled ||
        !user.registered ||
        !receivesReminder(f, job.uid)
      )
        return
      const target = due(last.time, f)
      if (job.kind === 'advance' && (!user.advance || this.now() >= target)) return
      if (job.kind === 'repeat' && !f.repeat) return
      const title =
        job.kind === 'advance'
          ? 'Следующее кормление ' + dateTimeLabel(target, f.zone)
          : job.kind === 'repeat'
            ? 'Повторное напоминание'
            : 'Напоминание о кормлении'
      text =
        title + '\nПоследнее кормление · ' + dateTimeLabel(last.time, f.zone) + ' · ' + last.ml + ' мл'
      if (job.kind !== 'advance')
        keyboard.push([
          { text: 'Отложить на ' + f.snooze + ' мин', callback_data: 'snooze:' + f.revision },
        ])
    }
    return { chat_id: job.uid, text, reply_markup: { inline_keyboard: keyboard } }
  }
  async send(job: Job) {
    const db = this.store.db
    const body = this.message(job)
    if (!body) {
      db.prepare("UPDATE jobs SET status='skipped' WHERE id=?").run(job.id)
      return
    }
    db.prepare("UPDATE jobs SET status='sending',attempts=attempts+1 WHERE id=?").run(job.id)
    try {
      if (job.kind === 'callback') await this.api('answerCallbackQuery', { callback_query_id: job.body })
      else await this.api('sendMessage', body)
    } catch (error) {
      if (error instanceof TelegramError && error.code === 429 && job.attempts < 2) {
        db.prepare("UPDATE jobs SET status='pending',at=? WHERE id=?").run(
          this.now() + Math.max(error.delay, 1) * 1000,
          job.id,
        )
        // The recipient may have changed while Telegram was processing this attempt.
        if (job.revision) this.store.plan(this.store.family(), this.now())
      } else {
        const definite = error instanceof TelegramError && error.code < 500
        db.prepare('UPDATE jobs SET status=? WHERE id=?').run(definite ? 'failed' : 'uncertain', job.id)
        console.warn('Telegram delivery', definite ? 'failed' : 'uncertain')
      }
      return
    }
    this.store.transaction(() => {
      db.prepare("UPDATE jobs SET status='sent',sent=? WHERE id=?").run(this.now(), job.id)
      // Telegram accepts only one reply_markup. Keep inline actions on reminders and /feed.
      const cleared = keyboardKey(job.uid)
      if ('remove_keyboard' in body.reply_markup) this.store.put(cleared, true)
      else if (job.kind !== 'callback' && !this.store.read(cleared))
        this.store.enqueue(cleared, job.uid, 'clearKeyboard', this.now() + 1000, 0)
      if (job.kind === 'main') this.store.plan(this.store.family(), this.now())
    })
  }
}
