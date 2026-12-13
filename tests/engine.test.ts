import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { GameEngine } from '../src/engine'
import { findMentions } from '../src/mentions'
import { REACTIONS } from '../src/types'
import { autoDeck, deckError, defaultSettings, PASS, PRESETS, ROLES,
  type Action, type Profile, type Role, type Settings } from '../src/types'

const now = 1000
const profile = (i: number): Profile => ({ id: 'p' + i, name: 'Игрок ' + i, avatar: i })
const host = profile(0)
const view = (g: GameEngine, id = host.id) => g.view(id, now)!
const ok = (g: GameEngine, action: Action, id = host.id) => assert.equal(g.dispatch(id, action, now), null)
const choose = (g: GameEngine, id: string, target: string) => ok(g, { type: 'choose', target }, id)
const skip = (g: GameEngine, steps = 1) => {
  for (let i = 0; i < steps; ++i) ok(g, { type: 'skip' })
}
const ids = (g: GameEngine, role: Role) =>
  view(g).players.filter(p => view(g, p.id).players.find(q => q.id === p.id)?.role === role).map(p => p.id)
const role = (g: GameEngine, r: Role) => {
  const id = ids(g, r)[0]
  assert.ok(id, 'Missing role ' + r)
  return id
}
function room(size = 4, settings: Partial<Settings> = {}) {
  const g = new GameEngine('TEST23', host, now)
  ok(g, { type: 'settings', settings: { ...defaultSettings(), ...settings } })
  for (let i = 1; i < size; i++) assert.equal(g.join(profile(i), now), null)
  return g
}
function night(size: number, settings?: Partial<Settings>) {
  const g = room(size, settings)
  ok(g, { type: 'start' })
  skip(g)
  assert.equal(view(g).phase, 'night')
  return g
}

test('A full bot table has 16 distinct portraits, all separate from role cards', () => {
  const g = room(1)
  ok(g, { type: 'profile', name: host.name, avatar: 15 })
  ok(g, { type: 'addBot', count: 15 })
  const image = (path: string) => readFileSync(new URL('../public/' + path + '.webp', import.meta.url), 'base64')
  const portraits = view(g).players.map(p => image('avatars/' + String(p.avatar + 1).padStart(2, '0')))
  assert.equal(new Set(portraits).size, 16)
  for (const role of ROLES) assert.ok(!portraits.includes(image('art/' + role)))
})

test('Every automatic deck is valid for a table of 4–16, no repeated special roles', () => {
  for (let n = 4; n <= 16; n++) {
    const g = room(n)
    assert.equal(deckError(autoDeck(n), n), null)
    assert.equal(view(g).startError, null)
    ok(g, { type: 'start' })
    for (const r of ROLES) assert.equal(ids(g, r).length, autoDeck(n)[r])
  }
})

test('Lobby enforces permissions, name uniqueness, player limit, and malformed input handling', () => {
  const g = room(2, { maxPlayers: 4 })
  assert.ok(g.dispatch(host.id, { type: 'start' }, now))
  for (const action of [{ type: 'addBot' }, { type: 'start' }, { type: 'kick', id: host.id },
    { type: 'settings', settings: defaultSettings() }, { type: 'skip' }] as const)
    assert.ok(g.dispatch('p1', action, now))
  assert.ok(g.dispatch('p1', { type: 'profile', name: ' игрок 0 ', avatar: 1 }, now))
  assert.ok(g.dispatch('p1', { type: 'profile', name: 'Анна', avatar: -1 }, now))
  assert.ok(g.dispatch('p1', { type: 'chat', text: 'м'.repeat(301), channel: 'town' }, now))
  assert.ok(g.dispatch('p1', null as unknown as Action, now))
  assert.ok(g.dispatch(host.id, { type: 'settings', settings: {} as Settings }, now))
  assert.ok(g.join({ ...profile(2), id: PASS }, now))
  ok(g, { type: 'profile', name: 'Анна', avatar: 8 }, 'p1')
  assert.equal(view(g).players[1].name, 'Анна')
  ok(g, { type: 'addBot', count: 2 })
  assert.ok(g.join(profile(2), now))
  assert.ok(g.dispatch(host.id, { type: 'kick', id: host.id }, now))
  const bot = view(g).players.find(p => p.bot)!
  ok(g, { type: 'kick', id: bot.id })
  assert.equal(g.view(bot.id), null)
  assert.equal(g.join(profile(2), now), null)
  ok(g, { type: 'start' })
  assert.ok(g.join(profile(3), now))
  assert.ok(g.dispatch('p1', { type: 'profile', name: 'Андрей', avatar: 2 }, now))
  assert.ok(g.dispatch(host.id, { type: 'settings', settings: defaultSettings() }, now))
})

