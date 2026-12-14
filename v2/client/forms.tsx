import { useState } from 'preact/hooks'
import { Users, Scale, Baby, ChevronRight } from 'lucide-preact'
import {
  automatic,
  due,
  instant,
  integer,
  local,
  minute,
  shift,
  type Feeding,
  type Role,
  type Schedule,
  type Snapshot,
} from '../domain.js'
import { url } from './network.js'
import { dateTimeLabel, when } from '../dates.js'
import { DateField, TimeField } from './date-time.js'
import { schedulePreview } from '../nutrition.js'

export type Save = (path: string, method: string, body: unknown) => void
type Props = { state: Snapshot; save: Save; back: () => void }
export function duration(minutes: number) {
  const n = Math.max(Math.round(minutes), 0)
  return [n >= 60 ? Math.floor(n / 60) + ' ч' : '', n % 60 || !n ? (n % 60) + ' мин' : '']
    .filter(Boolean)
    .join(' ')
}
type MinutesProps = { label: string; value: number; onChange: (minutes: number) => void }
function Minutes({ label, value, onChange }: MinutesProps) {
  return (
    <label>
      {label}, мин
      <input
        type="number"
        inputMode="numeric"
        min="1"
        max="1440"
        required
        value={Number.isNaN(value) ? '' : value}
        onInput={(e) => onChange(e.currentTarget.valueAsNumber)}
      />
      <small>{integer(value, 1440) ? duration(value) : 'От 1 до 1440 мин'}</small>
    </label>
  )
}
const averageCount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })

