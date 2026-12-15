import { useState } from 'preact/hooks'
import {
  ArrowLeft,
  ArrowUpRight,
  Blocks,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  Footprints,
  Heart,
  MessageCircle,
  Milk,
  Sparkles,
} from 'lucide-preact'
import { dateLabel } from '../dates.js'
import { weekDates } from '../development.js'
import { sources, tones, weeks } from '../weeks.js'

type Age = { birth: string; current: number | null }
type Week = (typeof weeks)[number]
const icons = { look: Eye, chat: MessageCircle, move: Footprints, care: Heart, play: Blocks, food: Milk }

function Badge({ week }: { week?: Week }) {
  const Icon = week ? icons[week.topic] : BookOpen
  return (
    <span class="weekBadge" aria-hidden="true">
      <Icon />
      <Sparkles />
    </span>
  )
}

export function WeekCard({ birth, current, open }: Age & { open: () => void }) {
  const week = current ? weeks[current - 1] : undefined
  return (
    <button class="weekBanner" data-tone={week?.tone} onClick={open}>
      <Badge week={week} />
      <span class="weekCaption">
        <span>
          {week
            ? current + '-я неделя · ' + tones[week.tone]
            : (birth ? 'Архив' : 'С рождения') + ' · ' + weeks.length + ' недели'}
        </span>
        <b>{week?.title ?? 'Развитие малыша'}</b>
      </span>
      <ChevronRight aria-hidden="true" />
    </button>
  )
}

const unicef = 'https://www.unicef.org/eca/ru/родительство/развитие-ребёнка/'
const parenting = 'https://www.unicef.org/parenting/child-care/'

function reading({ refs, topic }: Week) {
  if (refs.includes('crying')) return ['ЮНИСЕФ', 'Почему малыши плачут', parenting + 'why-babies-cry']
  if (refs.includes('parting'))
    return ['ЮНИСЕФ', 'Как помочь при расставании', parenting + 'managing-child-separation-anxiety']
  if (refs.includes('spurts'))
    return ['Cleveland Clinic', 'Как заметить скачок роста', sources.spurts[1]]
  if (refs.includes('teeth')) return ['NHS', 'Как помочь, когда режутся зубы', sources.ring[1]]
  if (refs.includes('eyes')) return ['AAP', 'Какого цвета будут глаза малыша?', sources.eyes[1]]
  if (refs.includes('reflex')) return ['AAP', 'Почему новорождённый умеет «шагать»?', sources.reflex[1]]
  if (refs.includes('saliva')) return ['AAP', 'Зачем малышу столько слюны?', sources.saliva[1]]
  if (topic === 'play') return ['ЮНИСЕФ', 'Во что поиграть дома', parenting + 'games-child-development']
  if (topic === 'chat' || topic === 'look')
    return [
      'ЮНИСЕФ',
      'Правда или вымысел? Факты о младенцах',
      unicef + 'правда-или-вымысел-факты-о-младенцах',
    ]
  return ['ЮНИСЕФ', 'Этапы развития ребёнка', unicef + 'этапы-развития-ребёнка']
}

function dateRange(birth: string, number: number) {
  const { start, end } = weekDates(birth, number)
  return dateLabel(start) + ' – ' + dateLabel(end)
}

export function WeekReader({
  birth,
  current,
  back,
  profile,
}: Age & { back: () => void; profile: () => void }) {
  // Follow the family date until the reader deliberately picks another week.
  const [picked, setPicked] = useState<number>()
  const number = picked ?? current ?? (birth ? weeks.length : 1)
  const week = weeks[number - 1]
  const [publisher, title, href] = reading(week)
  function show(next: number) {
    setPicked(next === current ? undefined : next)
    window.scrollTo(0, 0)
  }
  return (
    <>
      <div class="row">
        <button class="link" onClick={back}>
          <ArrowLeft /> Главная
        </button>
        {current && current !== number && (
          <button class="link" onClick={() => show(current)}>
            К текущей неделе
          </button>
        )}
        {!birth && (
          <button class="link" onClick={profile}>
            Указать дату рождения
          </button>
        )}
      </div>
      <div class="weekPager">
        <button aria-label="Предыдущая неделя" disabled={number === 1} onClick={() => show(number - 1)}>
          <ChevronLeft />
        </button>
        <label>
          <span>
            {number}-я неделя <ChevronDown />
          </span>
          <small>{birth ? dateRange(birth, number) : 'Всего ' + weeks.length + ' недели'}</small>
          <select
            aria-label="Выбрать неделю"
            value={number}
            onChange={(e) => show(Number(e.currentTarget.value))}
          >
            {weeks.map((item, i) => (
              <option key={i} value={i + 1}>
                {i + 1}. {item.title}
                {i + 1 === current ? ' · сейчас' : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          aria-label="Следующая неделя"
          disabled={number === weeks.length}
          onClick={() => show(number + 1)}
        >
          <ChevronRight />
        </button>
      </div>
      <div class="weekBanner" data-tone={week.tone} aria-live="polite" aria-atomic="true">
        <Badge week={week} />
        <div class="weekCaption">
          <span>
            {current === number ? 'Сейчас · ' : ''}
            {tones[week.tone]}
          </span>
          <h2>{week.title}</h2>
        </div>
      </div>
      <p class="sub weekIntro">
        У каждого малыша свой темп. Цвет подсказывает тему недели и не предсказывает самочувствие.
      </p>
      {week.blocks.map(([heading, fact, idea]) => (
        <article class="panel weekFact" key={heading}>
          <h3>{heading}</h3>
          <p>{fact}</p>
          <p>
            <b>Что можно сделать</b>
            {idea}
          </p>
        </article>
      ))}
      {week.refs.includes('crying') && (
        <p class="notice">
          Если плач звучит необычно или ребёнок непрерывно плачет и не успокаивается, срочно обратитесь
          за медицинской помощью.
        </p>
      )}
      <a class="panel weekArticle" href={href} target="_blank" rel="noreferrer">
        <BookOpen aria-hidden="true" />
        <span>
          <small>Почитать ещё · {publisher}</small>
          {title}
        </span>
        <ArrowUpRight aria-hidden="true" />
      </a>
      <details class="weekSources" key={number}>
        <summary>Как читать календарь и источники</summary>
        <p>
          Недели считаем от даты рождения. Навыки описаны для примерного возраста. Если малыш родился
          раньше срока, обсудите с педиатром скорректированный возраст.
        </p>
        <p>
          Если ребёнок перестал делать то, что уже умел, или вас что-то беспокоит, обратитесь к педиатру.
        </p>
        <ul>
          {Object.entries(tones).map(([tone, name]) => (
            <li data-tone={tone} key={tone}>
              {name}
            </li>
          ))}
        </ul>
        {[...week.refs, 'preterm' as const].map((id) => (
          <a key={id} href={sources[id][1]} target="_blank" rel="noreferrer">
            {sources[id][0]} <ArrowUpRight aria-hidden="true" />
          </a>
        ))}
      </details>
    </>
  )
}
