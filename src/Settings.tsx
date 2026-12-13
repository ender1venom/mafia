import { useId, useState, type CSSProperties } from 'react'
import { CircleAlert, Layers3, LockKeyhole, Minus, Plus, SlidersHorizontal, Timer } from 'lucide-react'
import {
  autoDeck, deckError, DURATION_LIMITS, PHASE_NAMES, PRESETS, ROLE_INFO, ROLES, TIMED_PHASES,
  type Action, type Deck, type Role, type Settings, type View,
} from './types'
import './settings.css'

const TABS = [
  { name: 'Правила', icon: SlidersHorizontal },
  { name: 'Время', icon: Timer },
  { name: 'Роли', icon: Layers3 },
]

const RULES = [
  ['anonymousVotes', 'Тайное голосование', 'В конце видны только итоги. Кто за кого голосовал, остаётся в тайне.'],
  ['allowSkip', 'Можно воздержаться', 'Игрок может завершить свой ход, не выбирая кандидата.'],
  ['runoff', 'Переголосование при ничьей', 'При равенстве голосов лидеры выходят во второй тур. Повторная ничья спасает всех.'],
  ['fastVote', 'Досрочный подсчёт', 'Голосование заканчивается, как только все живые игроки сделали выбор.'],
  ['revealRoles', 'Раскрывать роли выбывших', 'Город узнаёт роль игрока сразу после его выбытия.'],
  ['deadChat', 'Чат выбывших', 'У выбывших есть отдельный чат. Живые игроки его не видят.'],
] as const

const TEMPOS = [['quick', 'Быстро'], ['classic', 'Классика'], ['long', 'Без спешки']] as const

const HINTS: Record<Role, string> = {
  citizen: 'Ищет мафию днём и голосует.',
  mafia: 'Ночью выбирает жертву вместе с сообщниками.',
  don: 'Решает исход ничьей при выборе цели мафии.',
  detective: 'Проверяет одного игрока за ночь.',
  doctor: 'Спасает одного игрока от всех атак.',
  beauty: 'Блокирует ночной ход одного игрока.',
  maniac: 'Играет за себя. Атакует каждую ночь.',
  bodyguard: 'Принимает удар вместо другого игрока.',
}

const countCards = (deck: Deck) => ROLES.reduce((sum, role) => sum + deck[role], 0)
const playerCount = (n: number) => `${n} ${n === 1 ? 'игрок' : n < 5 ? 'игрока' : 'игроков'}`

function Counter({ name, value, min, max, change }: {
  name: string
  value: number
  min: number
  max: number
  change?: (next: number) => void
}) {
  if (!change) return <span className="cfg-count" aria-label={name}>{value}</span>
  return <div className="cfg-counter">
    <button type="button" aria-label={`Уменьшить · ${name}`} disabled={value <= min}
      onClick={() => change(value - 1)}><Minus size={16} /></button>
    <output aria-label={name}>{value}</output>
    <button type="button" aria-label={`Увеличить · ${name}`} disabled={value >= max}
      onClick={() => change(value + 1)}><Plus size={16} /></button>
  </div>
}

