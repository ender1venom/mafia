import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import { AtSign, Bot, Lock, MessageCircle, SendHorizontal, SmilePlus } from 'lucide-react'
import { Avatar } from './Cards'
import { REACTIONS, type Action, type Channel, type Message, type Reaction, type View } from './types'

type Props = { view: View; send: (action:Action)=>void }
const channelText = {town:'Общий',mafia:'Мафия',dead:'Выбывшие'}
const reactionLabels: Record<Reaction,string> = {
  '👍':'Согласен', '👎':'Не согласен', '😂':'Смешно', '❤️':'Нравится',
  '😮':'Удивлён', '🤔':'Подозрительно', '🔥':'Огонь',
}
const time = new Intl.DateTimeFormat('ru',{hour:'2-digit',minute:'2-digit'})

function messageText(m: Message, myId: string) {
  if (!m.mentions?.length) return m.text
  const parts: ReactNode[] = []
  let offset = 0
  for (const {start,end,id} of m.mentions) {
    parts.push(m.text.slice(offset,start),
      <mark className={id===myId?'mentioned-me':''} key={start}>{m.text.slice(start,end)}</mark>)
    offset = end
  }
  return [...parts, m.text.slice(offset)]
}

function MessageRow({message:m,view:v,send,mention}:Props & {message:Message; mention:(name:string)=>void}) {
  const [open,setOpen] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const permitted = v.canSend.includes(m.channel)
  const reactions = Object.entries(m.reactions??{})
  const mine = m.reactions?.[v.myId]

  useEffect(()=>{ if(!permitted) setOpen(false) },[permitted])
  useLayoutEffect(()=>{
    const el = row.current
    if (!open || !el) return
    const log = el.parentElement!
    const diff = el.getBoundingClientRect().bottom - log.getBoundingClientRect().bottom + 10
    if (diff>0) log.scrollTop += diff
    function outside(event:Event) {
      if (!el?.contains(event.target as Node)) setOpen(false)
    }
    function escape(event:globalThis.KeyboardEvent) {
      if (event.key==='Escape') {setOpen(false);button.current?.focus()}
    }
    document.addEventListener('pointerdown',outside)
    document.addEventListener('focusin',outside)
    document.addEventListener('keydown',escape)
    return ()=>{
      document.removeEventListener('pointerdown',outside)
      document.removeEventListener('focusin',outside)
      document.removeEventListener('keydown',escape)
    }
  },[open])

  function react(reaction:Reaction) {
    send({type:'react',messageId:m.id,reaction})
    setOpen(false)
  }
  if (!m.sender) return <div className={'event'+(m.private?' note':'')}>{m.private&&<Lock size={13}/>} {m.text}</div>
  const author = v.players.find(p=>p.id===m.sender!.id)
  const own = m.sender.id===v.myId
  return <div ref={row} className={'message'+(own?' own':'')}>
    <Avatar index={m.sender.avatar}/>
    <div className="message-content">
      <div className="message-by">
        {permitted&&author&&!own
          ? <button className="author" title={'Упомянуть '+author.name} onClick={()=>{setOpen(false);mention(author.name)}}>{m.sender.name}</button>
          : <b>{m.sender.name}</b>}
        <time>{time.format(m.at)}</time>
        {permitted&&<button ref={button} className="reaction-toggle" title="Добавить реакцию" aria-label="Добавить реакцию"
          aria-expanded={open} onClick={()=>setOpen(!open)}><SmilePlus size={17}/></button>}
      </div>
      <p>{messageText(m,v.myId)}</p>
      {!!reactions.length&&<div className="reaction-counts">{REACTIONS.map(emoji=>{
        const people = reactions.filter(([,r])=>r===emoji)
        if (!people.length) return null
        const names = people.map(([id])=>v.players.find(p=>p.id===id)?.name??'Игрок').join(', ')
        return <button key={emoji} disabled={!permitted} title={names} aria-pressed={mine===emoji}
          aria-label={reactionLabels[emoji]+' · '+people.length+' · '+names} onClick={()=>react(emoji)}>
          <span>{emoji}</span>{people.length}
        </button>
      })}</div>}
    </div>
    {open&&permitted&&<div className="reaction-picker" role="group" aria-label="Выбрать реакцию">
      {REACTIONS.map(emoji=><button key={emoji} title={reactionLabels[emoji]} aria-label={reactionLabels[emoji]}
        aria-pressed={mine===emoji} onClick={()=>react(emoji)}>{emoji}</button>)}
    </div>}
  </div>
}

