export const ROLES = ['citizen', 'mafia', 'don', 'detective', 'doctor', 'beauty', 'maniac', 'bodyguard'] as const
export type Role = typeof ROLES[number]
export type Team = 'town' | 'mafia' | 'maniac'
export type Deck = Record<Role, number>
export type RoleInfo = { name: string; team: Team; description: string; action: string }

export const ROLE_INFO: Record<Role, RoleInfo> = {
  citizen: {
    name: 'Мирный житель', team: 'town',
    description: 'Днём ищите противоречия в словах игроков и голосуйте против преступников. Ночью вы спите.',
    action: 'Дождитесь утра',
  },
  mafia: {
    name: 'Мафия', team: 'mafia',
    description: 'Ночью обсудите цель с сообщниками. Мафия атакует того, кто набрал больше всего её голосов. Днём скрывайте свою роль.',
    action: 'Выберите цель мафии',
  },
  don: {
    name: 'Дон', team: 'mafia',
    description: 'Вы глава мафии. Если ночные голоса разделились поровну, ваша цель среди лидеров решает исход.',
    action: 'Выберите цель мафии',
  },
  detective: {
    name: 'Комиссар', team: 'town',
    description: 'Проверяйте по одному игроку за ночь. На рассвете только вы узнаете, связан ли он с мафией или играет за маньяка.',
    action: 'Кого проверить?',
  },
  doctor: {
    name: 'Доктор', team: 'town',
    description: 'Спасите игрока от всех атак этой ночью. Себя можно лечить один раз за игру. Нельзя лечить одного игрока две ночи подряд.',
    action: 'Кого вылечить?',
  },
  beauty: {
    name: 'Красотка', team: 'town',
    description: 'Отмените ночное действие одного игрока, включая его голос в мафии. Нельзя выбирать одного игрока две ночи подряд.',
    action: 'Кого отвлечь?',
  },
  maniac: {
    name: 'Маньяк', team: 'maniac',
    description: 'Каждую ночь выбирайте жертву. Вы играете в одиночку и победите, если в городе останется не больше одного соперника.',
    action: 'Выберите жертву',
  },
  bodyguard: {
    name: 'Телохранитель', team: 'town',
    description: 'Примите на себя все атаки на выбранного игрока, если его не вылечил доктор. Нельзя защищать одного игрока две ночи подряд.',
    action: 'Кого защитить?',
  },
}

export const TIMED_PHASES = ['reveal', 'night', 'morning', 'discussion', 'voting', 'runoff', 'lastWords'] as const
export type TimedPhase = typeof TIMED_PHASES[number]
export type Phase = 'lobby' | TimedPhase | 'finished'
export const PHASE_NAMES: Record<Phase, string> = {
  lobby: 'Лобби', reveal: 'Раздача ролей', night: 'Ночь', morning: 'Утро', discussion: 'Обсуждение',
  voting: 'Голосование', runoff: 'Переголосование', lastWords: 'Последнее слово', finished: 'Итоги игры',
}

export const DURATION_LIMITS: Record<TimedPhase, [number, number]> = {
  reveal: [5, 120], night: [10, 300], morning: [5, 120], discussion: [10, 600],
  voting: [5, 180], runoff: [5, 180], lastWords: [0, 180],
}
export type Durations = Record<TimedPhase, number>
export const PRESETS: Record<'quick' | 'classic' | 'long', Durations> = {
  quick: { reveal: 7, night: 15, morning: 5, discussion: 30, voting: 15, runoff: 10, lastWords: 10 },
  classic: { reveal: 15, night: 35, morning: 10, discussion: 90, voting: 30, runoff: 20, lastWords: 20 },
  long: { reveal: 30, night: 60, morning: 20, discussion: 180, voting: 60, runoff: 40, lastWords: 45 },
}
export interface Settings {
  maxPlayers: number
  durations: Durations
  /** null means automatic composition. Manual deck must sum to current player count. */
  deck: Deck | null
  anonymousVotes: boolean
  revealRoles: boolean
  runoff: boolean
  allowSkip: boolean
  fastVote: boolean
  deadChat: boolean
}

