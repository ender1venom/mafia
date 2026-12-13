import type { DataConnection, Peer, PeerOptions } from 'peerjs'

const prefix = 'mafia-table-v1-'

export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
}

// Both transports use a separate point-to-point channel per participant. The
// shared discovery channel only carries ephemeral route IDs, never game data.
export interface Link {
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
  // PeerJS already includes public STUN and TURN. An operator may supply
  // additional ICE servers with temporary credentials from their own endpoint.
  const url = import.meta.env?.VITE_ICE_URL
  if (url) {
    try {
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(3500) })
      const iceServers = await response.json()
      if (response.ok && Array.isArray(iceServers) && iceServers.length) {
        const { util } = await import('peerjs')
        options.config = { iceServers: [...iceServers, ...util.defaultConfig.iceServers] }
      }
    } catch { /* The built-in servers remain available. */ }
  }
  return options
}

export function listen(code: string, accept: (link: Link) => void, status: (online: boolean) => void) {
  let stopped = false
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
    status(false)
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
        if (!stopped) status(true)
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
  else status(false)
  const timeout = setTimeout(() => { if (!peer?.open) status(false) }, 5000)
  return () => {
    stopped = true
    clearTimeout(timeout)
    clearTimeout(retry)
    discovery?.close()
    peer?.destroy()
  }
}

// Prefer a same-browser channel, then try a direct WebRTC connection. The
// caller owns retry policy and stops each attempt before starting a new one.
export function dial(code: string, accept: (link: Link) => void, failed: () => void) {
  const name = prefix + code
  let peer: Peer | undefined
  let stopped = false
  let connected = false
  let local: Link | undefined
  const discovery = typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null
  if (discovery) {
    const route = randomId()
    local = linkFor(new BroadcastChannel(name + '-' + route))
    local.onData = data => {
      if (data !== 'ready' || stopped || connected || !local) return
      connected = true
      peer?.destroy()
      accept(local)
    }
    discovery.postMessage(route)
  }
  function unavailable() {
    if (!stopped && !connected) failed()
  }
  async function connect() {
    if (stopped || connected || typeof RTCPeerConnection !== 'function') return
    try {
      const [{ Peer }, options] = await Promise.all([import('peerjs'), peerOptions()])
      if (stopped || connected) return
      peer = new Peer(prefix + randomId(), options)
      peer.on('error', unavailable)
      peer.on('connection', connection => connection.close())
      peer.on('open', () => {
        if (stopped || connected || !peer) return
        const connection = peer.connect(name, { reliable: true })
        connection.on('error', unavailable)
        connection.on('open', () => {
          if (stopped || connected) return
          connected = true
          local?.close()
          accept(linkFor(connection))
        })
      })
    } catch { unavailable() }
  }
  const timer = setTimeout(connect, 300)
  const timeout = setTimeout(unavailable, typeof RTCPeerConnection === 'function' ? 12_000 : 1500)
  return () => {
    stopped = true
    clearTimeout(timer)
    clearTimeout(timeout)
    discovery?.close()
    local?.close()
    peer?.destroy()
  }
}