type Query = { start:number; end:number; search:string }
export function Chat({view:v,send,clock}:Props & {clock:ReactNode}) {
  const [drafts,setDrafts] = useState<Partial<Record<Channel,string>>>({})
  const [tab,setTab] = useState<Channel>('town')
  const [query,setQuery] = useState<Query|null>(null)
  const [active,setActive] = useState(0)
  const log = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const input = useRef<HTMLInputElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const channel = v.channels.includes(tab)?tab:'town'
  const permitted = v.canSend.includes(channel)
  const visible = v.messages.filter(m=>m.channel===channel)
  const draft = drafts[channel]??''
  const npc = v.players.find(p=>p.id===v.lastWordsId)
  const others = v.players.filter(p=>p.id!==v.myId)
  const matches = query && permitted ? others.filter(p=>p.name.toLowerCase().includes(query.search)) : []
  const selected = Math.min(active,matches.length-1)
  const showList = matches.length>0

  useEffect(()=>{
    setTab(v.canSend.includes('mafia')?'mafia':v.canSend.includes('dead')?'dead':'town')
  },[v.phase,v.canSend.join()])
  useLayoutEffect(()=>{ atEnd.current=true },[channel,v.phase])
  useLayoutEffect(()=>{
    if (log.current && atEnd.current) log.current.scrollTop=log.current.scrollHeight
  },[channel,v.messages])
  useEffect(()=>{ if(v.phase==='lobby') setDrafts({}) },[v.phase])
  useEffect(()=>setQuery(null),[channel,permitted])
  useEffect(()=>{
    if (!showList) return
    function outside(e:Event) {
      if (!form.current?.contains(e.target as Node)) setQuery(null)
    }
    document.addEventListener('pointerdown',outside)
    return ()=>document.removeEventListener('pointerdown',outside)
  },[showList])
  useLayoutEffect(()=>{
    if (showList) form.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})
  },[selected,showList])

  const locked=channel==='mafia'?'Чат откроется ночью':v.phase==='lastWords'?'Слово у '+(npc?.name??'игрока'):v.phase==='night'?'Город спит':v.phase==='reveal'?'Идёт раздача карт':'Только чтение'
  function update(text:string) { setDrafts(old=>({...old,[channel]:text})) }
  function suggest(field:HTMLInputElement) {
    const end = field.selectionStart??field.value.length
    const match = field.value.slice(0,end).match(/(?:^|[^\p{L}\p{N}\p{M}_@])@([^@]{0,20})$/u)
    setActive(0)
    setQuery(match?{start:end-match[1].length-1,end,search:match[1].normalize().toLowerCase()}:null)
  }
  function toggleList() {
    const field = input.current!
    field.focus()
    if (showList) return setQuery(null)
    const start = field.selectionStart??draft.length
    setActive(0)
    setQuery({start,end:field.selectionEnd??start,search:''})
  }
  function mention(name:string) {
    const before = draft.slice(0,query?.start??draft.length)
    const after = draft.slice(query?.end??draft.length)
    const prefix = before+(/[\p{L}\p{N}\p{M}_@]$/u.test(before)?' ':'')+'@'+name
    const next = prefix+(/^\s/u.test(after)?'':' ')+after
    if (next.trimEnd().length>300) {
      input.current?.setCustomValidity('Для упоминания не хватает места. Сократите сообщение.')
      input.current?.reportValidity()
      input.current?.setCustomValidity('')
      return
    }
    update(next.slice(0,300))
    setQuery(null)
    input.current?.focus()
    requestAnimationFrame(()=>input.current?.setSelectionRange(prefix.length+1,prefix.length+1))
  }
  function onKeyDown(e:KeyboardEvent<HTMLInputElement>) {
    if (!showList||e.nativeEvent.isComposing) return
    if (e.key==='Escape') {e.preventDefault();setQuery(null)}
    if (e.key==='ArrowDown'||e.key==='ArrowUp') {
      e.preventDefault()
      setActive((selected+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length)
    }
    if (e.key==='Enter' && matches[selected].name.toLowerCase()!==query?.search) {
      e.preventDefault()
      mention(matches[selected].name)
    }
  }
  function submit(e:FormEvent) {
    e.preventDefault()
    if (!draft.trim()||!permitted) return
    send({type:'chat',channel,text:draft.trim()})
    update('')
    setQuery(null)
  }
  return <aside className="chat panel" id="chat">
    <div className="chat-title"><MessageCircle/><span>Чат комнаты</span>{clock&&<div className="chat-shortcut">{clock}</div>}</div>
    {v.channels.length>1&&<div className="channels">{v.channels.map(c=><button key={c} onClick={()=>setTab(c)} aria-pressed={channel===c}>{c!=='town'&&<Lock/>}{channelText[c]}</button>)}</div>}
    <div className="log" ref={log} role="log" aria-label="Сообщения" onScroll={e=>{
      const el=e.currentTarget
      atEnd.current=el.scrollHeight-el.scrollTop-el.clientHeight<16
    }}>
      {!visible.length&&<p className="empty-msg">{channel==='mafia'?'Здесь только участники мафии.':'Живые не видят этот чат.'}</p>}
      {visible.map(m=><MessageRow key={m.id} message={m} view={v} send={send} mention={mention}/>)}
    </div>
    <form ref={form} onSubmit={submit} className="compose">
      {showList&&<div className="mention-list" id="chat-players" role="listbox" aria-label="Упомянуть в чате">
        {matches.map((player,i)=><button type="button" role="option" aria-selected={i===selected} key={player.id} id={'chat-option-'+i}
          onMouseDown={e=>e.preventDefault()} onClick={()=>mention(player.name)}>
          <Avatar index={player.avatar}/><span>{player.name}</span>
          {player.bot&&<Bot size={16} aria-label="Бот"/>}{!player.alive&&<small>Выбыл</small>}
        </button>)}
      </div>}
      <button type="button" className="mention-toggle" aria-label="Упомянуть игрока" title="Упомянуть игрока" aria-expanded={showList}
        disabled={!permitted||!others.length} onClick={toggleList}><AtSign size={19}/></button>
      <input key={channel} ref={input} aria-label="Сообщение" role="combobox" aria-autocomplete="list" aria-expanded={showList}
        aria-controls={showList?'chat-players':undefined} aria-activedescendant={showList?'chat-option-'+selected:undefined}
        value={draft} onChange={e=>{update(e.target.value);suggest(e.target)}} onKeyDown={onKeyDown}
        onClick={e=>suggest(e.currentTarget)} disabled={!permitted} placeholder={permitted?channel==='mafia'?'Сообщение мафии…':'Сообщение…':locked} maxLength={300} autoComplete="off"/>
      <button className="send" aria-label="Отправить" disabled={!permitted||!draft.trim()}>{permitted?<SendHorizontal/>:<Lock/>}</button>
    </form>
  </aside>
}
