import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { ChartNoAxesColumn, History as HistoryIcon, House, Moon, Settings2, Sun } from 'lucide-preact'
import { local, type Feeding, type Snapshot, type Outcome } from '../domain.js'
import { dateTimeLabel } from '../dates.js'
import { login, request, send, url, second, ApiError, type Write } from './network.js'
import { EntryForm, NextForm, SettingsForm, type Save } from './forms.js'
import { History, Quick, Summary, Timer, type Edit } from './journal.js'
import { Guide, ProfileForm, Weights, WeightChart } from './profile.js'
import { WeekCard, WeekReader } from './development.js'
import { currentWeek } from '../development.js'
import { nutrition } from '../nutrition.js'
import './app.css'
import './nutrition.css'
import './date-time.css'
import './development.css'

type Page =
  'home' | 'history' | 'stats' | 'settings' | 'next' | 'entry' | 'guide' | 'profile' | 'weights'
  | 'development'
const tabs = [
  ['home', 'Главная', House],
  ['history', 'История', HistoryIcon],
  ['stats', 'Статистика', ChartNoAxesColumn],
] as const
const theme = () =>
  window.Telegram?.WebApp.colorScheme ??
  (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
function App() {
  const [data, setData] = useState<Snapshot>()
  const [page, setPage] = useState<Page>('home')
  const [origin, setOrigin] = useState<Page>('home')
  const [weightSave, setWeightSave] = useState(0)
  const backAction = useRef(() => {})
  const [mode, setMode] = useState(theme)
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)
  const [posting, setPosting] = useState(false)
  const [retry, setRetry] = useState<Write>()
  const [notice, setNotice] = useState('')
  const [undo, setUndo] = useState<Outcome>()
  const [conflict, setConflict] = useState<Feeding>()
  const [chosen, setChosen] = useState<number>()
  const [historyDate, setHistoryDate] = useState('')
  const [entry, setEntry] = useState<{ row?: Feeding; date?: string; from: Page }>({ from: 'home' })
  const busy = useRef(false)
  const lastQuick = useRef(0)
  const generation = useRef(0)
  const synced = useRef(0)
  const [tick, setTick] = useState(0)
  function receive(next: Snapshot) {
    if (next.family.generation < generation.current) return
    generation.current = next.family.generation
    synced.current = Date.now()
    setData(next)
    setOffline(false)
  }
  async function refresh() {
    try {
      receive(await request<Snapshot>('status'))
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setError(e.message)
      setOffline(true)
    }
  }
  useEffect(() => {
    let events: EventSource | undefined
    let timer: number | undefined
    let active = true
    const wake = () => {
      if (!document.hidden) void refresh()
    }
    login()
      .then((first) => {
        if (!active) return
        receive(first)
        setMode(theme())
        const tg = window.Telegram?.WebApp
        tg?.onEvent('themeChanged', () => setMode(theme()))
        tg?.BackButton.onClick(() => {
          const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
          if (dialog) dialog.close()
          else backAction.current()
        })
        events = new EventSource(url('events'))
        events.onmessage = (e) => {
          if (Number(e.data) !== generation.current) void refresh()
          else setOffline(false)
        }
        events.onerror = () => setOffline(true)
        timer = window.setInterval(() => {
          setTick(Date.now())
          if (
            !document.hidden &&
            (Date.now() - synced.current > 60000 || events?.readyState !== EventSource.OPEN)
          )
            void refresh()
        }, 10000)
        document.addEventListener('visibilitychange', wake)
        window.addEventListener('online', wake)
      })
      .catch((e) =>
        setError(e instanceof ApiError ? e.message : 'Не удалось открыть журнал. Проверьте соединение.'),
      )
    return () => {
      active = false
      events?.close()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
    }
  }, [])
  useEffect(() => {
    const back = window.Telegram?.WebApp.BackButton
    if (page === 'home') back?.hide()
    else back?.show()
    window.scrollTo(0, 0)
  }, [page])
  useEffect(() => {
    if (error || retry) window.scrollTo(0, 0)
  }, [error, retry])
  useEffect(() => {
    document.documentElement.style.colorScheme = mode
  }, [mode])
  function go(target: Page) {
    if (busy.current || retry) return
    setPage(target)
    setError('')
    setConflict(undefined)
    setUndo(undefined)
    setNotice('')
  }
  async function submit(write: Write) {
    if (busy.current) return
    if (write.path === 'feedings' && write.method === 'POST' && !retry) {
      if (Date.now() - lastQuick.current < 500) return
      lastQuick.current = Date.now()
    }
    busy.current = true
    setPosting(true)
    setError('')
    setRetry(undefined)
    setConflict(undefined)
    try {
      const { state, outcome } = await send(write)
      receive(state)
      if (write.path === 'reminders/assignment') return
      const created = write.path === 'feedings' && write.method === 'POST'
      setUndo(created ? outcome : undefined)
      if (write.path === 'weights') {
        setNotice(write.method === 'DELETE' ? 'Замер удалён' : 'Вес сохранён')
        setWeightSave((n) => n + 1)
        setPage('weights')
        window.scrollTo(0, 0)
        return
      }
      setNotice(
        outcome.similar
          ? 'Похожая запись у второго родителя · ' + outcome.similar + '. Обе записи сохранены.'
          : created
            ? 'Записано ' + (write.body as { ml: number }).ml + ' мл'
            : write.path === 'profile'
              ? 'Профиль сохранён'
              : write.path === 'settings'
                ? 'Настройки сохранены'
                : write.path.startsWith('reminders')
                  ? 'Напоминание обновлено'
                  : write.method === 'DELETE'
                    ? 'Запись удалена'
                    : 'Запись изменена',
      )
      setPage('home')
      setChosen(undefined)
    } catch (e) {
      if (e instanceof ApiError && e.status < 500) {
        setError(e.message)
        if (e.status === 409) {
          await refresh()
          if (write.path.startsWith('feedings/')) {
            try {
              const { row } = await request<{ row: Feeding | null }>(write.path)
              if (row) setConflict(row)
              else setError('Запись уже удалена. Проверьте историю.')
            } catch {
              setOffline(true)
            }
          }
        }
      } else {
        setError('Ответ не получен. Повторите запрос — запись не продублируется.')
        setRetry(write)
      }
    } finally {
      setPosting(false)
      busy.current = false
    }
  }
  const save: Save = (path, method, body) => {
    if (!retry) void submit({ path, method, body, key: crypto.randomUUID() })
  }
  const edit: Edit = (row, date) => {
    setEntry({ row, date, from: page })
    go('entry')
  }
  const state = data && { ...data, now: data.now + Math.max(0, tick - synced.current) }
  const guide = state ? nutrition(state) : undefined
  const amount = chosen ?? guide?.closest[0] ?? state?.latest?.ml
  const today = state ? local(state.now, state.family.zone).slice(0, 10) : ''
  const birth = state?.profile.birth ?? ''
  const current = currentWeek(birth, today)
  const home = () => go('home')
  function open(target: 'guide' | 'profile' | 'weights') {
    if (page !== 'guide' && page !== 'profile') setOrigin(page)
    go(target === 'weights' && !state?.profile.birth ? 'profile' : target)
  }
  const back = () => go(origin)
  backAction.current = ['weights', 'profile', 'guide'].includes(page)
    ? back
    : page === 'entry'
      ? () => go(entry.from)
      : home
  const summaryProps = {
    edit,
    guide: guide!,
    explain: () => open(guide?.rule.mode === 'off' ? 'profile' : 'guide'),
  }
  return (
    <div id="z-app">
      <header>
        <strong>
          ЖРАТ<span>!</span>
        </strong>
        {state?.demo && (
          <a class="demo" href={second ? '/' : '/?second=1'} target="_blank" rel="noopener">
            Демо · {state.me}
          </a>
        )}
        <div class="tools">
          <button aria-label="Сменить тему" onClick={() => setMode(mode === 'light' ? 'dark' : 'light')}>
            {mode === 'dark' ? <Sun /> : <Moon />}
          </button>
          <button
            disabled={!state}
            aria-label="Настройки"
            onClick={() => go(page === 'settings' ? 'home' : 'settings')}
          >
            <Settings2 />
          </button>
        </div>
      </header>
      <main>
        {error && (
          <div class="notice" role="alert">
            {error}
            {conflict && state ? (
              <>
                <p>
                  {dateTimeLabel(conflict.time, state.family.zone)} · {conflict.ml} мл · {conflict.note}
                </p>
                <button
                  onClick={() => {
                    setEntry({ row: conflict, from: 'history' })
                    go('entry')
                  }}
                >
                  Открыть актуальную запись
                </button>
              </>
            ) : retry ? (
              <button onClick={() => submit(retry)}>Повторить запрос</button>
            ) : !state ? (
              <button onClick={() => location.reload()}>Попробовать снова</button>
            ) : (
              <button onClick={() => setError('')}>Понятно</button>
            )}
          </div>
        )}
        {!state && !error && <p role="status">Открываем журнал…</p>}
        {offline && (
          <div class="notice">
            Данные могут быть устаревшими.<button onClick={() => refresh()}>Обновить</button>
          </div>
        )}
        {posting && <div role="status">Сохраняем…</div>}
        {state && (
          <>
            {page === 'home' && (
              <>
                <Timer
                  state={state}
                  change={() => go('next')}
                  settings={() => go('settings')}
                  save={save}
                  pending={posting || !!retry}
                />
                {notice && (
                  <div class="row success" role="status">
                    {notice}
                    {undo?.id ? (
                      <button
                        onClick={() => save('feedings/' + undo.id, 'DELETE', { version: undo.version })}
                      >
                        Отменить
                      </button>
                    ) : (
                      <button onClick={() => setNotice('')}>ОК</button>
                    )}
                  </div>
                )}
                <Summary state={state} {...summaryProps} detail={false} />
                <Quick
                  guide={guide!}
                  state={state}
                  edit={edit}
                  save={save}
                  amount={amount}
                  select={setChosen}
                  pending={posting}
                />
                <WeekCard current={current} birth={birth} open={() => go('development')} />
              </>
            )}
            {page === 'development' && (
              <WeekReader
                key={birth}
                current={current}
                birth={birth}
                back={home}
                profile={() => open('profile')}
              />
            )}
            {page === 'stats' && (
              <Summary state={state} {...summaryProps} detail>
                <WeightChart state={state} open={() => open('weights')} />
              </Summary>
            )}
            {page === 'guide' && (
              <Guide
                state={state}
                back={back}
                profile={() => open('profile')}
                settings={() => go('settings')}
              />
            )}
            {page === 'profile' && (
              <ProfileForm
                state={state}
                save={save}
                back={back}
                pending={posting}
                weights={() => open('weights')}
              />
            )}
            {page === 'weights' && (
              <Weights
                key={weightSave}
                state={state}
                save={save}
                back={back}
                pending={posting}
                notice={notice}
              />
            )}
            {page === 'history' && (
              <History state={state} edit={edit} date={historyDate || today} setDate={setHistoryDate} />
            )}
            {page === 'settings' && (
              <SettingsForm
                state={state}
                save={save}
                back={home}
                profile={() => open('profile')}
                weights={() => open('weights')}
              />
            )}
            {page === 'next' && <NextForm state={state} save={save} back={home} />}
            {page === 'entry' && (
              <EntryForm
                key={entry.row?.version}
                state={state}
                save={save}
                amount={amount}
                row={entry.row}
                date={entry.date}
                back={() => go(entry.from)}
              />
            )}
          </>
        )}
      </main>
      {state && (
        <nav aria-label="Разделы">
          {tabs.map(([target, label, Icon]) => (
            <button
              key={target}
              aria-current={page === target ? 'page' : undefined}
              onClick={() => go(target)}
            >
              <Icon />
              {label}
            </button>
          ))}
        </nav>
      )}
    </div>
  )
}
render(<App />, document.getElementById('root')!)
