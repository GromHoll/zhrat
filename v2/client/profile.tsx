import { useState } from 'preact/hooks'
import { ChevronRight, Plus, Scale, Users } from 'lucide-preact'
import { local, shift, type Snapshot } from '../domain.js'
import { inactive, nutrition, type Rule, type Weight } from '../nutrition.js'
import type { Save } from './forms.js'

type Props = { state: Snapshot; save: Save; back: () => void; pending: boolean }
const dateLabel = (date: string) => date.split('-').reverse().join('.')
const dayOf = ({ now, family }: Snapshot) => local(now, family.zone).slice(0, 10)
function WeightFields({
  birth,
  today,
  row,
  optional = false,
}: {
  birth: string
  today: string
  row?: Weight
  optional?: boolean
}) {
  return (
    <div class="pair">
      <label>
        Дата замера
        <input
          name="date"
          type="date"
          min={birth}
          max={today}
          defaultValue={row?.date ?? today}
          required
        />
      </label>
      <label>
        Вес, г
        <input
          name="grams"
          type="number"
          inputMode="numeric"
          min="100"
          max="50000"
          placeholder="г"
          defaultValue={row?.grams}
          required={!optional}
        />
      </label>
    </div>
  )
}
function Conflict({ reload }: { reload: () => void }) {
  return (
    <div class="notice" role="alert">
      Профиль обновился на другом устройстве.
      <button type="button" onClick={reload}>
        Открыть заново
      </button>
    </div>
  )
}
export function ProfileForm({ state, save, back, pending, weights }: Props & { weights: () => void }) {
  const [p] = useState(state.profile)
  const today = dayOf(state)
  const rule = p.rules.findLast((r) => r.date <= today) ?? inactive
  const [birth, setBirth] = useState(p.birth)
  const [mode, setMode] = useState(rule.mode)
  const [diet, setDiet] = useState(rule.diet)
  const [eligible, setEligible] = useState(rule.eligible)
  const changed = p.version !== state.profile.version
  const last = p.weights.at(-1)
  return (
    <>
      <h2>Профиль малыша</h2>
      <form
        class="form"
        onSubmit={(e) => {
          e.preventDefault()
          const fields = new FormData(e.currentTarget)
          save('profile', 'PATCH', {
            version: p.version,
            birth,
            birthWeight: Number(fields.get('birthWeight')) || null,
            mode,
            diet,
            eligible,
            manual: mode === 'manual' ? Number(fields.get('manual')) : rule.manual,
            ...(fields.get('grams')
              ? { date: fields.get('date'), grams: Number(fields.get('grams')) }
              : {}),
          })
        }}
      >
        <section class="panel form">
          <div class="subtitle">
            <Users />
            Общий для обоих родителей
          </div>
          <div class="pair">
            <label>
              Дата рождения
              <input
                type="date"
                value={birth}
                required
                max={today}
                onInput={(e) => setBirth(e.currentTarget.value)}
              />
            </label>
            <label>
              При рождении, г
              <input
                name="birthWeight"
                type="number"
                inputMode="numeric"
                min="100"
                max="50000"
                defaultValue={p.birthWeight ?? ''}
                placeholder="Необязательно"
              />
            </label>
          </div>
          {last ? (
            <button class="row line" type="button" onClick={weights}>
              <Scale />
              <span>
                <b>
                  {last.grams} г · {dateLabel(last.date)}
                </b>
                <small>История веса и новый замер</small>
              </span>
              <ChevronRight />
            </button>
          ) : (
            <>
              <h3>Последнее взвешивание</h3>
              <WeightFields today={today} birth={birth} optional />
              <small>
                Можно заполнить позже. Вес при рождении виден на графике и не участвует в расчёте.
              </small>
            </>
          )}
        </section>
        <section class="panel form">
          <h3>Ориентиры питания</h3>
          <label>
            Питание
            <select
              value={diet}
              onChange={(e) => {
                setDiet(e.currentTarget.value as Rule['diet'])
                setEligible(false)
              }}
            >
              <option value="other">Грудное или другое</option>
              <option value="formula">Только смесь</option>
              <option value="mixed">Смешанное</option>
              <option value="solids">С прикормом</option>
            </select>
          </label>
          <label>
            Суточный объём
            <select value={mode} onChange={(e) => setMode(e.currentTarget.value as Rule['mode'])}>
              <option value="off">Скрыть ориентиры</option>
              <option value="auto">Рассчитать по весу</option>
              <option value="manual">Задать вручную</option>
            </select>
          </label>
          {mode === 'manual' && (
            <label>
              По рекомендации педиатра, мл за сутки
              <input
                name="manual"
                type="number"
                required
                min="1"
                max="5000"
                inputMode="numeric"
                defaultValue={rule.manual ?? ''}
              />
            </label>
          )}
          {mode === 'auto' && (
            <>
              {diet === 'formula' && (
                <label class="settings-row">
                  Ребёнок доношенный, здоров и не нуждается в специальном питании
                  <input
                    type="checkbox"
                    checked={eligible}
                    onChange={(e) => setEligible(e.currentTarget.checked)}
                  />
                </label>
              )}
              <small>
                Расчёт доступен с 11-го дня жизни до шести месяцев для здоровых доношенных детей только
                на смеси. В остальных случаях можно указать объём от педиатра вручную.
              </small>
              {(diet !== 'formula' || !eligible || !last) && (
                <small>Ориентир появится, когда выполнены условия и записан вес.</small>
              )}
            </>
          )}
          {mode !== 'off' && (
            <p class="result">
              Это средние значения для сравнения. Учитывайте признаки голода и насыщения. Не нужно
              докармливать до отметки.
            </p>
          )}
        </section>
        {changed && <Conflict reload={back} />}
        <button class="action" disabled={changed || pending}>
          Сохранить профиль
        </button>
        <button class="link" type="button" onClick={back}>
          Отмена
        </button>
      </form>
    </>
  )
}

