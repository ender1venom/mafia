import { dial, listen, randomId, type Link, type DialFailure } from './connections'
import type { RelayIdentity } from './relay'
import { GameEngine } from './engine'
import type { Action, Profile, View } from './types'

export type Status = 'connecting' | 'online' | 'local' | 'reconnecting' | 'relay'
export interface Callbacks {
  onView(view: View): void
  onStatus(status: Status): void
  onError(message: string, fatal: boolean): void
}
export interface Session {
  code: string
  isHost: boolean
  send(action: Action): void
  leave(): void
}
type Identity = Omit<Profile, 'id'>
type Saved = {
  code: string
  profile: Identity
  token: string
  isHost: boolean
  engine?: string
  members?: [string, string][]
  relay?: RelayIdentity
}
type ClientMessage =
  | { type: 'join'; token: string; profile: Identity }
  | { type: 'action'; action: Action; phase: View['phase']; round: number }
  | { type: 'leave' }
type HostMessage =
  | { type: 'view'; view: View; history: number[]; relayHost?: string }
  | { type: 'error'; message: string; fatal: boolean }

const storageKey = 'mafia.session.v1'
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
// Common look-alikes typed on Russian or Kazakh mobile keyboards.
const equivalents:Record<string,string> = {
  А:'A',В:'B',Е:'E',К:'K',М:'M',Н:'H',Р:'P',С:'C',Т:'T',У:'Y',Х:'X',З:'3',І:'I',
}
export function normalizeCode(value: string) {
  const code = value.match(/[?&]room=([^&#]*)/i)?.[1] ?? value
  return code.normalize('NFKC').toUpperCase().replace(/[А-ЯІ]/g,c=>equivalents[c]??'')
    .replace(/[^A-Z0-9]/g, '').slice(0, 6)
}
export function validCode(code:string) {
  return code.length===6 && [...code].every(c=>alphabet.includes(c))
}

export function roomLink(code: string) {
  const url = new URL(location.pathname, location.origin)
  url.searchParams.set('room', normalizeCode(code))
  return url.href
}

export function createRoom(profile: Identity, callbacks: Callbacks): Session {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => alphabet[b % alphabet.length]).join('')
  return openSession({ code, profile, isHost: true, token: randomId() }, callbacks)
}

export function joinRoom(code: string, profile: Identity, callbacks: Callbacks): Session {
  return openSession({ code: normalizeCode(code), profile, isHost: false, token: randomId() }, callbacks)
}

export function resumeRoom(callbacks: Callbacks, code?: string): Session | null {
  try {
    const saved: Saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
    if (!saved?.token || (code && normalizeCode(code) !== saved.code)) return null
    return openSession(saved, callbacks, true)
  } catch { return null }
}

// Session data lives only in this tab. A refresh preserves the host's engine
// or a guest's private credential. Neither is part of an invitation link.
function openSession(saved: Saved, callbacks: Callbacks, restoring = false): Session {
  const { code, isHost } = saved
  let stopped = false
  let release: (() => void) | undefined
  let room: ReturnType<typeof hostRoom> | ReturnType<typeof guestRoom> | undefined
  function stop(leaving: boolean) {
    if (stopped) return
    stopped = true
    window.removeEventListener('pagehide', hide)
    room?.stop(leaving)
    release?.()
    if (leaving) {
      try {
        const old = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
        if (old?.token === saved.token) sessionStorage.removeItem(storageKey)
      } catch { /* Storage can be disabled. */ }
    }
  }
  function hide(event: PageTransitionEvent) {
    stop(false)
    if (event.persisted) window.addEventListener('pageshow', () => location.reload(), { once: true })
  }
  function fail(message: string) {
    if (stopped) return
    stop(true)
    callbacks.onError(message, true)
  }
  function start() {
    if (stopped) return
    if (code.length !== 6) return fail('Код комнаты должен состоять из шести символов')
    if (!validCode(code)) return fail('В коде не бывает 0, 1, I и O. Скопируйте код или ссылку из комнаты.')
    callbacks.onStatus(restoring && !isHost ? 'reconnecting' : 'connecting')
    try {
      room = isHost ? hostRoom(saved, callbacks) : guestRoom(saved, callbacks, fail, restoring)
    } catch { fail('Не удалось открыть комнату. Попробуйте создать новую.') }
  }
  window.addEventListener('pagehide', hide)
  queueMicrotask(() => {
    if (stopped) return
    if (!navigator.locks) return start()
    // Browsers may copy sessionStorage on "Duplicate tab". Only one tab may
    // host a code or use a given guest credential.
    const lockName = 'mafia-' + code + '-' + (isHost ? 'host' : saved.token)
    void navigator.locks.request(lockName, { ifAvailable: true }, lock => {
      if (stopped) return
      if (!lock) return fail('Эта партия уже открыта в другой вкладке')
      return new Promise<void>(resolve => {
        release = resolve
        start()
      })
    }).catch(start)
  })
  return { code, isHost, send: action => room?.send(action), leave: () => stop(true) }
}

function persist(saved: Saved) {
  try { sessionStorage.setItem(storageKey, JSON.stringify(saved)) } catch { /* Play without persistence. */ }
}

// Only reactions can change on an existing message. Compare each visible
// message with the last snapshot actually sent, including after relay batching.
const sent = new WeakMap<Link, { signature: string; reactions: Map<number, string> }>()
function sendView(link: Link, view: View, relayHost?: string) {
  const previous = sent.get(link)
  const reactions = new Map<number, string>()
  const updates = view.messages.filter(message => {
    const state = JSON.stringify(message.reactions ?? {})
    reactions.set(message.id, state)
    return previous?.reactions.get(message.id) !== state
  })
  const history = Array.from(reactions.keys())
  const signature = JSON.stringify({ ...view, remainingMs: 0, messages: history })
  if (!updates.length && signature === previous?.signature) return
  view.messages = updates
  link.send({ type: 'view', view, history, relayHost } satisfies HostMessage)
  sent.set(link, { signature, reactions })
}

function hostRoom(saved: Saved, callbacks: Callbacks) {
  const identity = saved.relay ??= {}
  const game = saved.engine ? GameEngine.restore(saved.engine)
    : new GameEngine(saved.code, { ...saved.profile, id: randomId() })
  if (saved.engine) game.disconnectAll()
  const members = new Map(saved.members) // private credential → public seat ID
  const clients = new Map<string, Link>()
  const pending = new Set<Link>()
  let stopped = false
  let relayBatch: ReturnType<typeof setTimeout> | undefined
  const waiting = new Map<Link, View>()
  function flush() {
    relayBatch = undefined
    for (const [link, view] of waiting) {
      if (view.deadline !== null) view.remainingMs = Math.max(0, view.deadline - Date.now())
      sendView(link, view, identity.hostKey)
    }
    waiting.clear()
  }

  function publish() {
    if (stopped) return
    const now = Date.now()
    const host = game.view(game.hostId, now)!
    for (const [token, id] of members) {
      const link = clients.get(id)
      if (!host.players.some(p => p.id === id)) {
        members.delete(token)
        clients.delete(id)
        if (link) reject(link, 'Вас исключили из комнаты')
      } else if (link) {
        const view = game.view(id, now)
        if (!view) continue
        // Keep only the newest full view until we compute the next chat
        // delta. Send the first view immediately so joining stays quick.
        if (link.viaRelay && sent.has(link)) {
          waiting.set(link,view)
          relayBatch ??= setTimeout(flush, 410)
        } else sendView(link, view, identity.hostKey)
      }
    }
    saved.engine = game.serialize()
    saved.members = Array.from(members)
    persist(saved)
    callbacks.onView(host)
  }
  function reject(link: Link, message: string) {
    waiting.delete(link)
    link.send({ type: 'error', message, fatal: true } satisfies HostMessage)
    link.onData = () => {}
    setTimeout(link.close, 250)
  }
  function accept(link: Link) {
    if (pending.size >= 24 || stopped) return link.close()
    pending.add(link)
    const timeout = setTimeout(link.close, 8000)
    let id = ''
    let since = 0
    let count = 0
    link.onClose = () => {
      waiting.delete(link)
      clearTimeout(timeout)
      pending.delete(link)
      if (stopped || clients.get(id) !== link) return
      clients.delete(id)
      game.disconnect(id)
      publish()
    }
    link.onData = raw => {
      if (stopped || !raw || typeof raw !== 'object') return
      const data = raw as ClientMessage
      const now = Date.now()
      if (now - since >= 1000) { count = 0; since = now }
      if (++count > 12) return
      if (!id) {
        if (data.type !== 'join' || typeof data.token !== 'string' || !/^[a-f0-9]{32}$/.test(data.token)
          || typeof data.profile?.name !== 'string' || !Number.isInteger(data.profile.avatar)) return link.close()
        const { name, avatar } = data.profile
        id = members.get(data.token) ?? randomId()
        const error = game.join({ id, name, avatar })
        if (error) return reject(link, error)
        clearTimeout(timeout)
        pending.delete(link)
        members.set(data.token, id)
        const old = clients.get(id)
        clients.set(id, link)
        if (old) reject(old, 'Вы вошли с другой вкладки')
        publish()
        return
      }
      if (clients.get(id) !== link) return
      if (data.type === 'leave') {
        clients.delete(id)
        game.leave(id)
        link.close()
        publish()
      } else if (data.type === 'action') {
        if (game.tick(now)) publish()
        const view = game.view(id, now)
        if (!view) return
        const action = data.action
        let error: string | null
        if (!['chat', 'react', 'profile', 'choose'].includes(action?.type)) error = 'Доступно только ведущему'
        else if (view.round !== data.round || view.phase !== data.phase) error = 'Этап уже сменился'
        else error = game.dispatch(id, action, now)
        if (error) link.send({ type: 'error', message: error, fatal: false } satisfies HostMessage)
        else publish()
      }
    }
  }
  game.tick()
  publish()
  const unlisten = listen(saved.code, accept, (online, relayOnly) => {
    if (stopped) return
    persist(saved)
    callbacks.onStatus(relayOnly ? 'relay' : online ? 'online' : 'local')
  }, identity)
  const clock = setInterval(() => { if (game.tick()) publish() }, 250)
  return {
    send(action: Action) {
      if (stopped) return
      const now = Date.now()
      const before = game.view(game.hostId, now)!
      if (game.tick(now)) {
        publish()
        const current = game.view(game.hostId, now)!
        if (before.phase !== current.phase || before.round !== current.round) {
          return callbacks.onError('Этап уже сменился', false)
        }
      }
      const error = game.dispatch(game.hostId, action, now)
      if (error) callbacks.onError(error, false)
      else publish()
    },
    stop(leaving: boolean) {
      stopped = true
      clearInterval(clock)
      clearTimeout(relayBatch)
      waiting.clear()
      for (const link of pending) link.close()
      for (const link of clients.values()) {
        if (leaving) reject(link, 'Ведущий закрыл комнату')
        else link.close()
      }
      if (leaving && clients.size) setTimeout(unlisten, 300)
      else unlisten()
    },
  }
}

function guestRoom(saved: Saved, callbacks: Callbacks, fail: (message: string) => void, restoring: boolean) {
  const identity = saved.relay ??= {}
  let recovered = restoring
  let stopped = false
  let link: Link | undefined
  let view: View | undefined
  let cancel: (() => void) | undefined
  let timeout: ReturnType<typeof setTimeout>
  let retry: ReturnType<typeof setTimeout>
  let offlineSince = Date.now()
  function disconnect() {
    clearTimeout(timeout)
    if (link) link.onClose = () => {}
    link = undefined
    cancel?.()
  }
  function reconnect(reason: DialFailure = 'unanswered') {
    if (stopped) return
    disconnect()
    if (!offlineSince) {
      offlineSince = Date.now()
      callbacks.onStatus('reconnecting')
    }
    if (Date.now() - offlineSince > (recovered ? 120_000 : 15_000) || (!recovered && reason === 'not-found')) {
      if (reason === 'not-found') return fail('Комната не найдена. Проверьте код и убедитесь, что ведущий ещё в лобби.')
      if (reason === 'unavailable') return fail('Сервисы подключения недоступны. Проверьте интернет и попробуйте другую сеть.')
      return fail('Комната не ответила. Проверьте код. Ведущему нужно держать вкладку открытой со статусом «В сети» или «Через сервер».')
    }
    retry = setTimeout(connect, 1200)
  }
  function connect() {
    cancel = dial(saved.code, connection => {
      link = connection
      link.onClose = reconnect
      timeout = setTimeout(reconnect, 7000)
      link.onData = raw => {
        if (stopped || !raw || typeof raw !== 'object') return
        const data = raw as HostMessage
        if (data.type === 'error') {
          if (data.fatal) fail(data.message)
          else callbacks.onError(data.message, false)
        } else if (data.type === 'view' && data.view?.code === saved.code) {
          clearTimeout(timeout)
          if (!connection.viaRelay && data.relayHost) identity.hostKey = data.relayHost
          const messages = new Map(view?.messages.map(m => [m.id, m]))
          for (const entry of data.view.messages) messages.set(entry.id, entry)
          if (!data.history.every(id => messages.has(id))) return reconnect()
          view = data.view
          view.messages = data.history.map(id => messages.get(id)!)
          if (view.deadline !== null) view.deadline = Date.now() + view.remainingMs
          if (offlineSince) {
            offlineSince = 0
            recovered = true
            callbacks.onStatus(connection.viaRelay ? 'relay' : 'online')
          }
          const self = view.players.find(player => player.id === view?.myId)
          if (self) saved.profile = { name: self.name, avatar: self.avatar }
          persist(saved)
          callbacks.onView(view)
        }
      }
      link.send({ type: 'join', token: saved.token, profile: saved.profile } satisfies ClientMessage)
    }, reconnect, identity)
  }
  connect()
  return {
    send(action: Action) {
      if (stopped) return
      if (!view || !link || offlineSince) return callbacks.onError('Подождите, восстанавливаем связь', false)
      link.send({ type: 'action', action, phase: view.phase, round: view.round } satisfies ClientMessage)
    },
    stop(leaving: boolean) {
      stopped = true
      clearTimeout(retry)
      if (leaving && link) {
        link.send({ type: 'leave' } satisfies ClientMessage)
        setTimeout(disconnect, 200)
      } else disconnect()
    },
  }
}
