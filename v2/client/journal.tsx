import { useEffect, useState } from 'preact/hooks'
import { Bell, ChevronDown, ChevronLeft, ChevronRight, Clock3, Pencil, Plus } from 'lucide-preact'
import {
  automatic,
  day,
  due,
  local,
  metrics,
  minute,
  shift,
  type Feeding,
  type Snapshot,
} from '../domain.js'
import { duration, when, type Save } from './forms.js'
import { request } from './network.js'
export type Edit = (row?: Feeding, date?: string) => void
const plural = new Intl.PluralRules('ru')
function count(n: number) {
  const form = plural.select(n)
  return n + ' ' + (form === 'one' ? 'кормление' : form === 'few' ? 'кормления' : 'кормлений')
}
function dateName(date: string, today: string) {
  return date === today
    ? 'Сегодня'
    : date === shift(today, -1)
      ? 'Вчера'
      : date.slice(5).split('-').reverse().join('.')
}
export function Timer({ state, change, save }: { state: Snapshot; change: () => void; save: Save }) {
  const { latest: last, now, family: f } = state
  if (!last)
    return (
      <section class="hero">
        <h3>Первое кормление</h3>
        <p class="empty">Выберите объём и запишите время начала. Здесь появится отсчёт.</p>
      </section>
    )
  const target = due(last.time, f)
  const delta = Math.ceil((target - now) / minute)
  const age = Math.floor((now - last.time) / minute)
  return (
    <section class="hero">
      <div class="sky" aria-hidden="true">
        <div class="star" />
        <div class="star" />
        <div class="star" />
        <div class="sun">
          <i />
          <i />
          <em />
        </div>
        <div class="cloud" />
        <div class="cloud front" />
      </div>
      <div class="label">
        {delta > 0
          ? 'До следующего кормления'
          : delta === 0
            ? 'Время кормления'
            : 'Прошло с назначенного времени'}
      </div>
      <div class="time">{duration(Math.abs(delta))}</div>
      <button class="eta" onClick={change}>
        <Bell />
        {when(target, f.zone, now)}
        <span>Изменить</span>
      </button>
      {f.manual !== null && (
        <div class="manual">Вручную · по расписанию {when(automatic(last.time, f), f.zone, now)}</div>
      )}
      {f.snoozeUntil && f.snoozeUntil > now ? (
        <div class="manual">Напоминание в {when(f.snoozeUntil, f.zone, now)}</div>
      ) : (
        target <= now && (
          <button class="eta" onClick={() => save('reminders/snooze', 'POST', { revision: f.revision })}>
            Отложить на {f.snooze} мин
          </button>
        )
      )}
      <div class="row last">
        <b>
          Было в {when(last.time, f.zone, now)} · {last.ml} мл
        </b>
        <span>{age > 0 ? duration(age) + ' назад' : 'Только что'}</span>
      </div>
    </section>
  )
}
export function Quick({
  state,
  amount,
  select,
  edit,
  save,
  pending,
}: {
  state: Snapshot
  amount?: number
  select: (n: number) => void
  edit: Edit
  save: Save
  pending: boolean
}) {
  const volumes = state.family.volumes
  return (
    <section class="panel">
      <div class="row">
        <h3>Объём, мл</h3>
        <button class="link" onClick={() => edit()}>
          <Clock3 />
          Сейчас
          <ChevronDown />
        </button>
      </div>
      <div class="pick">
        {volumes.map((ml) => (
          <button key={ml} aria-pressed={amount === ml} onClick={() => select(ml)}>
            {ml}
          </button>
        ))}
        <button
          aria-label="Свой объём"
          aria-pressed={!!amount && !volumes.includes(amount)}
          onClick={() => edit()}
        >
          {amount && !volumes.includes(amount) ? amount : <Pencil />}
        </button>
      </div>
      <button
        class="action"
        disabled={!amount || pending}
        onClick={() => save('feedings', 'POST', { ml: amount })}
      >
        <Plus />
        {pending ? 'Сохраняем…' : amount ? 'Записать ' + amount + ' мл' : 'Выберите объём'}
      </button>
    </section>
  )
}
export function Summary({ state, edit, detail }: { state: Snapshot; edit: Edit; detail: boolean }) {
  const [todayOnly, setToday] = useState(false)
  const [period, setPeriod] = useState(7)
  const {
    family: { zone },
    recent,
    now,
    days,
  } = state
  const today = local(now, zone).slice(0, 10)
  const list = recent.filter((row) =>
    todayOnly ? local(row.time, zone).startsWith(today) : row.time >= now - day,
  )
  const summary = metrics(list)
  const visible = list.slice(0, 8).reverse()
  const max = Math.max(150, ...visible.map((row) => row.ml))
  const daily = days.slice(0, period)
  const top = Math.max(1, ...daily.map((d) => d.total))
  return (
    <>
      {detail && <h2>Статистика</h2>}
      <section class="panel">
        <div class="row">
          <h3>Кормления</h3>
          <div class="switch">
            <button aria-pressed={!todayOnly} onClick={() => setToday(false)}>
              24 часа
            </button>
            <button aria-pressed={todayOnly} onClick={() => setToday(true)}>
              Сегодня
            </button>
          </div>
        </div>
        <div class="numbers">
          <b>{summary.total} мл</b>
          <span>· &nbsp;{count(list.length)}</span>
        </div>
        {list.length ? (
          <div class="plot" role="group" aria-label="Кормления по времени">
            {visible.map((r) => {
              const time = local(r.time, zone).slice(11)
              return (
                <button
                  key={r.id}
                  aria-label={'Изменить ' + time + ' · ' + r.ml + ' мл'}
                  onClick={() => edit(r)}
                >
                  <b>{r.ml}</b>
                  <i style={{ height: Math.max(1, Math.round((r.ml / max) * 44)) }} />
                  <span>{time}</span>
                </button>
              )
            })}
          </div>
        ) : (
          <small>Пока нет записей</small>
        )}
        {list.length > 8 && <small>Показаны последние 8 записей</small>}
        {detail && (
          <>
            <div class="row line">
              <span>Средний объём</span>
              <b>{summary.mean === null ? '—' : summary.mean + ' мл'}</b>
            </div>
            <div class="row line">
              <span>Средний интервал</span>
              <b>{summary.interval === null ? '—' : duration(summary.interval)}</b>
            </div>
          </>
        )}
      </section>
      {detail && (
        <section class="panel">
          <div class="row">
            <h3>По дням</h3>
            <div class="switch">
              {[7, 30].map((n) => (
                <button key={n} aria-pressed={period === n} onClick={() => setPeriod(n)}>
                  {n} дней
                </button>
              ))}
            </div>
          </div>
          <p class="sub">Сегодня — по {local(now, zone).slice(11)}</p>
          {daily.map((d) => (
            <div key={d.date} class="day">
              {dateName(d.date, today)}
              <span>
                <i class="daybar" style={{ width: (100 * d.total) / top + '%' }} />
              </span>
              <b>{d.total} мл</b>
            </div>
          ))}
        </section>
      )}
    </>
  )
}
export function History({
  state,
  edit,
  date,
  setDate,
}: {
  state: Snapshot
  edit: Edit
  date: string
  setDate: (s: string) => void
}) {
  const zone = state.family.zone
  const today = local(state.now, zone).slice(0, 10)
  const [rows, setRows] = useState<Feeding[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setError('')
    setRows(undefined)
    request<Feeding[]>('feedings?date=' + date)
      .then((data) => {
        if (active) setRows(data)
      })
      .catch(() => {
        if (active) setError('Не удалось загрузить журнал.')
      })
    return () => {
      active = false
    }
  }, [date, state.family.generation])
  return (
    <>
      <div class="row">
        <h2>История</h2>
        <button class="link" onClick={() => edit(undefined, date)}>
          <Plus />
          Добавить
        </button>
      </div>
      <div class="row">
        <button class="link" aria-label="Предыдущий день" onClick={() => setDate(shift(date, -1))}>
          <ChevronLeft />
        </button>
        <input
          class="date"
          aria-label="День журнала"
          type="date"
          max={today}
          value={date}
          onChange={(e) => {
            const d = e.currentTarget.value
            if (d && d <= today) setDate(d)
          }}
        />
        <button
          class="link"
          aria-label="Следующий день"
          disabled={date >= today}
          onClick={() => setDate(shift(date, 1))}
        >
          <ChevronRight />
        </button>
      </div>
      {rows ? (
        <>
          <h3>
            {dateName(date, today)} · {metrics(rows).total} мл
          </h3>
          <div class="panel list">
            {rows.length ? (
              rows.map((row) => (
                <button class="row line" key={row.id} onClick={() => edit(row)}>
                  <span>
                    <b>
                      {local(row.time, zone).slice(11)} · {row.ml} мл
                    </b>
                    <small>
                      {row.author}
                      {row.note ? ' · ' + row.note : ''}
                    </small>
                  </span>
                  <ChevronRight />
                </button>
              ))
            ) : (
              <p class="line">Нет записей за этот день</p>
            )}
          </div>
        </>
      ) : (
        <p>{error || 'Загружаем…'}</p>
      )}
    </>
  )
}
