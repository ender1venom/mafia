import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Link } from '../src/connections'
import { openRelay, type RelayIdentity } from '../src/relay'

// Exercise real WebCrypto and the production relay code. Only the socket is
// simulated. The broker sees exactly the frames the browser puts on the wire.
function broker(t: TestContext) {
  const sockets = new Set<Socket>()
  const frames: string[] = []
  let next = 0
  class Socket {
    static OPEN = 1
    readyState = Socket.OPEN
    bufferedAmount = 0
    uid = 'client-' + ++next
    onmessage?: (event: { data: string }) => void
    onclose?: () => void
    constructor(readonly url: string) {
      sockets.add(this)
      this.deliver({ uid: this.uid, self: true, type: 'join' })
    }
    deliver(event: object) {
      const data = JSON.stringify(event)
      queueMicrotask(() => { if (sockets.has(this)) this.onmessage?.({ data }) })
    }
    send(frame: string) {
      frames.push(frame)
      const direct = frame.startsWith('\x1f')
      const [, uid, json] = frame.split('\x1f')
      const message = JSON.parse(direct ? json : frame)
      for (const peer of sockets) {
        if (peer !== this && peer.url === this.url && (!direct || uid === peer.uid)) {
          peer.deliver({ uid: this.uid, message })
        }
      }
    }
    close() {
      if (!sockets.delete(this)) return
      this.readyState = 3
      for (const peer of sockets) {
        if (peer.url === this.url) peer.deliver({ uid: this.uid, type: 'leave' })
      }
      this.onclose?.()
    }
  }
  const original = globalThis.WebSocket
  Object.assign(globalThis, { WebSocket: Socket, window: { WebSocket: Socket } })
  const stops: (() => void)[] = []
  t.after(() => {
    for (const stop of stops) stop()
    Object.assign(globalThis, { WebSocket: original })
    Reflect.deleteProperty(globalThis, 'window')
    assert.equal(sockets.size, 0)
  })
  async function connect(host: boolean, identity: RelayIdentity = {}) {
    const links: Link[] = []
    const inbox: unknown[] = []
    let ready = false
    const stop = openRelay('TEST23', identity, host, link => {
      links.push(link)
      link.onData = message => inbox.push(message)
    }, online => { ready = online })
    stops.push(stop)
    await waitFor(() => ready)
    return { links, inbox, stop, identity }
  }
  return { connect, frames, sockets }
}

async function waitFor(condition: () => boolean) {
  const deadline = Date.now() + 5000
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'Relay event was not delivered')
    await sleep(5)
  }
}

test('Private roles and guest chat stay between the intended endpoints', async t => {
  const { connect, frames, sockets } = broker(t)
  const host = await connect(true)
  const a = await connect(false)
  await waitFor(() => a.links.length === 1)
  const b = await connect(false)
  await waitFor(() => b.links.length === 1)
  const role = { type: 'view', role: 'detective', clue: 'Секретная проверка' }
  const chat = { type: 'chat', text: 'Привет от комиссара', token: 'private-seat-credential' }
  host.links[0].send(role)
  host.links[1].send({ role: 'bodyguard' })
  a.links[0].send(chat)
  await waitFor(() => !!(a.inbox.length && b.inbox.length && host.inbox.length))
  assert.deepEqual(a.inbox, [role])
  assert.deepEqual(b.inbox, [{ role: 'bodyguard' }])
  assert.deepEqual(host.inbox, [chat])
  for (const socket of sockets) assert.ok(!socket.url.includes('TEST23'))
  const wire = frames.join('\n')
  for (const secret of [role.role, role.clue, 'bodyguard', chat.text, chat.token, host.identity.privateKey!.d!]) {
    assert.ok(!wire.includes(secret))
  }
  assert.equal(a.identity.hostKey, host.identity.hostKey)
})

test('Large UTF-8 snapshots are split, reconstructed and delivered in order with later deltas', async t => {
  const { connect, frames } = broker(t)
  const host = await connect(true)
  const guest = await connect(false)
  await waitFor(() => guest.links.length === 1)
  const snapshot = { type: 'view', text: 'Ночная подсказка '.repeat(8000) }
  assert.ok(snapshot.text.length > 100_000)
  const sequence = [{ n: 1 }, snapshot, { n: 3 }, { n: 4 }]
  for (const value of sequence) host.links[0].send(value)
  await waitFor(() => guest.inbox.length === sequence.length)
  assert.deepEqual(guest.inbox, sequence)
  assert.ok(frames.filter(frame => frame.includes('"more":true')).length >= 2)
  assert.ok(frames.every(frame => Buffer.byteLength(frame) <= 102_400))
})

test('Leaving closes both ends once and stops the departed seat from sending', async t => {
  const { connect, frames, sockets } = broker(t)
  const host = await connect(true)
  const guest = await connect(false)
  await waitFor(() => guest.links.length === 1)
  let closed = 0
  host.links[0].onClose = guest.links[0].onClose = () => { closed++ }
  guest.stop()
  await waitFor(() => closed === 2)
  const count = frames.length
  host.links[0].send('late packet')
  guest.links[0].send('late reply')
  guest.stop()
  await sleep(15)
  assert.equal(closed, 2)
  assert.equal(frames.length, count)
  assert.equal(sockets.size, 1)
})

test('A returning guest rejects a different host key and accepts the restored host', async t => {
  const { connect } = broker(t)
  const host = await connect(true)
  const guest = await connect(false)
  await waitFor(() => guest.links.length === 1)
  guest.stop()
  host.stop()
  const other = await connect(true)
  const attempt = await connect(false, guest.identity)
  await waitFor(() => other.links.length === 1)
  // Give the guest a chance to process this otherwise valid welcome.
  await sleep(50)
  assert.notEqual(other.identity.hostKey, guest.identity.hostKey)
  assert.equal(attempt.links.length, 0)
  attempt.stop()
  other.stop()
  const restored = await connect(true, host.identity)
  const returned = await connect(false, guest.identity)
  await waitFor(() => returned.links.length === 1)
  restored.links[0].send('restored')
  await waitFor(() => returned.inbox.length === 1)
  assert.deepEqual(returned.inbox, ['restored'])
})