test('Manual deck can be prepared in advance, but cards must match seats at the deal', () => {
  const g = room(4, { deck: autoDeck(6) })
  assert.ok(view(g).startError)
  assert.ok(g.dispatch(host.id, { type: 'start' }, now))
  for (const changes of [
    { maxPlayers: 5, deck: autoDeck(6) },
    { deck: { ...autoDeck(6), doctor: 2 } },
    { deck: { ...autoDeck(6), don: 0, mafia: 0 } },
    { deck: { ...autoDeck(6), citizen: 0 } },
    { durations: { ...PRESETS.quick, voting: 0 } },
  ]) {
    assert.ok(g.dispatch(host.id, { type: 'settings', settings: { ...defaultSettings(), ...changes } }, now))
  }
  ok(g, { type: 'addBot', count: 2 })
  ok(g, { type: 'start' })
  assert.deepEqual(view(g).deck, autoDeck(6))
})

test('Mentions recognize full Unicode names and punctuation, skip emails and preserve offsets', () => {
  const players = [{id:'x', name:'Роза'}, {id:'y', name:'Роза К.'}, {id:'z', name:'(A+B)'}]
  const text = '📣 @роза К., @Роза! @(A+B) 📧 test@Роза @Розалинда @Кто'
  const mentions = findMentions(text, players)
  assert.deepEqual(mentions.map(m=>[m.id,text.slice(m.start,m.end)]),
    [['y','@роза К.'],['x','@Роза'],['z','@(A+B)']])
  assert.equal(findMentions('@Роза '.repeat(30), players).length, 16)
})

test('Seven reactions are allowed only on player messages and survive a restored table', () => {
  const g = room()
  assert.equal(new Set(REACTIONS).size, 7)
  assert.ok(g.dispatch('p1', {type:'react',messageId:1,reaction:'😂'}, now))
  ok(g,{type:'chat',channel:'town',text:'Как дела, @Игрок 2?'})
  const messageId=view(g).messages.at(-1)!.id
  for (const reaction of REACTIONS) {
    ok(g,{type:'react',messageId,reaction},'p1')
    assert.deepEqual(view(g).messages.at(-1)!.reactions,{p1:reaction})
  }
  assert.ok(g.dispatch('p1',{type:'react',messageId,reaction:'💚'} as unknown as Action,now))
  ok(g,{type:'profile',name:'Ренат',avatar:1},'p2')
  const saved=GameEngine.restore(g.serialize())
  const m=view(saved,'p2').messages.at(-1)!
  assert.equal(m.mentions?.[0].id,'p2')
  assert.equal(m.text,'Как дела, @Игрок 2?')
  assert.equal(m.reactions?.p1,'🔥')
  ok(saved,{type:'start'})
  assert.ok(saved.dispatch('p1',{type:'react',messageId,reaction:'🔥'},now))
})

test('Snapshots protect hidden information, channels and private checks. Mafia sees allies only', () => {
  const g = night(10)
  const citizen = role(g, 'citizen')
  const mafia = role(g, 'mafia')
  const don = role(g, 'don')
  const detective = role(g, 'detective')
  const maniac = role(g, 'maniac')
  assert.equal(view(g, citizen).players.filter(p => p.role).length, 1)
  assert.equal(view(g, mafia).players.filter(p => p.role).length, 3)
  assert.deepEqual(view(g, citizen).choices, [])
  assert.ok(!view(g, mafia).choices.includes(don))
  assert.ok(g.dispatch(citizen, { type: 'chat', channel: 'mafia', text: 'Нет' }, now))
  assert.ok(g.dispatch(citizen, { type: 'chat', channel: 'town', text: 'Нет' }, now))
  ok(g, { type: 'chat', channel: 'mafia', text: 'Секрет' }, mafia)
  assert.equal(view(g, don).messages.at(-1)?.text, 'Секрет')
  const secret = view(g,don).messages.at(-1)!.id
  ok(g, { type:'react', messageId:secret, reaction:'🤔' }, don)
  assert.ok(g.dispatch(citizen,{ type:'react', messageId:secret, reaction:'🔥' },now))
  assert.deepEqual(view(g,mafia).messages.at(-1)?.reactions,{[don]:'🤔'})
  assert.ok(!view(g,citizen).messages.some(m=>m.id===secret))
  assert.ok(!JSON.stringify(view(g, citizen)).includes('Секрет'))
  choose(g, detective, maniac)
  choose(g, mafia, citizen)
  assert.equal(view(g, don).votes[mafia], citizen)
  assert.deepEqual(view(g, citizen).votes, {})
  skip(g)
  const report = view(g, detective).messages.find(m => m.private)
  assert.match(report?.text ?? '', /маньяк/)
  assert.ok(g.dispatch(detective,{ type:'react', messageId:report!.id, reaction:'👍' },now))
  assert.ok(g.dispatch(don,{ type:'react', messageId:secret, reaction:'👍' },now))
  assert.equal(view(g, don).messages.some(m => m.private), false)
  assert.deepEqual(view(g, citizen).canSend, ['dead'])
  ok(g, { type: 'chat', channel: 'dead', text: 'Призрак' }, citizen)
  const deadMessage=view(g,citizen).messages.at(-1)!.id
  ok(g,{type:'react',messageId:deadMessage,reaction:'😂'},citizen)
  assert.ok(g.dispatch(don,{type:'react',messageId:deadMessage,reaction:'😂'},now))
  assert.ok(!JSON.stringify(view(g, detective)).includes('Призрак'))
  assert.ok(g.dispatch(mafia, { type: 'chat', channel: 'mafia', text: 'Нет' }, now))
})

