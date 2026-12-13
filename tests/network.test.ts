import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { createRoom, joinRoom, normalizeCode, roomLink, validCode, type Callbacks } from '../src/network'
import type { Reaction, View } from '../src/types'

// Browser-like lifecycle on Node's real BroadcastChannel. No network or
// running server is required for these tests.
Object.defineProperty(globalThis, 'window', { value: new EventTarget() })
Object.defineProperty(globalThis, 'location', { value: new URL('https://example.org/mafia/?old=true#test') })

async function waitFor(condition: () => boolean) {
  const deadline = Date.now() + 3500
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting for a room event')
    await sleep(10)
  }
}

function subscriber() {
  const events: { view?: View; error?: string; closed?: string } = {}
  const callbacks: Callbacks = {
    onStatus() {},
    onView(view) { events.view = view },
    onError(message, fatal) {
      if (fatal) events.closed = message
      else events.error = message
    },
  }
  return { events, callbacks }
}

test('Invitations retain the repository subpath and include only the room code', () => {
  assert.equal(normalizeCode('rh4 7-jp'), 'RH47JP')
  assert.equal(normalizeCode('сХ2 к-вР'), 'CX2KBP')
  assert.equal(normalizeCode('https://example.org/mafia/?room=рк8х23&ref=invite'), 'PK8X23')
  assert.equal(validCode('CX2KBP'), true)
  assert.equal(validCode('11OI05'), false)
  const url = roomLink('RH47JP')
  assert.equal(url, 'https://example.org/mafia/?room=RH47JP')
  assert.equal(normalizeCode(url), 'RH47JP')
})

test('Impossible codes give an immediate, specific error before contacting a network', async () => {
  const guest = subscriber()
  const session = joinRoom('ABC100', {name:'Игрок', avatar:0}, guest.callbacks)
  await waitFor(() => !!guest.events.closed)
  assert.match(guest.events.closed!, /0, 1, I и O/)
  session.leave()
})

test('A guest receives private snapshots, chat history and the host close event', async t => {
  const host = subscriber()
  const guest = subscriber()
  const session = createRoom({ name: 'Анна', avatar: 0 }, host.callbacks)
  t.after(() => session.leave())
  await waitFor(() => !!host.events.view)
  const player = joinRoom(roomLink(session.code), { name: 'Макс', avatar: 1 }, guest.callbacks)
  t.after(() => player.leave())
  await waitFor(() => guest.events.view?.players.length === 2)
  assert.notEqual(host.events.view!.myId, guest.events.view!.myId)
  player.send({ type: 'addBot' })
  await waitFor(() => !!guest.events.error)
  assert.equal(host.events.view!.players.length, 2)
  player.send({ type: 'chat', channel: 'town', text: 'Привет!' })
  await waitFor(() => host.events.view!.messages.at(-1)?.text === 'Привет!')
  session.send({ type: 'addBot', count: 2 })
  session.send({ type: 'start' })
  await waitFor(() => guest.events.view?.phase === 'reveal')
  const view = guest.events.view!
  assert.equal(view.players.length, 4)
  assert.equal(view.players.filter(p => p.role !== null).length, 1)
  assert.ok(view.players.find(p => p.id === view.myId)?.role)
  assert.equal(view.messages.filter(m => m.text === 'Привет!').length, 1)
  session.leave()
  await waitFor(() => !!guest.events.closed)
})

test('Guests receive mentions and reaction-only updates without adding or duplicating messages', async t => {
  const host = subscriber(), first = subscriber(), second = subscriber()
  const observers = [host, first, second]
  const session = createRoom({ name: 'Анна', avatar: 0 }, host.callbacks)
  t.after(() => session.leave())
  await waitFor(() => !!host.events.view)
  const a = joinRoom(session.code, { name: 'Роза', avatar: 1 }, first.callbacks)
  const b = joinRoom(session.code, { name: 'Лев', avatar: 2 }, second.callbacks)
  t.after(() => { a.leave(); b.leave() })
  await waitFor(() => observers.every(o => o.events.view?.players.length === 3))

  const text = 'Привет, @Роза!'
  session.send({ type: 'chat', channel: 'town', text })
  await waitFor(() => observers.every(o => o.events.view!.messages.at(-1)?.text === text))
  const ids = host.events.view!.messages.map(m => m.id)
  const messageId = ids.at(-1)!
  const rose = first.events.view!.myId, leo = second.events.view!.myId
  const mentions = [{ id: rose, start: text.indexOf('@'), end: text.indexOf('!') }]

  async function check(expected: Record<string, Reaction>) {
    await waitFor(() => observers.every(o =>
      isDeepStrictEqual(o.events.view!.messages.at(-1)?.reactions ?? {}, expected)))
    for (const { events } of observers) {
      assert.equal(events.error, undefined)
      assert.deepEqual(events.view!.messages.map(m => m.id), ids)
      assert.deepEqual(events.view!.messages.at(-1)!.mentions, mentions)
    }
  }
  await check({})
  a.send({ type: 'react', messageId, reaction: '👍' })
  await check({ [rose]: '👍' })
  b.send({ type: 'react', messageId, reaction: '😂' })
  await check({ [rose]: '👍', [leo]: '😂' })
  a.send({ type: 'react', messageId, reaction: '❤️' })
  await check({ [rose]: '❤️', [leo]: '😂' })
  a.send({ type: 'react', messageId, reaction: '❤️' })
  await check({ [leo]: '😂' })
  b.send({ type: 'react', messageId, reaction: '😂' })
  await check({})
})

test('Duplicate names are rejected and kicking a guest clears just their seat', async t => {
  const host = subscriber()
  const guest = subscriber()
  const duplicate = subscriber()
  const session = createRoom({ name: 'Анна', avatar: 0 }, host.callbacks)
  t.after(() => session.leave())
  await waitFor(() => !!host.events.view)
  const player = joinRoom(session.code, { name: 'Макс', avatar: 1 }, guest.callbacks)
  t.after(() => player.leave())
  await waitFor(() => !!guest.events.view)
  const other = joinRoom(session.code, { name: 'Макс', avatar: 2 }, duplicate.callbacks)
  t.after(() => other.leave())
  await waitFor(() => !!duplicate.events.closed)
  assert.equal(duplicate.events.view, undefined)
  assert.equal(host.events.view!.players.length, 2)
  session.send({ type: 'kick', id: guest.events.view!.myId })
  await waitFor(() => !!guest.events.closed)
  assert.equal(host.events.view!.players.length, 1)
})
