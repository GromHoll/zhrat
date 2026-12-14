import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Clock3, Keyboard } from 'lucide-preact'
import { timeFromDigits, twoDigits, wheelValue } from '../dates.js'

const rowHeight = 44

function rowAt(element: HTMLDivElement) {
  return Math.round(element.scrollTop / rowHeight)
}

type WheelProps = {
  label: string
  initial: string
  count: number
  wheel: { current: HTMLDivElement | null }
}

function Wheel({ label, initial, count, wheel }: WheelProps) {
  const [index, setIndex] = useState(count + Number(initial))
  const value = wheelValue(index, count)
  useLayoutEffect(() => {
    const el = wheel.current!
    el.scrollTop = (count + Number(initial)) * rowHeight
    // Keep an extra turn on either side so crossing 00 requires only one step.
    function recenter() {
      const current = rowAt(el)
      if (current < count || current >= 2 * count) {
        el.scrollTop = (count + wheelValue(current, count)) * rowHeight
      }
    }
    el.addEventListener('scrollend', recenter)
    return () => el.removeEventListener('scrollend', recenter)
  }, [count, initial])

  function move(next: number) {
    wheel.current!.scrollTop = (count + wheelValue(next, count)) * rowHeight
  }
  return (
    <div
      class="timeWheel"
      ref={wheel}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={count - 1}
      aria-valuenow={value}
      aria-valuetext={twoDigits(value)}
      onScroll={(e) => setIndex(rowAt(e.currentTarget))}
      onKeyDown={(e) => {
        const next = {
          ArrowUp: value + 1,
          ArrowDown: value - 1,
          PageUp: value + 5,
          PageDown: value - 5,
          Home: 0,
          End: count - 1,
        }[e.key]
        if (next === undefined) return
        e.preventDefault()
        move(next)
      }}
    >
      {Array.from({ length: 3 * count }, (_, i) => (
        <div key={i} aria-hidden="true" class={i === index ? 'picked' : ''} onClick={() => move(i)}>
          {twoDigits(i % count)}
        </div>
      ))}
    </div>
  )
}

type PickerProps = { label: string; time: string; finish: (value?: string) => void }

export function TimePicker({ label, time, finish }: PickerProps) {
  const [typing, setTyping] = useState(false)
  const [digits, setDigits] = useState(time.split(':'))
  const [hour, minute] = digits
  const hours = useRef<HTMLDivElement>(null)
  const minutes = useRef<HTMLDivElement>(null)
  const hourInput = useRef<HTMLInputElement>(null)
  const minuteInput = useRef<HTMLInputElement>(null)
  const typed = timeFromDigits(hour, minute)
  useLayoutEffect(() => {
    if (typing) {
      hourInput.current!.focus()
      hourInput.current!.select()
    } else hours.current!.focus({ preventScroll: true })
  }, [typing])

  // Read the visible rows even if the last scroll event hasn't fired yet.
  function currentTime() {
    if (typing) return typed
    const h = wheelValue(rowAt(hours.current!), 24)
    const m = wheelValue(rowAt(minutes.current!), 60)
    return twoDigits(h) + ':' + twoDigits(m)
  }
  function confirm() {
    const value = currentTime()
    if (value) finish(value)
  }
  return (
    <div
      class="timePicker"
      style={{ '--tick': rowHeight + 'px' }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault()
          confirm()
        }
      }}
    >
      <div class="row">
        <h3>{label}</h3>
        <button
          type="button"
          class="pickerMode"
          disabled={typing && !typed}
          aria-label={typing ? 'Выбрать прокруткой' : 'Ввести цифрами'}
          onClick={() => {
            const value = currentTime()
            if (value) {
              setDigits(value.split(':'))
              setTyping(!typing)
            }
          }}
        >
          {typing ? <Clock3 /> : <Keyboard />}
        </button>
      </div>
      <div class="timeColumns timeLabels" aria-hidden="true">
        <span>Часы</span>
        <span>Минуты</span>
      </div>
      {typing ? (
        <>
          <div class="timeColumns timeDigits">
            {['Часы', 'Минуты'].map((name, i) => (
              <input
                key={name}
                ref={i ? minuteInput : hourInput}
                type="text"
                inputMode="numeric"
                maxLength={2}
                autoComplete="off"
                aria-label={name}
                value={digits[i]}
                placeholder="00"
                onFocus={(e) => e.currentTarget.select()}
                onInput={(e) => {
                  const el = e.currentTarget
                  const next = el.value.replace(/\D/g, '')
                  el.value = next
                  setDigits(i ? [hour, next] : [next, minute])
                  if (!i && next.length === 2 && Number(next) < 24) {
                    minuteInput.current!.focus()
                    minuteInput.current!.select()
                  }
                }}
              />
            ))}
          </div>
          <small role="status">
            {typed ? '24-часовой формат' : 'Часы от 00 до 23, минуты от 00 до 59'}
          </small>
        </>
      ) : (
        <div class="timeColumns timeWheels">
          <Wheel wheel={hours} label="Часы" count={24} initial={hour} />
          <Wheel wheel={minutes} label="Минуты" count={60} initial={minute} />
        </div>
      )}
      <div class="pair">
        <button type="button" class="secondary" onClick={() => finish()}>
          Отмена
        </button>
        <button type="button" class="action" disabled={typing && !typed} onClick={confirm}>
          Готово
        </button>
      </div>
    </div>
  )
}
