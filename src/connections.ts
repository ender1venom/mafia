import type { DataConnection, Peer, PeerOptions } from 'peerjs'
import { openRelay, type RelayIdentity } from './relay'

const prefix = 'mafia-table-v1-'

export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
}

// Both transports use a separate point-to-point channel per participant. The
// shared discovery channel only carries ephemeral route IDs, never game data.
export interface Link {
  viaRelay?: boolean
  send(message: unknown): void
  close(): void
  onData: (message: unknown) => void
  onClose: () => void
}

function linkFor(channel: BroadcastChannel | DataConnection): Link {
  let closed = false
  let received = Date.now()
  const local = 'postMessage' in channel
  const link: Link = {
    onData: () => {},
    onClose: () => {},
    send(message) {
      if (closed) return
      try {
        if (local) channel.postMessage(message)
        else if (channel.open) channel.send(message)
      } catch {
        queueMicrotask(link.close)
      }
    },
    close() {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      if (local) channel.postMessage('closed')
      channel.close()
      link.onClose()
    },
  }
  // A discarded tab does not always fire pagehide. A generous timeout also
  // allows for background timer throttling on phones.
  const heartbeat = setInterval(() => {
    if (Date.now() - received > 90_000) link.close()
    else link.send('ping')
  }, 5000)
  function receive(message: unknown) {
    if (closed) return
    received = Date.now()
    if (message === 'closed') link.close()
    else if (message !== 'ping') link.onData(message)
  }
  if (local) channel.onmessage = event => receive(event.data)
  else {
    channel.on('data', receive)
    channel.on('error', link.close)
    channel.on('close', link.close)
  }
  return link
}

async function peerOptions(): Promise<PeerOptions> {
  const options: PeerOptions = { secure: true }
  // Keep STUN for direct paths. The bundled PeerJS TURN hosts no longer
  // resolve. A separate WSS path works even when ICE cannot establish a route.
  const { util } = await import('peerjs')
  const direct = util.defaultConfig.iceServers.filter(s =>
    [s.urls].flat().every(url => url.startsWith('stun:') || url.startsWith('stuns:')))
  options.config = { iceServers: direct }
  const url = import.meta.env?.VITE_ICE_URL
  if (url) {
    try {
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(3500) })
      const iceServers = await response.json()
      if (response.ok && Array.isArray(iceServers) && iceServers.length) {
        options.config = { iceServers: [...iceServers, ...direct] }
      }
    } catch { /* The built-in servers remain available. */ }
  }
  return options
}

export function listen(code: string, accept: (link: Link) => void,
  status: (online: boolean, relayOnly: boolean) => void, identity: RelayIdentity) {
  let stopped = false
  let direct = false, relay = false
  function update() { if (!stopped) status(direct || relay, relay && !direct) }
  const stopRelay = openRelay(code, identity, true, accept, ready => {
    const changed = relay !== ready
    relay = ready
    if (changed || typeof RTCPeerConnection !== 'function') update()
  })
  let peer: Peer | undefined
  const name = prefix + code
  const discovery = typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null
  if (discovery) {
    discovery.onmessage = ({ data }) => {
      if (typeof data !== 'string' || !/^[a-f0-9]{32}$/.test(data)) return
      const link = linkFor(new BroadcastChannel(name + '-' + data))
      accept(link)
      link.send('ready')
    }
  }

  let retry: ReturnType<typeof setTimeout>
  let delay = 1000
  function disconnected() {
    if (stopped) return
    direct = false
    update()
    clearTimeout(retry)
    retry = setTimeout(connect, delay)
    delay = Math.min(delay * 2, 30_000)
  }
  async function connect() {
    if (stopped || peer?.open) return
    try {
      if (peer && !peer.destroyed) {
        if (peer.disconnected) peer.reconnect()
        return
      }
      const [{ Peer }, options] = await Promise.all([import('peerjs'), peerOptions()])
      if (stopped) return
      peer = new Peer(name, options)
      peer.on('open', () => {
        direct = true
        update()
        delay = 1000
      })
      peer.on('connection', connection => {
        connection.on('error', () => connection.close())
        connection.on('open', () => {
          if (!stopped) accept(linkFor(connection))
        })
      })
      peer.on('disconnected', disconnected)
      peer.on('error', error => {
        if (!peer?.open || error.type === 'network') disconnected()
      })
    } catch { disconnected() }
  }
  if (typeof RTCPeerConnection === 'function') void connect()
  const timeout = setTimeout(update, 6000)
  return () => {
    stopped = true
    stopRelay()
    clearTimeout(timeout)
    clearTimeout(retry)
    discovery?.close()
    peer?.destroy()
  }
}

// Give local tabs and direct connections a short head start. A rejected
// WebRTC call cannot cancel discovery on the separate WebSocket transport.
export type DialFailure = 'unavailable' | 'unanswered' | 'not-found'
export function dial(code: string, accept: (link: Link) => void,
  failed: (reason: DialFailure) => void, identity: RelayIdentity) {
  const name = prefix + code
  let peer: Peer | undefined
  let stopped = false
  let connected = false
  let local: Link | undefined
  let stopRelay: (() => void) | undefined
  let relayReady = false, peerReady = false, missing = false
  const discovery = typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null
  function win(link: Link, mode: 'local' | 'peer' | 'relay') {
    if (stopped || connected) return link.close()
    connected = true
    cleanupTimers()
    if (mode !== 'local') local?.close()
    if (mode !== 'peer') peer?.destroy()
    if (mode !== 'relay') stopRelay?.()
    discovery?.close()
    accept(link)
  }
  if (discovery) {
    const route = randomId()
    local = linkFor(new BroadcastChannel(name + '-' + route))
    local.onData = data => {
      if (data === 'ready' && local) win(local, 'local')
    }
    discovery.postMessage(route)
  }
  function fallback() {
    if (stopped || connected || stopRelay) return
    stopRelay = openRelay(code, identity, false, link => win(link,'relay'), ready => {
      relayReady = ready
    })
  }
  async function connect() {
    if (stopped || connected) return
    if (typeof RTCPeerConnection !== 'function') return fallback()
    try {
      const [{ Peer }, options] = await Promise.all([import('peerjs'), peerOptions()])
      if (stopped || connected) return
      peer = new Peer(prefix + randomId(), options)
      peer.on('error', e => {
        if (e.type === 'peer-unavailable') missing = true
        fallback()
      })
      peer.on('connection', connection => connection.close())
      peer.on('open', () => {
        if (stopped || connected || !peer) return
        peerReady = true
        const connection = peer.connect(name, { reliable: true })
        connection.on('error', fallback)
        connection.on('open', () => win(linkFor(connection), 'peer'))
      })
    } catch { fallback() }
  }
  const directTimer = setTimeout(connect, 160)
  const relayTimer = setTimeout(fallback, 1800)
  const timeout = setTimeout(() => {
    if (!stopped && !connected) failed(missing && relayReady ? 'not-found'
      : peerReady || relayReady ? 'unanswered' : 'unavailable')
  }, 9000)
  function cleanupTimers() {
    clearTimeout(directTimer)
    clearTimeout(relayTimer)
    clearTimeout(timeout)
  }
  return () => {
    stopped = true
    cleanupTimers()
    discovery?.close()
    local?.close()
    peer?.destroy()
    stopRelay?.()
  }
}
