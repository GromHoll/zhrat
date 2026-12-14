import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-preact'
import { dateLabel, monthGrid, months, twoDigits, weekdays } from '../dates.js'
import { shift } from '../domain.js'

type Field = {
  label: string
  name?: string
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
}

function useField({ value, defaultValue = '', onChange }: Field) {
  const [draft, setDraft] = useState(defaultValue)
  return [
    value ?? draft,
    (next: string) => {
      setDraft(next)
      onChange?.(next)
    },
  ] as const
}

export function TimeField(props: Field) {
  const [time, change] = useField(props)
  const [hour, minute] = time.split(':')
  return (
    <div class="dateTimeField" role="group" aria-label={props.label}>
      {props.label}
      {props.name && <input type="hidden" name={props.name} value={time} />}
      <div class="clockField">
        <ChevronDown aria-hidden="true" />
        <select
          aria-label={props.label + ', часы'}
          value={hour}
          onChange={(e) => change(e.currentTarget.value + ':' + minute)}
        >
          {Array.from({ length: 24 }, (_, i) => (
            <option key={i}>{twoDigits(i)}</option>
          ))}
        </select>
        <span aria-hidden="true">:</span>
        <select
          aria-label={props.label + ', минуты'}
          value={minute}
          onChange={(e) => change(hour + ':' + e.currentTarget.value)}
        >
          {Array.from({ length: 60 }, (_, i) => (
            <option key={i}>{twoDigits(i)}</option>
          ))}
        </select>
        <ChevronDown aria-hidden="true" />
      </div>
    </div>
  )
}

type DateProps = Field & { today: string; min?: string; compact?: boolean }

export function DateField(props: DateProps) {
  const { label, today, name, compact } = props
  const min = props.min || '1900-01-01'
  const [date, change] = useField(props)
  const [open, setOpen] = useState(false)
  const invalid = date && (date < min || date > today)
  return (
    <div class="dateTimeField">
      {!compact && label}
      {name && <input type="hidden" name={name} value={date} />}
      <button
        type="button"
        class="calendarField"
        aria-haspopup="dialog"
        aria-label={label + (date ? ', ' + dateLabel(date) : '')}
        onClick={() => setOpen(true)}
      >
        <CalendarDays aria-hidden="true" />
        {date ? dateLabel(date) : 'Выбрать дату'}
      </button>
      {invalid && (
        <small role="alert">
          Выберите дату с {dateLabel(min)} по {dateLabel(today)}.
        </small>
      )}
      {open && (
        <Calendar
          label={label}
          date={date}
          min={min}
          today={today}
          select={change}
          close={() => setOpen(false)}
        />
      )}
    </div>
  )
}

type CalendarProps = {
  label: string
  date: string
  min: string
  today: string
  select: (date: string) => void
  close: () => void
}

function Calendar({ label, date, min, today, select, close }: CalendarProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const clamp = (d: string) => (d < min ? min : d > today ? today : d)
  const [cursor, setCursor] = useState(clamp(date || today))
  const month = cursor.slice(0, 7)
  const year = Number(cursor.slice(0, 4))
  const firstMonth = min.slice(0, 7)
  const lastMonth = today.slice(0, 7)
  const lastYear = Number(today.slice(0, 4))
  const { offset, days } = monthGrid(month)
  const moveFocus = useRef(true)
  useLayoutEffect(() => {
    const el = dialog.current!
    if (!el.open) el.showModal()
    if (moveFocus.current) el.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus()
    moveFocus.current = false
  }, [cursor])
  function goMonth(next: string) {
    const bounded = next < firstMonth ? firstMonth : next > lastMonth ? lastMonth : next
    const { days } = monthGrid(bounded)
    setCursor(clamp(days[Number(cursor.slice(8)) - 1] ?? days[days.length - 1]))
  }
  function choose(day: string) {
    dialog.current!.close()
    select(day)
  }
  return (
    <dialog
      ref={dialog}
      class="calendar"
      aria-label={label}
      onClose={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}
    >
      <div class="calendarBody">
        <h3>{label}</h3>
        <div class="calendarNav">
          <button
            type="button"
            disabled={month === firstMonth}
            aria-label="Предыдущий месяц"
            onClick={() => goMonth(shift(days[0], -1).slice(0, 7))}
          >
            <ChevronLeft />
          </button>
          <select aria-label="Месяц" value={month} onChange={(e) => goMonth(e.currentTarget.value)}>
            {months.map((text, i) => {
              const value = year + '-' + twoDigits(i + 1)
              return (
                <option key={value} value={value} disabled={value < firstMonth || value > lastMonth}>
                  {text}
                </option>
              )
            })}
          </select>
          <select
            aria-label="Год"
            value={year}
            onChange={(e) => goMonth(e.currentTarget.value + month.slice(4))}
          >
            {Array.from({ length: lastYear - Number(min.slice(0, 4)) + 1 }, (_, i) => (
              <option key={i}>{lastYear - i}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={month === lastMonth}
            aria-label="Следующий месяц"
            onClick={() => goMonth(shift(days[days.length - 1], 1).slice(0, 7))}
          >
            <ChevronRight />
          </button>
        </div>
        <div
          class="calendarDays"
          onKeyDown={(e) => {
            const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key]
            if (!step) return
            e.preventDefault()
            const next = clamp(shift(cursor, step))
            if (next === cursor) return
            moveFocus.current = true
            setCursor(next)
          }}
        >
          {weekdays.map((name) => (
            <span key={name}>{name}</span>
          ))}
          {days.map((d, i) => (
            <button
              type="button"
              key={d}
              style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}
              disabled={d < min || d > today}
              tabIndex={d === cursor ? 0 : -1}
              aria-current={d === today ? 'date' : undefined}
              aria-pressed={d === date}
              aria-label={dateLabel(d)}
              onClick={() => choose(d)}
            >
              {i + 1}
            </button>
          ))}
        </div>
        <div class="row">
          <button type="button" class="link" onClick={() => dialog.current!.close()}>
            Отмена
          </button>
          <button type="button" class="link" onClick={() => choose(today)}>
            Сегодня
          </button>
        </div>
      </div>
    </dialog>
  )
}