export function defaultSettings(): Settings {
  return {
    maxPlayers: 16, durations: { ...PRESETS.classic }, deck: null, anonymousVotes: false,
    revealRoles: true, runoff: true, allowSkip: true, fastVote: true, deadChat: true,
  }
}

export function autoDeck(count: number): Deck {
  const n = Math.min(16, Math.max(4, Math.floor(count)))
  const gang = Math.floor(n / 3)
  const don = Number(gang >= 2)
  const deck: Deck = {
    citizen: 0, mafia: gang - don, don, detective: 1, doctor: Number(n >= 5),
    beauty: Number(n >= 8), maniac: Number(n >= 10), bodyguard: Number(n >= 12),
  }
  deck.citizen = n - Object.values(deck).reduce((a, b) => a + b, 0)
  return deck
}

export function deckError(deck: Deck, count: number): string | null {
  if (count < 4) return 'Для старта нужно минимум 4 игрока'
  if (!deck || ROLES.some(r => !Number.isInteger(deck[r]) || deck[r] < 0 || deck[r] > 16)) return 'Проверьте число карт'
  if (ROLES.some(r => r !== 'citizen' && r !== 'mafia' && deck[r] > 1)) return 'Особые роли нельзя повторять'
  if (ROLES.reduce((sum, role) => sum + deck[role], 0) !== count) return 'Число карт должно совпадать с числом игроков'
  const gang = deck.mafia + deck.don
  if (gang === 0) return 'В игре нужна хотя бы одна карта мафии или дона'
  if (gang * 2 >= count) return 'Мафия должна быть в меньшинстве'
  return null
}

export const AVATAR_IDS = Array.from({ length: 16 }, (_, i) => i)
export type Profile = { id: string; name: string; avatar: number }
export type Player = Profile & {
  online: boolean
  bot: boolean
  alive: boolean
  /** Own role, mafia allies, revealed dead and all roles after game over. */
  role: Role | null
  voted: boolean
  votes: number
}
export type Channel = 'town' | 'mafia' | 'dead'
export const REACTIONS = ['👍', '👎', '😂', '❤️', '😮', '🤔', '🔥'] as const
export type Reaction = typeof REACTIONS[number]
export type Mention = { id: string; start: number; end: number }
export type Message = {
  id: number
  round: number
  at: number
  channel: Channel
  /** System messages have no sender. */
  sender: Profile | null
  text: string
  mentions?: Mention[]
  /** One reaction per player, indexed by their public seat ID. */
  reactions?: Record<string, Reaction>
  private?: boolean
}
export type Action =
  | { type: 'profile'; name: string; avatar: number }
  | { type: 'settings'; settings: Settings }
  | { type: 'addBot'; count?: number }
  | { type: 'kick'; id: string }
  | { type: 'start' | 'pause' | 'resume' | 'skip' | 'rematch' }
  | { type: 'choose'; target: string }
  | { type: 'chat'; channel: Channel; text: string }
  | { type: 'react'; messageId: number; reaction: Reaction }

/** A vote/action target ID reserved for abstaining. */
export const PASS = '__pass__'
export type Winner = Team | 'draw'
export interface View {
  code: string
  hostId: string
  myId: string
  players: Player[]
  settings: Settings
  deck: Deck
  /** In lobby, a human-readable reason the game cannot start yet. */
  startError: string | null
  phase: Phase
  round: number
  /** Milliseconds since epoch in the host's clock. Null for lobby/paused/finished. */
  deadline: number | null
  paused: boolean
  /** Milliseconds remaining as of the snapshot. */
  remainingMs: number
  /** Current phase's total duration in milliseconds. */
  durationMs: number
  /** IDs only. PASS is handled separately. */
  choices: string[]
  canPass: boolean
  /** null means no action yet. */
  selection: string | null
  /** Public votes (unless anonymous) or live allied choices at night. */
  votes: Record<string, string>
  runoffIds: string[]
  lastWordsId: string | null
  /** Most recent dawn or voting result. */
  summary: string
  channels: Channel[]
  canSend: Channel[]
  messages: Message[]
  winner: Winner | null
}
