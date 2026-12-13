import {
  autoDeck, AVATAR_IDS, deckError, defaultSettings, DURATION_LIMITS, PASS, PHASE_NAMES, REACTIONS, ROLE_INFO, ROLES, TIMED_PHASES,
  type Action, type Channel, type Deck, type Message, type Phase, type Profile, type Role, type Settings,
  type Team, type TimedPhase, type View, type Winner,
} from './types'
import { findMentions } from './mentions'

interface Seat extends Profile {
  bot: boolean
  online: boolean
  disconnectedAt: number | null
  left: boolean
  alive: boolean
  role: Role
  choice: string | null
  lastTarget: string | null
  selfHealed: boolean
  checked: Record<string, Team>
  due: number | null
  lastChat: number | null
}

interface State {
  seats: Seat[]
  settings: Settings
  phase: Phase
  round: number
  deadline: number | null
  pausedAt: number | null
  messages: (Message & { to?: string })[]
  messageId: number
  botId: number
  lastWordsId: string | null
  runoffIds: string[]
  summary: string
  winner: Winner | null
  quietRounds: number
  aliveAtStart: number
  botDiscussion?: {
    speakers: Record<string, string[]>
    replies: { bot: string; speaker: string; target: string }[]
  }
}

const BOT_NAMES = [
  'Роза', 'Фрэнк', 'Томми', 'Нина', 'Леон', 'София', 'Сэм', 'Вера',
  'Макс', 'Элла', 'Бруно', 'Джина', 'Тони', 'Луиза', 'Эдди', 'Марко',
]
const TEAM_NAMES = { town: 'на стороне города', mafia: 'мафия', maniac: 'маньяк' }
const ENDING = { town: 'Город победил!', mafia: 'Мафия победила!', maniac: 'Маньяк победил!', draw: 'Ничья!' }
const controls = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u