export function RoomSettings({ view, send, close }: {
  view: View
  send: (a: Action) => void
  close: () => void
}) {
  const id = useId()
  const [tab, setTab] = useState(0)
  const [draft, setDraft] = useState(view.settings)
  const [lastManual, setLastManual] = useState(view.settings.deck)
  const editable = view.myId === view.hostId && view.phase === 'lobby'
  const settings = editable ? draft : view.settings
  const players = view.players.length
  const manual = settings.deck !== null
  const deck = settings.deck ?? autoDeck(players)
  const total = countCards(deck)
  const patch = (updates: Partial<Settings>) => setDraft(previous => ({ ...previous, ...updates }))

  const invalidPhase = TIMED_PHASES.find(phase => {
    const [min, max] = DURATION_LIMITS[phase]
    const value = settings.durations[phase]
    return !Number.isInteger(value) || value < min || value > max
  })
  const error = settings.maxPlayers < players ? 'Лимит мест меньше числа игроков в комнате.'
    : invalidPhase ? `Проверьте время этапа «${PHASE_NAMES[invalidPhase]}».`
    : manual && total > settings.maxPlayers ? 'В колоде больше карт, чем мест в комнате. Увеличьте лимит или уменьшите колоду.'
    : manual ? deckError(deck, total) : null

  return <div className="cfg-editor">
    <div className="cfg-tabs" role="tablist" aria-label="Разделы настроек">
      {TABS.map(({ name, icon: Icon }, index) =>
        <button key={name} type="button" role="tab" id={`${id}-tab-${index}`} aria-selected={tab === index}
          aria-controls={`${id}-panel`} tabIndex={tab === index ? 0 : -1} onClick={() => setTab(index)}
          onKeyDown={event => {
            if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const target = event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1
              : (index + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length
            setTab(target)
            document.getElementById(`${id}-tab-${target}`)?.focus()
          }}><Icon size={16} aria-hidden />{name}</button>)}
    </div>

    {!editable && <div className="cfg-note">
      <LockKeyhole size={15} /> {view.phase === 'lobby'
        ? 'Настройки меняет создатель комнаты.'
        : 'Настройки можно изменить в лобби между партиями.'}
    </div>}

    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tab}`}>
      {tab === 0 && <>
        <div className="cfg-row">
          <div className="cfg-copy"><strong>Мест в комнате</strong><span>От 4 до 16, включая ботов.</span></div>
          <Counter name="Мест в комнате" value={settings.maxPlayers} min={Math.max(4, players)} max={16}
            change={editable ? maxPlayers => patch({ maxPlayers }) : undefined} />
        </div>
        {RULES.map(([key, title, description]) =>
          <button key={key} type="button" role="switch" className="cfg-row cfg-rule"
            aria-checked={settings[key]} aria-labelledby={`${id}-${key}`} aria-describedby={`${id}-${key}-detail`}
            disabled={!editable} onClick={() => patch({ [key]: !settings[key] })}>
            <span className="cfg-copy"><strong id={`${id}-${key}`}>{title}</strong>
              <span id={`${id}-${key}-detail`}>{description}</span></span>
            <span className="cfg-toggle" aria-hidden />
          </button>)}
      </>}

      {tab === 1 && <>
        <div className="cfg-options" role="group" aria-label="Темп игры">
          {TEMPOS.map(([preset, label]) => <button type="button" key={preset} disabled={!editable}
            aria-pressed={TIMED_PHASES.every(p => settings.durations[p] === PRESETS[preset][p])}
            onClick={() => patch({ durations: { ...PRESETS[preset] } })}>{label}</button>)}
        </div>
        {TIMED_PHASES.map(phase => {
          const [min, max] = DURATION_LIMITS[phase]
          const value = settings.durations[phase]
          const clamp = (n: number) => Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : min
          const inactive = phase === 'runoff' && !settings.runoff
          const update = (n: number) => setDraft(previous => ({
            ...previous, durations: { ...previous.durations, [phase]: n },
          }))
          return <div key={phase} className={`cfg-time${inactive ? ' cfg-inactive' : ''}`}>
            <label htmlFor={`${id}-${phase}`} title={`От ${min} до ${max} секунд`}>{PHASE_NAMES[phase]}</label>
            <input type="range" min={min} max={max} value={clamp(value)}
              disabled={inactive || !editable} aria-label={`${PHASE_NAMES[phase]}, секунды`}
              style={{ '--cfg-progress': `${100 * (clamp(value) - min) / (max - min)}%` } as CSSProperties}
              onChange={event => update(event.currentTarget.valueAsNumber)} />
            <div className="cfg-seconds">
              <input type="number" id={`${id}-${phase}`} min={min} max={max} inputMode="numeric"
                aria-invalid={invalidPhase === phase} value={Number.isFinite(value) ? value : ''}
                title={`От ${min} до ${max} секунд`}
                disabled={inactive || !editable} onFocus={event => event.currentTarget.select()}
                onChange={event => update(event.currentTarget.valueAsNumber)} onBlur={() => update(clamp(value))} />
              <span>с</span>
            </div>
          </div>
        })}
        <div className="cfg-hint">Чтобы пропустить последнее слово, укажите 0 секунд.
          {!settings.runoff && ' Переголосование выключено на вкладке «Правила».'}</div>
      </>}

      {tab === 2 && <>
        <div className="cfg-options" role="group" aria-label="Состав колоды">
          <button type="button" disabled={!editable} aria-pressed={!manual} onClick={() => {
            if (manual) setLastManual(deck)
            patch({ deck: null })
          }}>Автоподбор</button>
          <button type="button" disabled={!editable} aria-pressed={manual}
            onClick={() => !manual && patch({ deck: lastManual ?? deck })}>Вручную</button>
        </div>
        {manual ? <div className="cfg-row">
          <div className="cfg-copy"><strong>Карт в колоде</strong>
            <span>Свободные места занимают мирные жители.</span>
          </div>
          <Counter name="Карт в колоде" value={total} min={Math.max(4, total - deck.citizen)}
            max={settings.maxPlayers}
            change={editable ? next => patch({ deck: { ...deck, citizen: deck.citizen + next - total } }) : undefined} />
        </div> : <div className="cfg-hint">{players < 4
          ? 'Пока показана колода для четырёх игроков.'
          : `За столом ${playerCount(players)}.`} Состав колоды меняется вместе с числом игроков.</div>}
        {manual && total !== players && <div className="cfg-hint">За столом {playerCount(players)}.
          Для старта число игроков и карт должно совпадать.</div>}
        {ROLES.map(role => {
          const name = ROLE_INFO[role].name
          const max = Math.min(role === 'mafia' ? 16 : 1, deck.citizen + deck[role])
          return <div key={role} className="cfg-row cfg-role">
            <img src={`./art/${role}.webp`} width={42} height={52} alt="" />
            <div className="cfg-copy"><strong>{name}</strong><span>{HINTS[role]}</span></div>
            <Counter name={name} value={deck[role]} min={0} max={max}
              change={editable && manual && role !== 'citizen' ? next =>
                patch({ deck: { ...deck, [role]: next, citizen: deck.citizen + deck[role] - next } }) : undefined} />
          </div>
        })}
      </>}
    </div>

    <div className="cfg-footer">
      {editable && error && <div className="cfg-error" role="alert"><CircleAlert size={16} />{error}</div>}
      <div className="cfg-actions">
        <button type="button" className="btn secondary" onClick={close}>{editable ? 'Отмена' : 'Закрыть'}</button>
        {editable && <button type="button" className="btn primary" disabled={Boolean(error)}
          onClick={() => { send({ type: 'settings', settings }); close() }}>Сохранить</button>}
      </div>
    </div>
  </div>
}
