import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { GameEngine } from '../src/engine'
import { AVATAR_IDS, type Action } from '../src/types'

const names = ['Олег', 'Дима', 'Инна', 'Виктор', 'Юля']
const profile = (i: number) => ({ id: 'h' + i, name: names[i], avatar: AVATAR_IDS[i] })
const send = (g: GameEngine, action: Action, now: number, id = 'h0') =>
  assert.equal(g.dispatch(id, action, now), null)
const say = (g: GameEngine, text: string, now: number, id?: string) =>
  send(g, { type: 'chat', text, channel: 'town' }, now, id)
const replies = (g: GameEngine) => g.view('h0')!.messages.filter(m => m.sender?.id.startsWith('bot-'))
const state = (g: GameEngine) => JSON.parse(g.serialize()).state

// Pin the deal so bots don't take random night actions before the discussion starts.
function discussion(botCount = 1) {
  const lobby = new GameEngine('TEST23', profile(0), 0)
  for (let i = 1; i < names.length; i++) assert.equal(lobby.join(profile(i), 0), null)
  send(lobby, { type: 'addBot', count: botCount }, 0)
  send(lobby, { type: 'start' }, 0)
  const save = JSON.parse(lobby.serialize())
  save.state.seats.forEach((p: { role: string }, i: number) => { p.role = i === 0 ? 'mafia' : 'citizen' })
  const g = GameEngine.restore(JSON.stringify(save))
  for (let i = 0; i < 3; i++) send(g, { type: 'skip' }, 0)
  assert.equal(g.view('h0')!.phase, 'discussion')
  return g
}

function mockDraw(t: TestContext, fraction: () => number) {
  t.mock.method(crypto, 'getRandomValues', (values: Uint32Array) => values.fill(Math.floor(fraction() * 2 ** 32)))
}

test('Bots reply in context, after a short delay, without feeding their own mentions back into voting', () => {
  const g = discussion(3)
  say(g, '@Роза, @Роза, есть версия? @Олег @Никто', 100)
  say(g, 'Подозреваю @Дима', 500)
  say(g, 'А может, @Инна?', 900)
  g.tick(1000)
  assert.equal(replies(g).length, 0)
  g.tick(4000)
  const messages = replies(g)
  assert.equal(messages.length, 2)
  assert.equal(messages[0].sender!.name, 'Роза')
  assert.ok(messages[0].at >= 1100 && messages[0].at <= 3100)
  assert.ok(messages[1].at >= 1500 && messages[1].at <= 3500)
  assert.deepEqual(messages.map(m => m.mentions?.[0].id), ['h0', 'h1'])
  assert.ok(messages.every(m => m.channel === 'town' && !m.private))
  g.tick(89_000)
  assert.equal(replies(g).length, 2)
  assert.deepEqual(state(g).botDiscussion.speakers, { 'bot-1': ['h0'], h1: ['h0'], h2: ['h0'] })
  assert.equal('botDiscussion' in g.view('h0')!, false)
})

test('Queued replies survive save and pause, and cannot be emitted after skip, timeout or departure', () => {
  const g = discussion()
  say(g, '@Роза, как думаешь?', 100)
  send(g, { type: 'pause' }, 200)
  const resumed = GameEngine.restore(g.serialize())
  resumed.tick(50_000)
  assert.equal(replies(resumed).length, 0)
  send(resumed, { type: 'resume' }, 50_000)
  resumed.tick(53_000)
  assert.equal(replies(resumed).length, 1)
  send(resumed, { type: 'skip' }, 53_100)
  say(resumed, '@Инна, а ты?', 54_000)
  assert.equal(state(resumed).botDiscussion.speakers.h2, undefined)
  for (const end of ['skip', 'timeout', 'departure']) {
    const other = discussion()
    say(other, '@Дима?', 100)
    if (end === 'skip') send(other, { type: 'skip' }, 200)
    if (end === 'departure') assert.equal(other.leave('h1', 200), null)
    other.tick(end === 'timeout' ? 90_000 : 4000)
    assert.equal(replies(other).length, 0)
  }
})

test('Vote weight is 1 + 3 per distinct human speaker, up to three, regardless of spam', t => {
  let draw = 0
  mockDraw(t, () => draw)
  for (const count of [0, 1, 2, 3, 4]) {
    const g = discussion()
    for (const id of ['h0', 'h2', 'h3', 'h4'].slice(0, count)) {
      say(g, '@Дима @Дима', 100, id)
      say(g, '@Дима', 600, id)
    }
    send(g, { type: 'skip' }, 1000)
    const weight = 1 + 3 * Math.min(3, count)
    const total = weight + 4
    const votes = new Map<string, number>()
    // Sample the midpoint of each ballot slot, avoiding statistical/flaky assertions.
    for (let i = 0; i < total; i++) {
      draw = (i + 0.5) / total
      const sample = GameEngine.restore(g.serialize())
      sample.tick(25_000)
      const target = sample.view('h0')!.votes['bot-1']
      votes.set(target, (votes.get(target) ?? 0) + 1)
    }
    assert.deepEqual(Object.fromEntries(votes), { h0: 1, h1: weight, h2: 1, h3: 1, h4: 1 })
  }
})

test('Suspicion persists into a real runoff, then resets on the following night and rematch', t => {
  mockDraw(t, () => 0.625)
  const g = discussion()
  say(g, '@Дима?', 100)
  send(g, { type: 'skip' }, 500)
  g.tick(24_500)
  assert.equal(g.view('h0')!.votes['bot-1'], 'h2')
  send(g, { type: 'choose', target: 'h1' }, 25_000)
  send(g, { type: 'skip' }, 25_000)
  assert.equal(g.view('h0')!.phase, 'runoff')
  g.tick(42_000)
  assert.equal(g.view('h0')!.votes['bot-1'], 'h1')
  send(g, { type: 'skip' }, 42_000)
  send(g, { type: 'skip' }, 42_000)
  assert.equal(g.view('h0')!.phase, 'night')
  assert.equal(state(g).botDiscussion, undefined)
  g.tick(8_000_000)
  send(g, { type: 'rematch' }, 8_000_000)
  assert.equal(state(g).botDiscussion, undefined)
})

test('Confirmed detective results outweigh mentions, and mafia bots avoid allies', t => {
  let draw = 0.9
  mockDraw(t, () => draw)
  const g = discussion()
  say(g, '@Дима', 100)
  send(g, { type: 'skip' }, 500)
  const save = JSON.parse(g.serialize())
  const bot = save.state.seats.at(-1)
  const vote = () => {
    const sample = GameEngine.restore(JSON.stringify(save))
    sample.tick(25_000)
    return sample.view('h0')!.votes['bot-1']
  }
  bot.role = 'detective'
  bot.checked = { h0: 'mafia' }
  assert.equal(vote(), 'h0')
  draw = 0.25
  bot.checked = { h1: 'town' }
  assert.notEqual(vote(), 'h1')
  bot.role = 'mafia'
  bot.checked = {}
  save.state.seats[1].role = 'don'
  assert.ok(['h2', 'h3', 'h4'].includes(vote()))
})