test('Don breaks the tie. Beauty blocks a check. Doctor protects a player from both attacks', () => {
  const g = night(10)
  const [a, b] = ids(g, 'citizen')
  const doctor = role(g, 'doctor')
  const detective = role(g, 'detective')
  const beauty = role(g, 'beauty')
  choose(g, role(g, 'mafia'), a)
  choose(g, role(g, 'don'), b)
  choose(g, role(g, 'maniac'), b)
  choose(g, doctor, b)
  choose(g, beauty, detective)
  choose(g, detective, doctor)
  skip(g)
  assert.equal(view(g).players.every(q => q.alive), true)
  assert.match(view(g, detective).messages.find(m => m.private)?.text ?? '', /отвлекла/)
  assert.equal(view(g, detective).messages.some(m => m.text.startsWith('Проверка')), false)
  skip(g, 3)
  assert.equal(view(g).phase, 'night')
  assert.ok(!view(g, doctor).choices.includes(b))
  assert.ok(!view(g, beauty).choices.includes(detective))
  choose(g, doctor, doctor)
  choose(g, role(g, 'mafia'), a)
  choose(g, role(g, 'don'), b)
  skip(g)
  assert.deepEqual(view(g).players.filter(p => !p.alive).map(p => p.id), [b])
  skip(g, 3)
  choose(g, doctor, a)
  skip(g, 4)
  assert.ok(!view(g, doctor).choices.includes(doctor))
})

test('Bodyguard intercepts an attack and can be saved by the doctor', () => {
  const g = night(12)
  const [a, b] = ids(g, 'citizen')
  const guard = role(g, 'bodyguard')
  choose(g, guard, a)
  choose(g, role(g, 'doctor'), guard)
  choose(g, role(g, 'don'), a)
  skip(g)
  assert.ok(view(g).players.every(q => q.alive))
  skip(g, 3)
  assert.ok(!view(g, guard).choices.includes(a))
  choose(g, guard, b)
  choose(g, role(g, 'don'), b)
  skip(g)
  assert.deepEqual(view(g).players.filter(q => !q.alive).map(q => q.id), [guard])
})

test('Anonymous voting supports changing a vote, runoff, last words, win and rematch', () => {
  const g = night(4, { anonymousVotes: true, revealRoles: false })
  const mafia = role(g, 'mafia')
  const [a, b] = ids(g, 'citizen')
  const detective = role(g, 'detective')
  skip(g, 3)
  assert.equal(view(g).phase, 'voting')
  choose(g, a, PASS)
  choose(g, a, mafia)
  assert.equal(view(g, a).selection, mafia)
  assert.equal(view(g).players.find(q => q.id === a)!.voted, true)
  assert.equal(view(g).players.every(q => q.votes === 0), true)
  assert.deepEqual(view(g).votes, {})
  choose(g, mafia, a)
  choose(g, b, a)
  choose(g, detective, mafia)
  assert.equal(view(g).phase, 'runoff')
  assert.deepEqual(view(g, a).choices, [mafia])
  assert.ok(g.dispatch(b, { type: 'choose', target: detective }, now))
  choose(g, b, mafia)
  choose(g, mafia, PASS)
  choose(g, a, mafia)
  choose(g, detective, mafia)
  assert.equal(view(g).phase, 'lastWords')
  assert.equal(view(g, a).players.find(q => q.id === mafia)!.role, null)
  assert.deepEqual(view(g, mafia).channels, ['town'])
  assert.deepEqual(view(g, a).canSend, [])
  ok(g, { type: 'chat', channel: 'town', text: 'Прощайте' }, mafia)
  skip(g)
  assert.equal(view(g).winner, 'town')
  assert.ok(view(g).players.every(p => p.role))
  ok(g, { type: 'rematch' })
  assert.equal(view(g).phase, 'lobby')
  assert.equal(view(g).settings.anonymousVotes, true)
  assert.ok(view(g).players.every(p => p.alive && !p.role))
  assert.ok(!JSON.stringify(view(g)).includes('Прощайте'))
})