export function Guide({
  state,
  profile,
  settings,
  back,
}: {
  state: Snapshot
  profile: () => void
  settings: () => void
  back: () => void
}) {
  const { daily, each, slots, weight, factor, reason, rule, lateStart } = nutrition(state)
  return (
    <>
      <h2>Как считаем</h2>
      <section class="panel form">
        <h3>На полные сутки</h3>
        {daily ? (
          <>
            {factor && weight ? (
              <>
                <small>Вес от {dateLabel(weight.date)} · объёмный метод</small>
                <b class="equation">
                  {weight.grams} г ÷ {factor} ≈ {daily} мл
                </b>
              </>
            ) : (
              <b class="equation">Вручную · {daily} мл</b>
            )}
            {slots.length ? (
              <>
                <p class="sub">
                  От первого кормления сегодня до полуночи по дневному и ночному интервалам
                </p>
                <div class="slots">
                  {slots.slice(0, 12).map((s, i) => (
                    <span key={i}>{s}</span>
                  ))}
                  {slots.length > 12 && '…'}
                </div>
                {each ? (
                  <b class="equation">
                    {daily} ÷ {slots.length} ≈ {each} мл за раз
                  </b>
                ) : (
                  <p>
                    {lateStart
                      ? 'Первая запись позднее ожидаемой. Проверьте, все ли кормления внесены.'
                      : 'Проверьте интервалы. Расчёт порции вне диапазона 1–240 мл скрыт.'}
                  </p>
                )}
              </>
            ) : (
              <p>Средняя порция появится после первой записи сегодня.</p>
            )}
            <small>
              Перенос напоминания и уже выпитый объём не меняют расчёт. Если первые записи пропущены,
              среднее может быть завышено.
            </small>
          </>
        ) : (
          <p>
            {reason} {rule.mode === 'auto' && 'Можно задать ориентир вручную вместе с педиатром.'}
          </p>
        )}
        <p class="result">
          Ориентируйтесь на сигналы голода и насыщения ребёнка. Докармливать до отметки не нужно.
        </p>
        <details>
          <summary>Метод и ограничения</summary>
          <p class="sub">
            С 11-го дня до 2 месяцев делим вес в граммах на 5, с 2 до 4 месяцев на 6, с 4 до 6 месяцев на
            7. Используем последнее взвешивание за 30 дней. Авторасчёт свыше 960 мл скрыт. Это
            ограничения приложения. Индивидуальный объём обсудите с педиатром.
          </p>
          <a
            href="https://rsmu.ru/fileadmin/templates/DOC/Faculties/PF/Dept_pdb/Pitanie_2024.pdf#page=35"
            target="_blank"
            rel="noreferrer"
          >
            Пособие РНИМУ
          </a>{' '}
          ·{' '}
          <a
            href="https://www.healthychildren.org/English/ages-stages/baby/formula-feeding/Pages/amount-and-schedule-of-formula-feedings.aspx"
            target="_blank"
            rel="noreferrer"
          >
            Рекомендации AAP
          </a>
        </details>
      </section>
      <button class="action" onClick={profile}>
        Изменить профиль
      </button>
      <button class="link" onClick={settings}>
        Изменить интервалы
      </button>
      <button class="link" onClick={back}>
        Назад
      </button>
    </>
  )
}