function SchedulePreview({ preview }: { preview: ReturnType<typeof schedulePreview> }) {
  if (preview.error !== null)
    return (
      <p class="sub" role="status">
        {preview.error}
      </p>
    )
  const { start, hasFirst, total, perDay, daily, each, reason } = preview
  return (
    <section class="result schedulePreview" aria-label="Прогноз по расписанию">
      <div role="status" aria-atomic="true">
        <div class="pair">
          <div>
            Кормлений в сутки
            <b>
              {total % 7 !== 0 && '≈ '}
              {averageCount.format(perDay)}
            </b>
          </div>
          <div>
            Средняя порция<b>{each ? '≈ ' + each + ' мл' : '—'}</b>
          </div>
        </div>
        <p>Среднее за неделю{daily ? ' при ориентире ' + daily + ' мл в сутки.' : '.'}</p>
        {!daily && <p>{reason}</p>}
        {daily && !each && <p>Порция вне диапазона 1–240 мл. Проверьте интервалы и ориентир.</p>}
      </div>
      <details>
        <summary>Как считали</summary>
        <p>
          {hasFirst
            ? 'Считаем от первого кормления сегодня'
            : 'Сегодня записей ещё нет. Считаем от текущего времени'}{' '}
          ({start}). Интервал зависит от времени начала каждого кормления. Разовые переносы не учитываем.
        </p>
        <p>
          Кормлений за 7 суток — {total}. На главной расчёт только на сегодня, поэтому значения могут
          отличаться.
        </p>
        {daily && each && (
          <p>
            {daily} мл × 7 ÷ {total} ≈ {each} мл за раз. Это ориентир для сравнения.
          </p>
        )}
      </details>
    </section>
  )
}
export function SettingsForm({
  state,
  save,
  back,
  profile,
  weights,
}: Props & { profile: () => void; weights: () => void }) {
  const [initial] = useState(state)
  const { family: f, personal: p } = initial
  const [parents, setParents] = useState(f.parents)
  const [resetAssignee, setResetAssignee] = useState(f.resetAssignee)
  const [snooze, setSnooze] = useState(f.snooze)
  const [schedule, setSchedule] = useState<Schedule>({
    interval: f.interval,
    nightMinutes: f.nightMinutes,
    nightStart: f.nightStart,
    nightEnd: f.nightEnd,
    zone: f.zone,
  })
  const preview = schedulePreview(state, schedule)
  function choose(role: Role, id: string) {
    const other = state.accounts.find((account) => account.id !== id)
    if (!id || !other) return setParents(null)
    setParents(role === 'mom' ? { mom: id, dad: other.id } : { mom: other.id, dad: id })
  }
  const conflict = f.version !== state.family.version || p.version !== state.personal.version
  const [ack, setAck] = useState('')
  const version = state.family.version + '/' + state.personal.version
  const changed = conflict && ack !== version
  const zones = Array.from(
    new Set([f.zone, 'Europe/Moscow', 'UTC', ...Intl.supportedValuesOf('timeZone')]),
  )
  return (
    <>
      <h2>Настройки</h2>
      <section class="panel">
        <button class="row line" onClick={profile}>
          <Baby />
          <span>
            <b>Профиль малыша</b>
            <small>Дата рождения и ориентиры питания</small>
          </span>
          <ChevronRight />
        </button>
        {state.profile.birth && (
          <button class="row line" onClick={weights}>
            <Scale />
            <span>
              <b>Вес малыша</b>
              <small>Новый замер, график и история</small>
            </span>
            <ChevronRight />
          </button>
        )}
      </section>
      <form
        class="form"
        onSubmit={(event) => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          const family = {
            version: state.family.version,
            parents,
            resetAssignee,
            ...schedule,
            volumes: fields.getAll('ml').map(Number),
            snooze,
            repeat: fields.has('repeat'),
          }
          const personal = {
            version: state.personal.version,
            enabled: fields.has('enabled'),
            advance: fields.has('advance'),
            partner: fields.has('partner'),
          }
          save('settings', 'PATCH', { family, personal })
        }}
      >
        <div class="panel form">
          <div class="subtitle">
            <Users />
            Общие для обоих родителей
          </div>
          <h3>Родители</h3>
          {state.accounts.length === 2 ? (
            <>
              {(['mom', 'dad'] as const).map((role) => (
                <label class="parentRole" key={role}>
                  <span class="row">
                    {role === 'mom' ? 'Мама' : 'Папа'}
                    {parents && <small>Telegram ID {parents[role]}</small>}
                  </span>
                  <select
                    aria-label={role === 'mom' ? 'Мама' : 'Папа'}
                    value={parents?.[role] ?? ''}
                    onChange={(e) => choose(role, e.currentTarget.value)}
                  >
                    <option value="">Не выбрано</option>
                    {state.accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.self ? 'Вы · ' : ''}
                        {account.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <p class="sub">
                Выберите один аккаунт, второй подставится автоматически. На главной повторное нажатие на
                выбранного родителя снимает назначение.
              </p>
            </>
          ) : (
            <p class="sub">
              Подключено аккаунтов Telegram — {state.accounts.length} из 2. Для выбора ролей каждый
              родитель должен отправить /start в личном чате с ботом.
            </p>
          )}
          <h3 id="assigneePreference">Выбор родителя после кормления</h3>
          <div class="switch" role="group" aria-labelledby="assigneePreference">
            <button type="button" aria-pressed={!resetAssignee} onClick={() => setResetAssignee(false)}>
              Сохранять
            </button>
            <button type="button" aria-pressed={resetAssignee} onClick={() => setResetAssignee(true)}>
              Сбрасывать
            </button>
          </div>
          <p class="sub">
            {resetAssignee
              ? 'После записи кормления выбор снимется. Напоминания снова получат оба, если они включены.'
              : 'После записи кормления приложение сохранит текущий выбор, даже если никто не назначен.'}
          </p>
          <h3>Интервалы кормлений</h3>
          <div class="pair">
            <Minutes
              label="Днём"
              value={schedule.interval}
              onChange={(interval) => setSchedule({ ...schedule, interval })}
            />
            <Minutes
              label="Ночью"
              value={schedule.nightMinutes}
              onChange={(nightMinutes) => setSchedule({ ...schedule, nightMinutes })}
            />
          </div>
          <div class="pair">
            <TimeField
              label="Начало ночи"
              value={schedule.nightStart}
              onChange={(nightStart) => setSchedule({ ...schedule, nightStart })}
            />
            <TimeField
              label="Конец ночи"
              value={schedule.nightEnd}
              onChange={(nightEnd) => setSchedule({ ...schedule, nightEnd })}
            />
          </div>
          <SchedulePreview preview={preview} />
          <h3>Быстрые объёмы, мл</h3>
          <div class="volumes">
            {f.volumes.map((value, i) => (
              <input
                key={i}
                name="ml"
                aria-label={'Объём ' + (i + 1) + ' в мл'}
                type="number"
                inputMode="numeric"
                min="1"
                required
                defaultValue={value}
              />
            ))}
          </div>
          <label>
            Часовой пояс
            <select
              value={schedule.zone}
              onChange={(e) => setSchedule({ ...schedule, zone: e.currentTarget.value })}
            >
              {zones.map((zone) => (
                <option key={zone}>{zone}</option>
              ))}
            </select>
          </label>
          <Minutes label="Отсрочка" value={snooze} onChange={setSnooze} />
          <label class="settings-row">
            Повторить через час
            <input name="repeat" type="checkbox" defaultChecked={f.repeat} />
          </label>
        </div>
        <div class="panel personal">
          <h3>Мои напоминания</h3>
          {!state.registered && <p class="sub">Отправьте /start в личном чате с ботом.</p>}
          <label class="settings-row">
            Напоминать о кормлении
            <input name="enabled" type="checkbox" defaultChecked={p.enabled} />
          </label>
          <label class="settings-row">
            Предупредить за 15 минут
            <input name="advance" type="checkbox" defaultChecked={p.advance} />
          </label>
          <label class="settings-row">
            Сообщать о записях партнёра
            <input name="partner" type="checkbox" defaultChecked={p.partner} />
          </label>
        </div>
        {changed && (
          <div class="notice" role="alert">
            Настройки уже изменились. Сейчас {state.family.interval} / {state.family.nightMinutes} мин,
            ночь {state.family.nightStart}–{state.family.nightEnd}, объёмы{' '}
            {state.family.volumes.join(', ')} мл, {state.family.zone}, отсрочка {state.family.snooze}{' '}
            мин, повтор {state.family.repeat ? 'включён' : 'выключен'}.
            {state.family.parents
              ? ' Мама — ID ' +
                state.family.parents.mom +
                ', папа — ID ' +
                state.family.parents.dad +
                '.'
              : ' Роли не выбраны.'}
            После кормления выбор родителя {state.family.resetAssignee ? 'сбрасывается' : 'сохраняется'}.
            <button type="button" onClick={() => setAck(version)}>
              Применить мой черновик поверх изменений
            </button>
          </div>
        )}
        <button class="action" disabled={changed || !!preview.error}>
          Сохранить настройки
        </button>
        <button class="link" type="button" onClick={back}>
          Отмена
        </button>
      </form>
      <a href={url('export.csv')} download="zhrat.csv">
        Скачать журнал в CSV
      </a>
    </>
  )
}
export function NextForm({ state, save, back }: Props) {
  const [initial] = useState(state)
  const { family: f, latest } = initial
  if (!latest || state.family.revision !== f.revision || state.family.zone !== f.zone)
    return (
      <div class="notice">
        Расписание изменилось. Откройте свежий расчёт.<button onClick={back}>На главную</button>
      </div>
    )
  const now = state.now
  const today = local(now, f.zone).slice(0, 10)
  const start = Math.max(now + minute, due(latest.time, f))
  const [date, setDate] = useState(local(start, f.zone).slice(0, 10))
  const [time, setTime] = useState(local(start, f.zone).slice(11))
  const tomorrow = shift(today, 1)
  let target = NaN
  try {
    target = instant(date + ' ' + time, f.zone)
  } catch {}
  const valid = (t: number) => Number.isFinite(t) && t > now && local(t, f.zone).slice(0, 10) <= tomorrow
  function move(t: number) {
    const value = local(t, f.zone)
    setTime(value.slice(11))
    setDate(value.slice(0, 10))
  }
  const body = { zone: f.zone, revision: f.revision }
  return (
    <>
      <h2>Следующее кормление</h2>
      <div class="panel form">
        <div class="subtitle">
          <Users />
          Разовый перенос для обоих
        </div>
        <p class="sub">
          По расписанию · {when(automatic(latest.time, f), f.zone, now)}
          <br />
          Сейчас {local(now, f.zone).slice(11)} · {f.zone}
        </p>
        <div class="pair">
          <label>
            День
            <select value={date} onChange={(e) => setDate(e.currentTarget.value)}>
              <option value={today}>Сегодня</option>
              <option value={tomorrow}>Завтра</option>
            </select>
          </label>
          <TimeField label="Время" value={time} onChange={setTime} />
        </div>
        <div class="steps">
          {[-10, 10, 20].map((n) => (
            <button
              key={n}
              class="secondary"
              disabled={!valid(target + n * minute)}
              onClick={() => move(target + n * minute)}
            >
              {n > 0 ? '+' : ''}
              {n} мин
            </button>
          ))}
        </div>
        <div class="result" aria-live="polite">
          {valid(target) ? (
            <>
              <div class="when">{when(target, f.zone, now)}</div>Через{' '}
              {duration(Math.ceil((target - now) / minute))}
              {state.personal.enabled &&
                state.personal.advance &&
                target - 15 * minute > now &&
                ' · Предупреждение ' + when(target - 15 * minute, f.zone, now)}
            </>
          ) : (
            'Укажите будущее время.'
          )}
        </div>
        <p class="sub">После следующего кормления снова включится обычное расписание.</p>
        <button
          class="action"
          disabled={!valid(target)}
          onClick={() => save('reminders/next', 'PUT', { ...body, local: date + ' ' + time })}
        >
          Назначить время
        </button>
        {f.manual !== null && (
          <button class="secondary" onClick={() => save('reminders/next', 'DELETE', body)}>
            Вернуть по расписанию
          </button>
        )}
        <button class="link" onClick={back}>
          Отмена
        </button>
      </div>
    </>
  )
}
export function EntryForm({
  state,
  save,
  back,
  row,
  amount,
  date,
}: Props & { row?: Feeding; amount?: number; date?: string }) {
  const [zone] = useState(state.family.zone)
  const [start] = useState(local(row?.time ?? state.now, zone))
  const [confirm, setConfirm] = useState(false)
  const path = 'feedings' + (row ? '/' + encodeURIComponent(row.id) : '')
  return (
    <>
      <h2>{row ? 'Изменить запись' : 'Новое кормление'}</h2>
      <form
        class="panel form"
        onSubmit={(event) => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          const value = fields.get('date') + ' ' + fields.get('time')
          save(path, row ? 'PATCH' : 'POST', {
            version: row?.version,
            ml: Number(fields.get('ml')),
            note: fields.get('note'),
            zone,
            local: row && value === start ? undefined : value,
          })
        }}
      >
        {row && <p class="sub">Записал · {row.author}</p>}
        <label>
          Объём, мл
          <input
            name="ml"
            type="number"
            inputMode="numeric"
            required
            min="1"
            defaultValue={row?.ml ?? amount}
          />
        </label>
        <DateField
          label="Дата"
          name="date"
          today={local(state.now, zone).slice(0, 10)}
          defaultValue={date ?? start.slice(0, 10)}
        />
        <TimeField label="Начало кормления" name="time" defaultValue={start.slice(11)} />
        <label>
          Комментарий
          <textarea name="note" maxLength={500} rows={2} defaultValue={row?.note} />
        </label>
        <button class="action">Сохранить</button>
        <button type="button" class="secondary" onClick={back}>
          Отмена
        </button>
        {row && (
          <button class="danger" type="button" onClick={() => setConfirm(true)}>
            Удалить запись
          </button>
        )}
        {confirm && row && (
          <div class="notice" role="alert">
            Удалить {row.ml} мл за {dateTimeLabel(row.time, zone)}?
            <button
              type="button"
              class="danger"
              onClick={() => save(path, 'DELETE', { version: row.version })}
            >
              Да, удалить
            </button>
            <button type="button" onClick={() => setConfirm(false)}>
              Оставить
            </button>
          </div>
        )}
      </form>
    </>
  )
}