test('Public voting can require a target and wait for the full timer. Tied vote with runoff off spares everyone', () => {
  const g = night(4, { runoff: false, allowSkip: false, fastVote: false })
  skip(g, 3)
  assert.ok(g.dispatch('p0', { type: 'choose', target: PASS }, now))
  assert.ok(g.dispatch('p0', { type: 'choose', target: 'p0' }, now))
  choose(g, 'p0', 'p1')
  choose(g, 'p1', 'p0')
  choose(g, 'p2', 'p1')
  choose(g, 'p3', 'p0')
  assert.equal(view(g).phase, 'voting')
  assert.equal(view(g).votes.p1, 'p0')
  assert.equal(view(g).players[1].votes, 2)
  skip(g)
  assert.equal(view(g).phase, 'night')
  assert.equal(view(g).round, 2)
  assert.ok(view(g).players.every(p => p.alive))
})

test('Victory by mafia parity and a maniac as one of two survivors', () => {
  const g = night(4)
  const [a, b] = ids(g, 'citizen')
  const mafia = role(g, 'mafia')
  choose(g, mafia, a)
  skip(g, 3)
  choose(g, mafia, b)
  skip(g, 2)
  assert.equal(view(g).winner, 'mafia')
  const game = night(4, { deck: { ...autoDeck(4), citizen: 1, maniac: 1 } })
  choose(game, role(game, 'mafia'), role(game, 'citizen'))
  choose(game, role(game, 'maniac'), role(game, 'detective'))
  skip(game, 2)
  assert.equal(view(game).winner, 'maniac')
})

test('Paused clocks, serialization and rejoin preserve private state. Timers catch up and end idle games', () => {
  const g = night(5)
  const doc = role(g, 'doctor')
  choose(g, doc, doc)
  assert.equal(g.dispatch(host.id, { type: 'pause' }, now + 2000), null)
  const saved = GameEngine.restore(g.serialize())
  assert.equal(saved.tick(now + 100_000), false)
  assert.equal(saved.view(host.id)!.remainingMs, 33_000)
  assert.equal(saved.view(host.id)!.deadline, null)
  saved.disconnectAll(now)
  assert.equal(saved.join(profile(1), now), null)
  assert.deepEqual(view(saved, 'p1').players.map(p => p.role), view(g, 'p1').players.map(p => p.role))
  assert.equal(view(saved, doc).selection, doc)
  assert.equal(saved.dispatch(host.id, { type: 'resume' }, now + 100_000), null)
  assert.equal(saved.tick(now + 132_999), false)
  assert.equal(saved.tick(now + 133_000), true)
  assert.equal(view(saved).phase, 'morning')
  saved.tick(now + 3_600_000)
  assert.equal(view(saved).winner, 'draw')
})

test('An offline seat expires in the lobby, while a deliberate exit during play cannot reconnect', () => {
  const g = room()
  assert.equal(g.disconnect('p1', now), null)
  assert.ok(view(g).startError)
  g.tick(now + 90_000)
  assert.equal(g.view('p1'), null)
  assert.equal(g.join(profile(1), now), null)
  ok(g, { type: 'start' })
  assert.equal(g.leave('p1', now), null)
  assert.ok(g.join(profile(1), now))
  assert.equal(g.view('p1'), null)
})

test('Bot tables of all sizes play through, including when the host is idle', () => {
  for (let n = 4; n <= 16; ++n) {
    const g = room(1, { durations: PRESETS.quick })
    ok(g, { type: 'addBot', count: n - 1 })
    ok(g, { type: 'start' })
    assert.ok(g.tick(now + 86_400_000))
    assert.equal(view(g).phase, 'finished')
    assert.ok(view(g).winner)
    assert.ok(view(g).players.every(p => p.role))
  }
})