function delta(grams: number) {
  return (grams > 0 ? '+' : '') + grams + ' г'
}
export function WeightChart({ state, open }: { state: Snapshot; open?: () => void }) {
  const [period, setPeriod] = useState(0)
  const [focus, setFocus] = useState('')
  const { weights, birth, birthWeight } = state.profile
  const all =
    birthWeight && weights[0]?.date !== birth
      ? [{ date: birth, grams: birthWeight }, ...weights]
      : weights
  const points = period ? all.filter((w) => w.date >= shift(dayOf(state), 1 - period)) : all
  const start = points[0],
    end = points.at(-1)
  const active = points.find((w) => w.date === focus) ?? end
  const values = points.map((w) => w.grams)
  const min = Math.floor(Math.min(...values) / 100) * 100
  const max = Math.max(min + 100, Math.ceil(Math.max(...values) / 100) * 100)
  const x = (w: Weight) =>
    points.length < 2
      ? 50
      : (100 * (Date.parse(w.date) - Date.parse(start.date))) /
        (Date.parse(end!.date) - Date.parse(start.date))
  const y = (w: Weight) => (100 * (max - w.grams)) / (max - min)
  return (
    <section class="panel form">
      <div class="row">
        <h3>Динамика веса</h3>
        <div class="switch">
          {[30, 0].map((n) => (
            <button
              key={n}
              aria-pressed={period === n}
              onClick={() => {
                setPeriod(n)
                setFocus('')
              }}
            >
              {n ? '30 дней' : 'Всё'}
            </button>
          ))}
        </div>
      </div>
      {active && end ? (
        <>
          <div class="row" aria-live="polite">
            <b class="equation">{active.grams} г</b>
            <small>{dateLabel(active.date)}</small>
          </div>
          <div class="weightPlot">
            <small>{max}</small>
            <small>{min}</small>
            <div
              class="curve"
              role="slider"
              aria-label="Замер на графике"
              tabIndex={0}
              aria-valuemin={1}
              aria-valuemax={points.length}
              aria-valuenow={points.indexOf(active) + 1}
              aria-valuetext={dateLabel(active.date) + ' · ' + active.grams + ' г'}
              onKeyDown={(e) => {
                const i = points.indexOf(active)
                const steps: Record<string, number> = {
                  ArrowLeft: i - 1,
                  ArrowRight: i + 1,
                  ArrowDown: i - 1,
                  ArrowUp: i + 1,
                  Home: 0,
                  End: points.length - 1,
                }
                if (Object.hasOwn(steps, e.key)) {
                  e.preventDefault()
                  setFocus(points[Math.max(0, Math.min(points.length - 1, steps[e.key]))].date)
                }
              }}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                const at = ((e.clientX - rect.left) * 100) / rect.width
                setFocus(
                  points.reduce((best, w) => (Math.abs(x(w) - at) < Math.abs(x(best) - at) ? w : best))
                    .date,
                )
              }}
            >
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <polyline
                  vector-effect="non-scaling-stroke"
                  fill="none"
                  stroke="currentColor"
                  points={points.map((w) => x(w) + ',' + y(w)).join(' ')}
                />
              </svg>
              {points.map((w) => (
                <i
                  key={w.date}
                  class={active === w ? 'current' : ''}
                  style={{ left: x(w) + '%', top: y(w) + '%' }}
                />
              ))}
            </div>
          </div>
          {points.length > 1 ? (
            <>
              <div class="row">
                <small>{dateLabel(start.date)}</small>
                <small>{dateLabel(end.date)}</small>
              </div>
              <div class="row">
                <span>Изменение за период</span>
                <b>{delta(end.grams - start.grams)}</b>
              </div>
            </>
          ) : (
            <small>Добавьте второй замер, чтобы увидеть динамику.</small>
          )}
        </>
      ) : (
        <small>
          {period ? 'За 30 дней нет замеров.' : 'Здесь появится график после первого замера.'}
        </small>
      )}
      {open && (
        <button class="link" onClick={open}>
          История и новый замер <ChevronRight />
        </button>
      )}
    </section>
  )
}