function randomInt(n: number): number {
  const uint = crypto.getRandomValues(new Uint32Array(1))[0]
  return Math.floor(uint / 4294967296 * n)
}
function shuffle<T>(source: readonly T[]): T[] {
  const arr = source.slice()
  for (let i = arr.length - 1; i > 0; --i) {
    const j = randomInt(i + 1)
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}
function profile(p: Profile): Profile {
  return { id: p.id, name: p.name.trim().normalize(), avatar: p.avatar }
}
function seat(p: Profile, bot = false): Seat {
  return {
    ...profile(p), bot, online: true, disconnectedAt: null, left: false, alive: true, role: 'citizen',
    choice: null, lastTarget: null, selfHealed: false, checked: {}, due: null, lastChat: null,
  }
}
function profileError(p: Profile, seats: Seat[]): string | null {
  if (!p || typeof p.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(p.id) ||
    p.id === PASS || p.id.startsWith('bot-') || p.id in Object.prototype) return 'Некорректный ID игрока'
  if (typeof p.name !== 'string' || controls.test(p.name) || !p.name.trim() || p.name.trim().length > 20)
    return 'Укажите имя длиной от 1 до 20 символов'
  if (!AVATAR_IDS.includes(p.avatar)) return 'Выберите аватар'
  const name = p.name.trim().normalize().toLowerCase()
  if (seats.some(s => s.id !== p.id && s.name.toLowerCase() === name)) return 'Это имя уже занято'
  return null
}
function team(s: Seat): Team { return ROLE_INFO[s.role].team }
function isVote(phase: Phase): boolean { return phase === 'voting' || phase === 'runoff' }
function isPlaying(phase: Phase): phase is TimedPhase { return phase !== 'lobby' && phase !== 'finished' }
function tally(votes: string[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const v of votes) totals.set(v, (totals.get(v) ?? 0) + 1)
  return totals
}
function leaders(totals: Map<string, number>): string[] {
  const max = Math.max(...totals.values())
  return [...totals.keys()].filter(k => totals.get(k) === max)
}

export class GameEngine {
  readonly code: string
  readonly hostId: string
  private state: State

  constructor(code: string, host: Profile, now: number = Date.now()) {
    const error = profileError(host, [])
    if (error) throw new Error(error)
    this.code = code
    this.hostId = host.id
    this.state = {
      seats: [seat(host)], settings: defaultSettings(), phase: 'lobby', round: 0, deadline: null,
      pausedAt: null, messages: [], messageId: 0, botId: 0, lastWordsId: null, runoffIds: [],
      summary: '', winner: null, quietRounds: 0, aliveAtStart: 0,
    }
    this.log('Комната создана. Пригласите друзей по коду или ссылке.', now)
  }

  /** Host persistence only. This contains unrevealed cards and must never be sent to players. */
  serialize(): string {
    return JSON.stringify({ version: 1, code: this.code, state: this.state })
  }

  static restore(json: string): GameEngine {
    const { version, code, state } = JSON.parse(json)
    if (version !== 1 || !state?.seats?.[0] || !Array.isArray(state.messages) ||
        !Object.hasOwn(PHASE_NAMES, state.phase)) throw new Error('Сохранение недоступно')
    const game = new GameEngine(code, state.seats[0])
    game.state = state
    return game
  }

  private find(id: string) { return this.state.seats.find(s => s.id === id) }
  private living() { return this.state.seats.filter(s => s.alive) }
  private deck() { return this.state.settings.deck ?? autoDeck(this.state.seats.length) }

  join(p: Profile, now = Date.now()): string | null {
    const existing = this.find(p?.id)
    if (existing) {
      if (existing.bot || existing.left || existing.id === this.hostId) return 'Возврат в комнату недоступен'
      existing.online = true
      existing.disconnectedAt = null
      return null
    }
    const s = this.state
    if (s.phase !== 'lobby') return 'Игра уже началась. Дождитесь новой партии'
    if (s.seats.length >= s.settings.maxPlayers) return 'В комнате нет свободных мест'
    const error = profileError(p, s.seats)
    if (error) return error
    const player = seat(p)
    s.seats.push(player)
    this.log('В комнате новый игрок — ' + player.name, now)
    return null
  }

  disconnect(id: string, now = Date.now()): string | null {
    const p = this.find(id)
    if (!p || p.bot || id === this.hostId) return 'Участник не найден'
    if (p.online) {
      p.online = false
      p.disconnectedAt = now
    }
    return null
  }

  disconnectAll(now = Date.now()): void {
    for (const p of this.state.seats) if (!p.bot && p.id !== this.hostId) this.disconnect(p.id, now)
  }

  leave(id: string, now = Date.now()): string | null {
    const s = this.state
    const p = this.find(id)
    if (!p || p.left || id === this.hostId) return 'Участник не найден'
    this.log(p.name + ' покидает комнату.', now)
    if (s.phase === 'lobby') {
      s.seats = s.seats.filter(q => q !== p)
      for (const m of s.messages) if (m.reactions) delete m.reactions[p.id]
    } else {
      p.left = true
      p.online = false
      p.due = null
      p.choice = null
      if (isPlaying(s.phase)) {
        p.alive = false
        for (const other of s.seats) if (other.choice === p.id) other.choice = null
        s.runoffIds = s.runoffIds.filter(q => q !== p.id)
        if (!this.finishIfWon(now) && s.lastWordsId === p.id) this.nextNight(now)
      }
    }
    return null
  }

  private startError(): string | null {
    const s = this.state
    return deckError(this.deck(), s.seats.length) ??
      (s.seats.some(p => !p.online) ? 'Дождитесь отключившихся игроков или удалите их' : null)
  }

  private settings(input: Settings): string | null {
    const s = this.state
    if (!input || !Number.isInteger(input.maxPlayers) || input.maxPlayers < Math.max(4, s.seats.length) ||
      input.maxPlayers > 16) return 'Проверьте число мест в комнате'
    const data = defaultSettings()
    data.maxPlayers = input.maxPlayers
    for (const phase of TIMED_PHASES) {
      const time = input.durations?.[phase]
      const [min, max] = DURATION_LIMITS[phase]
      if (!Number.isInteger(time) || time < min || time > max)
        return 'Недопустимое время этапа «' + PHASE_NAMES[phase] + '»'
      data.durations[phase] = time
    }
    for (const key of ['anonymousVotes', 'revealRoles', 'runoff', 'allowSkip', 'fastVote', 'deadChat'] as const) {
      if (typeof input[key] !== 'boolean') return 'Проверьте настройки'
      data[key] = input[key]
    }
    if (input.deck !== null) {
      const deck = input.deck
      if (!deck || !ROLES.every(r => Number.isInteger(deck[r]))) return 'Проверьте карты'
      const count = ROLES.reduce((sum, r) => sum + deck[r], 0)
      const error = deckError(deck, count)
      if (error) return error
      if (count > data.maxPlayers) return 'Карт больше, чем мест в комнате'
      data.deck = Object.fromEntries(ROLES.map(r => [r, deck[r]])) as Deck
    }
    s.settings = data
    return null
  }

  dispatch(id: string, action: Action, now = Date.now()): string | null {
    const s = this.state
    const p = this.find(id)
    if (!p || !p.online || p.bot || p.left) return 'Игрок не в комнате'
    if (!action || typeof action !== 'object' || typeof action.type !== 'string') return 'Неизвестное действие'
    const { type } = action
    if (id !== this.hostId && !['chat', 'react', 'profile', 'choose'].includes(type)) return 'Только для ведущего'
    if (s.deadline !== null && s.pausedAt === null && now >= s.deadline) {
      this.tick(now)
      if (type === 'choose' || type === 'skip' || type === 'chat' || type === 'react') return 'Время этапа истекло'
    }
    if (['profile', 'kick', 'addBot', 'start', 'settings'].includes(type) && s.phase !== 'lobby')
      return 'Доступно только в лобби'
    switch (type) {
      case 'settings': return this.settings(action.settings)
      case 'profile': {
        const updated = { id, name: action.name, avatar: action.avatar }
        const error = profileError(updated, s.seats)
        if (error) return error
        Object.assign(p, profile(updated))
        return null
      }
      case 'addBot': {
        const n = action.count === undefined ? 1 : action.count
        if (!Number.isInteger(n) || n < 1 || n > s.settings.maxPlayers - s.seats.length)
          return 'Недостаточно свободных мест'
        for (let i = 0; i < n; i++) {
          const name = BOT_NAMES.find(k => !s.seats.some(q => q.name.toLowerCase() === k.toLowerCase()))!
          const avatar = AVATAR_IDS.find(a => !s.seats.some(q => q.avatar === a))!
          s.seats.push(seat({ id: 'bot-' + ++s.botId, name, avatar }, true))
        }
        return null
      }
      case 'kick': return this.leave(action.id, now)
      case 'start': {
        const error = this.startError()
        if (error) return error
        const deck = this.deck()
        const cards = shuffle(ROLES.flatMap(r => Array<Role>(deck[r]).fill(r)))
        s.seats.forEach((q, i) => { q.role = cards[i] })
        s.round = 1
        s.aliveAtStart = s.seats.length
        this.enter('reveal', now)
        return null
      }
      case 'pause':
        if (!isPlaying(s.phase) || s.pausedAt !== null) return 'Пауза недоступна'
        s.pausedAt = now
        return null
      case 'resume': {
        if (s.pausedAt === null || s.deadline === null) return 'Игра не на паузе'
        const diff = now - s.pausedAt
        s.deadline += diff
        for (const q of s.seats) if (q.due !== null) q.due += diff
        s.pausedAt = null
        return null
      }
      case 'skip':
        if (!isPlaying(s.phase) || s.pausedAt !== null) return 'Этап нельзя пропустить'
        this.runBots(now, true)
        this.advance(now)
        return null
      case 'rematch':
        if (s.phase !== 'finished') return 'Партия ещё идёт'
        s.seats = s.seats.filter(q => !q.left && q.online).map(q => seat(q, q.bot))
        s.round = 0
        s.phase = 'lobby'
        s.winner = null
        s.messages = []
        s.summary = ''
        s.quietRounds = 0
        this.log('Лобби открыто. Можно менять настройки и приглашать друзей.', now)
        return null
      case 'choose':
        if (s.pausedAt !== null) return 'Игра на паузе'
        if (action.target === PASS ? !this.canPass(p) : !this.targets(p).includes(action.target))
          return 'Этот выбор недоступен'
        p.choice = action.target
        if (this.allVoted()) this.advance(now)
        return null
      case 'react': {
        const m = s.messages.find(m => m.id === action.messageId)
        if (!m?.sender || m.to || m.private || !this.canSend(p).includes(m.channel) ||
            !REACTIONS.includes(action.reaction)) return 'Реакция недоступна'
        const reactions = m.reactions ??= {}
        if (reactions[id] === action.reaction) delete reactions[id]
        else reactions[id] = action.reaction
        return null
      }
      case 'chat': {
        if (!this.canSend(p).includes(action.channel)) return 'Сейчас нельзя писать в этот чат'
        const text = typeof action.text === 'string' ? action.text.trim().normalize() : ''
        if (!text || text.length > 300 || /[\p{Cs}\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text))
          return 'Сообщение должно содержать от 1 до 300 символов'
        if (p.lastChat !== null && now - p.lastChat < 400) return 'Пишите чуть медленнее'
        p.lastChat = now
        const mentions = this.log(text, now, action.channel, p)
        if (s.phase === 'discussion' && action.channel === 'town' && mentions.length)
          this.noteMentions(p, mentions.map(m => m.id), now)
        return null
      }
      default: return 'Неизвестное действие'
    }
  }

  /** Deadlines are absolute. Background tabs catch up even if their intervals have been throttled. */
  tick(now = Date.now()): boolean {
    const s = this.state
    let changed = false
    if (s.phase === 'lobby') {
      for (const p of s.seats) {
        if (!p.online && p.disconnectedAt !== null && now - p.disconnectedAt >= 90_000) {
          this.leave(p.id, now)
          changed = true
        }
      }
    }
    if (s.pausedAt !== null) return changed
    while (s.deadline !== null) {
      const deadline = s.deadline
      changed = this.runBots(Math.min(now, deadline)) || changed
      if (now < deadline && !this.allVoted()) break
      this.advance(Math.min(now, deadline))
      changed = true
    }
    return changed
  }

  private log(text: string, at: number, channel: Channel = 'town', sender?: Seat, to?: string) {
    const s = this.state
    const mentions = sender ? findMentions(text, s.seats) : []
    s.messages.push({
      id: ++s.messageId, round: s.round, at, channel, sender: sender ? profile(sender) : null, text,
      ...(mentions.length ? { mentions } : {}),
      ...(to ? { private: true, to } : {}),
    })
    // Bound each channel separately, so the town cannot push a private investigation off the log.
    const messages = s.messages.filter(m => m.channel === channel && m.to === to)
    if (messages.length > (to ? 24 : 80)) s.messages.splice(s.messages.indexOf(messages[0]), 1)
    return mentions
  }

  private channels(p: Seat): Channel[] {
    if (!isPlaying(this.state.phase)) return ['town']
    const channels: Channel[] = ['town']
    if (team(p) === 'mafia' && p.alive) channels.push('mafia')
    // The speaker can still address the town. Do not expose the dead chat to them yet.
    if (!p.alive && this.state.settings.deadChat && this.state.lastWordsId !== p.id) channels.push('dead')
    return channels
  }

  private canSend(p: Seat): Channel[] {
    const s = this.state
    if (!isPlaying(s.phase) || s.lastWordsId === p.id) return ['town']
    if (!p.alive) return s.settings.deadChat ? ['dead'] : []
    if (s.phase === 'night' && team(p) === 'mafia') return ['mafia']
    if (s.phase === 'discussion' || s.phase === 'morning' || isVote(s.phase)) return ['town']
    return []
  }

  private targets(p: Seat): string[] {
    const s = this.state
    if (!p.alive || s.pausedAt !== null) return []
    const alive = this.living()
    if (isVote(s.phase)) return alive.filter(q => p !== q &&
      (s.phase !== 'runoff' || s.runoffIds.includes(q.id))).map(q => q.id)
    if (s.phase !== 'night' || p.role === 'citizen') return []
    return alive.filter(q => {
      if (team(p) === 'mafia') return team(q) !== 'mafia'
      if (q === p && (p.role !== 'doctor' || p.selfHealed)) return false
      if (['doctor', 'beauty', 'bodyguard'].includes(p.role) && p.lastTarget === q.id) return false
      return true
    }).map(q => q.id)
  }

  private canPass(p: Seat): boolean {
    const s = this.state
    return p.alive && s.pausedAt === null && ((s.phase === 'night' && p.role !== 'citizen') ||
      (isVote(s.phase) && s.settings.allowSkip))
  }

  private allVoted(): boolean {
    const s = this.state
    return isVote(s.phase) && s.settings.fastVote && this.living().every(p => p.choice !== null)
  }

  view(id: string, now = Date.now()): View | null {
    const s = this.state
    const me = this.find(id)
    if (!me || me.left) return null
    const mine = team(me) === 'mafia'
    const publicVote = isVote(s.phase) && !s.settings.anonymousVotes
    const votes: Record<string, string> = {}
    for (const p of s.seats) {
      if (p.choice && (publicVote || (s.phase === 'night' && mine && me.alive && team(p) === 'mafia')))
        votes[p.id] = p.choice
    }
    const counts = tally(Object.values(votes))
    const channels = this.channels(me)
    const messages = s.messages.filter(m => channels.includes(m.channel) && (!m.to || m.to === me.id))
      .map(({ to: _, ...message }) => message)
    return structuredClone({
      code: this.code, hostId: this.hostId, myId: id,
      players: s.seats.map(p => ({
        ...profile(p), online: p.online, bot: p.bot, alive: p.alive,
        role: s.phase !== 'lobby' && (me === p || s.phase === 'finished' ||
          (!p.alive && s.settings.revealRoles) || (mine && team(p) === 'mafia')) ? p.role : null,
        voted: isVote(s.phase) && p.choice !== null,
        votes: counts.get(p.id) ?? 0,
      })),
      settings: s.settings, deck: this.deck(), startError: s.phase === 'lobby' ? this.startError() : null,
      phase: s.phase, round: s.round, deadline: s.pausedAt === null ? s.deadline : null,
      paused: s.pausedAt !== null, remainingMs: Math.max(0, (s.deadline ?? 0) - (s.pausedAt ?? now)),
      durationMs: isPlaying(s.phase) ? s.settings.durations[s.phase] * 1000 : 0,
      choices: this.targets(me), canPass: this.canPass(me), selection: me.choice, votes,
      runoffIds: s.runoffIds, lastWordsId: s.lastWordsId, summary: s.summary,
      channels, canSend: this.canSend(me), messages, winner: s.winner,
    })
  }

  private enter(phase: TimedPhase, now: number) {
    const s = this.state
    if (phase === 'night' || phase === 'reveal') s.botDiscussion = undefined
    s.phase = phase
    s.pausedAt = null
    const duration = s.settings.durations[phase] * 1000
    s.deadline = now + duration
    if (phase !== 'runoff') s.runoffIds = []
    if (phase !== 'lastWords') s.lastWordsId = null
    if (phase === 'night' || phase === 'reveal' || phase === 'voting') s.summary = ''
    const speakers = phase === 'discussion'
      ? shuffle(this.living().filter(p => p.bot)).slice(0, 2) : []
    for (const p of s.seats) {
      p.choice = null
      p.due = p.bot && (
        (p.alive && (isVote(phase) || (phase === 'night' && p.role !== 'citizen') || speakers.includes(p))) ||
        s.lastWordsId === p.id
      ) ? now + Math.floor(duration * (0.16 + randomInt(62) / 100)) : null
    }
    this.log(PHASE_NAMES[phase] + ' · Раунд ' + s.round, now)
  }

  private advance(now: number) {
    switch (this.state.phase) {
      case 'reveal': this.enter('night', now); break
      case 'night': this.resolveNight(now); break
      case 'morning': if (!this.finishIfWon(now)) this.enter('discussion', now); break
      case 'discussion': this.enter('voting', now); break
      case 'voting':
      case 'runoff': this.resolveVote(now); break
      case 'lastWords': this.nextNight(now); break
    }
  }

  private label(p: Seat) {
    return p.name + (this.state.settings.revealRoles ? ' (' + ROLE_INFO[p.role].name + ')' : '')
  }

  private resolveNight(now: number) {
    const s = this.state
    const alive = this.living()
    const target = (p: Seat | undefined) => alive.find(q => q.id === p?.choice)
    const distracted = target(alive.find(p => p.role === 'beauty'))
    const active = alive.filter(p => p !== distracted)
    const doctor = active.find(p => p.role === 'doctor')
    const healed = target(doctor)
    if (doctor && healed === doctor) doctor.selfHealed = true
    const guard = active.find(p => p.role === 'bodyguard')
    const protectedPlayer = target(guard)
    const detective = active.find(p => p.role === 'detective')
    const suspect = target(detective)
    if (detective && suspect) {
      detective.checked[suspect.id] = team(suspect)
      this.log('Проверка — ' + suspect.name + ': ' + TEAM_NAMES[team(suspect)] + '.', now, 'town', undefined, detective.id)
    }
    if (distracted) this.log('Ночью вас отвлекла Красотка. Действие отменено.', now, 'town', undefined, distracted.id)
    for (const p of alive) p.lastTarget = p.choice

    const gang = active.filter(p => team(p) === 'mafia')
    const top = leaders(tally(gang.flatMap(p => target(p)?.id ?? [])))
    const donChoice = gang.find(p => p.role === 'don')?.choice
    const picked = top.length === 1 ? top[0] : (donChoice && top.includes(donChoice) ? donChoice : undefined)
    const attacks = [alive.find(p => p.id === picked), target(active.find(p => p.role === 'maniac'))]
    const fallen = new Set<Seat>()
    for (const victim of attacks) {
      if (!victim || victim === healed) continue
      const hit = victim === protectedPlayer && guard ? guard : victim
      if (hit !== healed) fallen.add(hit)
    }
    for (const p of fallen) p.alive = false
    this.enter('morning', now)
    s.summary = fallen.size > 0
      ? 'Потери города за ночь — ' + [...fallen].map(p => this.label(p)).join(', ') + '.'
      : 'Ночь прошла без потерь.'
    this.log(s.summary, now)
  }

  private resolveVote(now: number) {
    const s = this.state
    const voters = this.living().filter(p => p.choice && p.choice !== PASS)
    const totals = tally(voters.map(p => p.choice!))
    const top = leaders(totals)
    const results = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([id, count]) => {
      const names = s.settings.anonymousVotes ? '' : ' (' + voters.filter(p => p.choice === id).map(p => p.name).join(', ') + ')'
      return this.find(id)!.name + ' — ' + count + names
    })
    if (results.length) this.log('Голоса против игроков: ' + results.join(' · '), now)
    if (s.phase === 'voting' && s.settings.runoff && top.length > 1) {
      s.runoffIds = top
      s.summary = 'Равенство голосов. Выберите одного из лидеров.'
      this.log(s.summary, now)
      this.enter('runoff', now)
      return
    }
    const out = top.length === 1 ? this.find(top[0]) : undefined
    if (out) {
      out.alive = false
      s.summary = 'По итогам голосования выбывает ' + this.label(out) + '.'
    } else s.summary = top.length ? 'Голоса разделились. Никто не выбывает.' : 'Нет голосов. Никто не выбывает.'
    this.log(s.summary, now)
    if (out && s.settings.durations.lastWords > 0) {
      s.lastWordsId = out.id
      this.enter('lastWords', now)
    } else this.nextNight(now)
  }

  private nextNight(now: number) {
    const s = this.state
    const count = this.living().length
    s.quietRounds = count === s.aliveAtStart ? s.quietRounds + 1 : 0
    if (this.finishIfWon(now)) return
    s.round++
    s.aliveAtStart = count
    this.enter('night', now)
  }

  private finishIfWon(now: number): boolean {
    const s = this.state
    const alive = this.living()
    const mafia = alive.filter(p => team(p) === 'mafia').length
    const maniac = alive.some(p => p.role === 'maniac')
    let winner: Winner | null = null
    if (!alive.length) winner = 'draw'
    else if (maniac && alive.length <= 2) winner = 'maniac'
    else if (!maniac && !mafia) winner = 'town'
    else if (!maniac && 2 * mafia >= alive.length) winner = 'mafia'
    else if (s.quietRounds >= 3) winner = 'draw'
    if (!winner) return false
    s.winner = winner
    s.phase = 'finished'
    s.botDiscussion = undefined
    s.deadline = null
    s.pausedAt = null
    s.lastWordsId = null
    s.runoffIds = []
    for (const p of s.seats) { p.due = null; p.choice = null }
    const reason = {
      town: 'За столом остались только мирные жители.',
      mafia: 2 * mafia === alive.length ? 'Мафия заняла половину мест за столом.' : 'У мафии большинство голосов.',
      maniac: alive.length === 1 ? 'Маньяк остался один.' : 'У маньяка остался только один соперник.',
      draw: s.quietRounds >= 3 ? 'Три круга подряд никто не выбывал.' : 'В городе никого не осталось.',
    }
    s.summary = 'Круг ' + s.round + ' · ' + reason[winner]
    this.log(ENDING[winner], now)
    return true
  }

  private noteMentions(p: Seat, ids: string[], now: number) {
    const s = this.state
    if (!p.alive || p.bot || s.phase !== 'discussion' || !ids.length || s.deadline === null) return
    const { speakers, replies } = s.botDiscussion ??= { speakers: {}, replies: [] }
    const fresh: Seat[] = []
    for (const q of this.living()) {
      if (p === q || !ids.includes(q.id)) continue
      const active = (speakers[q.id] ?? []).filter(id => this.find(id)?.alive)
      if (active.length >= 3 || active.includes(p.id)) continue
      speakers[q.id] = [...active, p.id]
      fresh.push(q)
    }

    // Use the normal bot clock, including pause/resume. A reply replaces a generic remark.
    if (!fresh.length || replies.length >= 2) return
    const options = fresh.filter(q => !replies.some(r => r.target === q.id || r.bot === q.id))
    const target = options.find(q => q.bot) ?? options[0]
    if (!target) return
    const free = this.living().filter(q => q.bot && !replies.some(r => r.bot === q.id))
    const scheduled = free.find(q => q.due !== null)
    const bot = target.bot ? target : scheduled ?? free[0]
    if (!bot) return
    const start = s.pausedAt ?? now
    const prior = replies.length ? this.find(replies[0].bot)?.due : null
    const due = Math.max(start + 1100 + randomInt(1000), prior ? prior + 800 : 0)
    if (due >= s.deadline) return
    if (bot.due === null && scheduled) scheduled.due = null
    bot.due = due
    replies.push({ bot: bot.id, speaker: p.id, target: target.id })
  }

  private botVote(p: Seat): string | null {
    const legal = this.targets(p).filter(id => team(p) !== 'mafia' || team(this.find(id)!) !== 'mafia')
    const verified = legal.filter(id => p.checked[id] && p.checked[id] !== 'town')
    if (verified.length) return verified[randomInt(verified.length)]
    const pool = legal.filter(id => !p.checked[id]).flatMap(id => {
      const speakers = this.state.botDiscussion?.speakers[id] ?? []
      const weight = 1 + 3 * speakers.filter(who => this.find(who)?.alive).length
      return Array<string>(weight).fill(id)
    })
    return pool.length ? pool[randomInt(pool.length)] : this.canPass(p) ? PASS : null
  }

  private runBots(now: number, force = false): boolean {
    const s = this.state
    if (s.phase === 'discussion' && (force || now >= s.deadline!)) return false
    const ready = s.seats.filter(p => p.bot && p.due !== null && (force || p.due <= now))
      .sort((a, b) => a.due! - b.due!)
    for (const p of ready) {
      const at = Math.min(now, p.due!)
      p.due = null
      if (s.phase === 'night') {
        const targets = shuffle(this.targets(p))
        if (team(p) === 'mafia') {
          const ally = this.living().find(q => team(q) === 'mafia' && q.choice && targets.includes(q.choice))
          p.choice = ally?.choice ?? targets[0] ?? PASS
        } else if (p.role === 'detective') p.choice = targets.find(id => !p.checked[id]) ?? targets[0] ?? PASS
        else p.choice = targets[0] ?? PASS
      } else if (s.phase === 'discussion' && p.alive) {
        const replies = s.botDiscussion?.replies ?? []
        const reply = replies.find(r => r.bot === p.id)
        if (reply) {
          const speaker = this.find(reply.speaker)
          const target = this.find(reply.target)
          if (!speaker?.alive || !target?.alive) continue
          const direct = target === p
          const questions = direct
            ? ['почему именно я?', 'чем я вызываю подозрения?']
            : ['что скажешь? Хочу услышать твою версию.', 'как думаешь, почему подозревают тебя?']
          const question = questions[replies.indexOf(reply)]
          this.log('@' + (direct ? speaker : target).name + ', ' + question, at, 'town', p)
        } else {
          const suspects = shuffle(this.living().filter(q => q !== p && (team(p) !== 'mafia' || team(q) !== 'mafia')))
          if (!suspects.length) continue
          const known = suspects.find(q => p.checked[q.id] && p.checked[q.id] !== 'town')
          if (known) {
            this.log('Моя проверка показала, что ' + known.name + ' — ' + TEAM_NAMES[p.checked[known.id]] + '.', at, 'town', p)
            continue
          }
          const name = suspects[0].name
          const phrases = [
            name + ', кого подозреваешь?', 'Не даёт покоя одна кандидатура — ' + name + '.',
            'Хочу услышать, что скажет ' + name + '.', name + ', есть версия насчёт этой ночи?',
            'Кто готов поделиться проверкой?', 'Пока присматриваюсь. У кого есть зацепки?',
          ]
          this.log(phrases[randomInt(phrases.length)], at, 'town', p)
        }
      } else if (isVote(s.phase)) {
        p.choice = this.botVote(p)
      } else if (s.phase === 'lastWords') {
        this.log(team(p) === 'town' ? 'Вы ошиблись. Присмотритесь к тем, кто голосовал против меня.' :
          'Удачи тем, кто остался за столом.', at, 'town', p)
      }
    }
    return ready.length > 0
  }
}