export function Weights({ state, save, back, pending, notice }: Props & { notice: string }) {
  const [edit, setEdit] = useState<{ row?: Weight; version: number }>()
  const [confirm, setConfirm] = useState(false)
  const { weights, birth, birthWeight, version } = state.profile
  const changed = edit && edit.version !== version
  function select(row?: Weight) {
    setEdit({ row, version })
    setConfirm(false)
    window.scrollTo(0, 0)
  }
  return (
    <>
      <div class="row">
        <h2>Вес малыша</h2>
        {!edit && (
          <button class="link" onClick={() => select()}>
            <Plus />
            Замер
          </button>
        )}
      </div>
      {!edit && notice && (
        <div class="result" role="status">
          {notice}
        </div>
      )}
      {edit && (
        <form
          key={edit.row?.date ?? 'new'}
          class="panel form"
          onSubmit={(e) => {
            e.preventDefault()
            const fields = new FormData(e.currentTarget)
            save('weights', 'PUT', {
              version: edit.version,
              previous: edit.row?.date,
              date: fields.get('date'),
              grams: Number(fields.get('grams')),
            })
          }}
        >
          <h3>{edit.row ? 'Изменить замер' : 'Новое взвешивание'}</h3>
          <WeightFields today={dayOf(state)} birth={birth} row={edit.row} />
          <small>Один замер в день. Чтобы исправить значение, выберите запись в истории.</small>
          {changed ? (
            <Conflict reload={() => setEdit(undefined)} />
          ) : (
            <>
              <button class="action" disabled={pending}>
                Сохранить вес
              </button>
              {edit.row && (
                <button
                  class="link danger"
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    confirm
                      ? save('weights', 'DELETE', { version: edit.version, previous: edit.row?.date })
                      : setConfirm(true)
                  }
                >
                  {confirm ? 'Подтвердить удаление' : 'Удалить замер'}
                </button>
              )}
            </>
          )}
          <button class="link" type="button" onClick={() => setEdit(undefined)}>
            Отмена
          </button>
        </form>
      )}
      <WeightChart state={state} />
      <section class="panel">
        <h3>История взвешиваний</h3>
        {weights
          .slice()
          .reverse()
          .map((w, i) => {
            const prev =
              weights[weights.length - i - 2]?.grams ?? (w.date !== birth ? birthWeight : null)
            return (
              <button class="row line" key={w.date} onClick={() => select(w)}>
                <span>
                  <b>{w.grams} г</b>
                  <small>{dateLabel(w.date)}</small>
                </span>
                {prev && <small>{delta(w.grams - prev)}</small>}
                <ChevronRight />
              </button>
            )
          })}
        {birthWeight && (
          <div class="row line">
            <span>
              <b>{birthWeight} г</b>
              <small>При рождении · {dateLabel(birth)}</small>
            </span>
          </div>
        )}
        {!weights.length && <p class="sub">Нажмите «+ Замер», чтобы записать вес.</p>}
      </section>
      <button class="link" onClick={back}>
        Назад
      </button>
    </>
  )
}
