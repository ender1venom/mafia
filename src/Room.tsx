import { useEffect, useState } from 'react'
import { Bot, Check, CircleDashed, Copy, Crown, Eye, FastForward, Link2, Lock, LogOut, MessageCircle, Moon, Pause, Play, Settings, Skull, Sparkles, Sunrise, Sun, Timer, UserMinus, Users, Vote, Wifi, WifiOff, X } from 'lucide-react'
import { Chat } from './Chat'
import { Avatar, Card, Modal, teamName } from './Cards'
import { PASS, PHASE_NAMES, ROLE_INFO, ROLES } from './types'
import type { Action, Player, Role, View } from './types'
import { roomLink, type Status } from './network'

interface Props {
  view: View
  status: Status
  send: (a:Action)=>void
  notify: (m:string)=>void
  settings: ()=>void
  exit: ()=>void
  library:(r?:Role|null)=>void
}
type Table = Pick<Props,'view'|'send'>
const connectionText={online:'В сети',connecting:'Подключение…',local:'Локально',reconnecting:'Переподключение…',relay:'Через сервер'}
const results={town:'Город победил!',mafia:'Мафия победила!',maniac:'Маньяк победил!',draw:'Ничья!'}

function Clock({view:v}:{view:View}) {
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const id=setInterval(()=>setNow(Date.now()),250)
    return ()=>clearInterval(id)
  },[])
  const ms=Math.max(0,v.deadline===null?v.remainingMs:v.deadline-now)
  const s=Math.ceil(ms/1000)
  return <div className={'clock'+(s<=5?' urgent':'')}><div><Timer/>{Math.floor(s/60)}:{String(s%60).padStart(2,'0')}</div><i style={{width:Math.min(100,100*ms/v.durationMs)+'%'}}/></div>
}

function MyCard({role,hide,initial}:{role:Role;hide:()=>void;initial:boolean}){
  const [face,setFace]=useState(!initial)
  return <Modal title="Ваша роль" close={hide} className="personal">
    <div className="study">
      <button className={'flip'+(face?' face':'')} onClick={()=>setFace(!face)} aria-label={face?'Спрятать карту':'Открыть карту'}>
        <span><Card role={role} back/></span>
        <span><Card role={role}/></span>
      </button>
      {face?<><strong>{teamName[ROLE_INFO[role].team]}</strong><p>{ROLE_INFO[role].description}</p>
        <button className="btn primary" onClick={hide}>Запомнил роль</button></>:<>
        <p>Показывайте карту только себе.</p><button className="btn primary" onClick={()=>setFace(true)}><Eye/>Открыть карту</button></>}
    </div>
  </Modal>
}

function PhaseBar({view:v,send,show}:{show:()=>void}&Table){
  const me=v.players.find(p=>p.id===v.myId)!
  const isHost=v.myId===v.hostId
  const voting=v.phase==='voting'||v.phase==='runoff'
  const current=v.players.find(p=>p.id===v.selection)
  const LastIcon=voting?Vote:v.phase==='night'?Moon:v.phase==='morning'?Sunrise:v.phase==='reveal'?Sparkles:Sun
  const last=v.players.find(p=>p.id===v.lastWordsId)
  const message=v.paused?'Ведущий приостановил игру':v.phase==='lastWords'?'Говорит '+last?.name:
    !me.alive?'Вы выбыли и наблюдаете за игрой':v.phase==='night'?ROLE_INFO[me.role!].action:
    voting?'Кого вы хотите исключить?':v.phase==='reveal'?'Посмотрите свою тайную карту':
    v.phase==='morning'?v.summary:'Обсудите подозрения в чате'
  const check=v.messages.filter(m=>m.private&&m.round===v.round).at(-1)
  return <>
    <div className="phase-line">
      <div className="phase-name" key={v.phase}><LastIcon/><div><small>Круг {v.round}</small><h1>{v.paused?'Пауза':PHASE_NAMES[v.phase]}</h1></div></div>
      <Clock view={v}/>
      {isHost&&<div className="phase-controls">
        <button className="icon-btn" title={v.paused?'Продолжить':'Пауза'} aria-label={v.paused?'Продолжить':'Пауза'} onClick={()=>send({type:v.paused?'resume':'pause'})}>{v.paused?<Play/>:<Pause/>}</button>
        <button className="icon-btn" disabled={v.paused} aria-label="Завершить этап" title="Завершить этап" onClick={()=>send({type:'skip'})}><FastForward/></button>
      </div>}
    </div>
    <div className="prompt">
      <button className="mine" onClick={show} aria-label="Моя карта"><Card role={me.role!} back/><span>Моя карта</span></button>
      <div><b>{message}</b>
        {!!v.selection&&<small>{v.selection===PASS?'Вы пропускаете ход':'Ваш выбор — '+current?.name}</small>}
        {check&&v.phase==='morning'&&<small><Lock size={12}/> {check.text}</small>}
      </div>
      {v.canPass&&<button disabled={v.paused} className="text-action" onClick={()=>send({type:'choose',target:PASS})}>{v.selection===PASS&&<Check size={16}/>}{voting?'Воздержаться':'Пропустить'}</button>}
    </div>
  </>
}

function Roster({view:v,send,kick}:{kick:(p:Player)=>void}&Table){
  const lobby=v.phase==='lobby'
  const host=v.myId===v.hostId
  const playing=!lobby&&v.phase!=='finished'
  const count=playing?v.players.filter(p=>p.alive).length:v.players.length
  return <div className="roster">
    <div className="roster-head"><h2><Users/>{playing?'В игре':'Игроки'} <span>{count} / {lobby?v.settings.maxPlayers:v.players.length}</span></h2>
    {lobby&&host&&<button disabled={count===v.settings.maxPlayers} onClick={()=>send({type:'addBot'})} className="text-action"><Bot/>Добавить бота</button>}</div>
    <div className="participants">{v.players.map(p=>{
      const selectable=v.choices.includes(p.id)
      const own=p.id===v.myId
      const selected=v.selection===p.id
      const vote=v.votes[p.id]
      const target=v.players.find(q=>q.id===vote)
      const detail=p.role&&(!own||!playing)?ROLE_INFO[p.role].name:!p.online?'Нет связи':p.bot?'Бот':p.id===v.hostId?'Ведущий':'Игрок'
      return <div key={p.id} className={'seat'+(!p.alive?' eliminated':'')+(selected?' selected':'')+(selectable?' selectable':'')}>
        <button className="seat-btn" disabled={!selectable||v.paused} onClick={()=>send({type:'choose',target:p.id})}>
          <Avatar index={p.avatar}/>
          <div className="seat-name"><b>{p.name}{own&&<em> (вы)</em>}</b>
            <small>{!p.alive&&<Skull/>}{p.id===v.hostId&&<Crown/>}{p.bot&&detail!=='Бот'&&<Bot/>}{detail}
              {vote?' → '+(vote===PASS?'пас':target?.name):p.voted?' · голос учтён':''}</small>
          </div>
          {p.votes>0&&<span className="vote-count">{p.votes}</span>}
          {selectable&&(selected?<Check/>:<CircleDashed/>)}
        </button>
        {host&&lobby&&!own&&<button className="remove" title={'Убрать '+p.name} aria-label={'Убрать '+p.name} onClick={()=>p.bot?send({type:'kick',id:p.id}):kick(p)}><X/></button>}
      </div>
    })}
      {lobby&&count<4&&Array.from({length:4-count},(_,i)=><div key={i} className="empty-seat"><CircleDashed/>Свободное место</div>)}
    </div>
  </div>
}

export function Room({view:v,status,send,notify,settings,exit,library}:Props){
  const [reveal,setReveal]=useState(v.phase==='reveal')
  const [kick,setKick]=useState<Player|null>(null)
  const [fallback,setFallback]=useState('')
  const host=v.hostId===v.myId
  const lobby=v.phase==='lobby'
  const done=v.phase==='finished'
  const me=v.players.find(p=>p.id===v.myId)!
  const offline=status==='local'||status==='reconnecting'
  useEffect(()=>{setReveal(v.phase==='reveal');setKick(null)},[v.phase])
  async function copy(link:boolean){
    const value=link?roomLink(v.code):v.code
    try{await navigator.clipboard.writeText(value);notify(link?'Ссылка скопирована':'Код скопирован')}
    catch{setFallback(value)}
  }
  return <main id="main" tabIndex={-1} className="room wrap">
    <div className="room-nav">
      <button className="room-code" title="Скопировать код" onClick={()=>copy(false)}>
        <span>Код комнаты</span><b>{v.code}</b><Copy/>
      </button>
      <span role="status" className={'connection '+status+(offline?' offline':'')}>{offline?<WifiOff/>:<Wifi/>}{connectionText[status]}</span>
      <div className="room-actions">
        <button className="icon-btn chat-shortcut" aria-label="Перейти к чату или вернуться к столу" onClick={()=>{
          const chat=document.getElementById('chat')!
          if(chat.getBoundingClientRect().bottom<=innerHeight+25) window.scrollTo(0,0)
          else chat.scrollIntoView({block:'start'})
        }}><MessageCircle/></button>
        {lobby?<button className="btn secondary" onClick={()=>copy(true)} aria-label="Скопировать ссылку"><Link2/><span>Скопировать ссылку</span></button>:
        <button className="icon-btn" aria-label="Настройки комнаты" title="Настройки комнаты" onClick={settings}><Settings/></button>}
        <button className="icon-btn" aria-label="Выйти из комнаты" title="Выйти из комнаты" onClick={exit}><LogOut/></button>
      </div>
    </div>
    {offline&&<div className="notice" role="status">{status==='local'?'Связь с сервером комнат недоступна. Пока можно играть с ботами и в других вкладках этого браузера.':'Восстанавливаем связь с ведущим…'}</div>}
    <div className="table-grid">
      <section className="table panel">
        {lobby?<div className="lobby-title">
          <h1>Комната ожидания</h1>
          <button className="btn secondary compact" onClick={settings}><Settings/>{host?'Настроить игру':'Правила комнаты'}</button>
        </div>:done?<div className="outcome"><Crown/><h1>{v.winner?results[v.winner]:'Итоги игры'}</h1><p>{v.summary}</p></div>:
        <PhaseBar view={v} send={send} show={()=>setReveal(true)}/>}
        <Roster view={v} send={send} kick={setKick}/>
        {lobby&&<div className="deck-list">
          <h3>Состав колоды <small>{v.settings.deck?'Вручную':v.players.length<4?'На 4 игроков':'Автоматически'}</small></h3>
          <div>{ROLES.filter(r=>v.deck[r]).map(r=><button key={r} title={ROLE_INFO[r].name} onClick={()=>library(r)}><img src={'./art/'+r+'.webp'} alt={ROLE_INFO[r].name}/><b>×{v.deck[r]}</b></button>)}</div>
        </div>}
        {(lobby||done)&&<div className="start-bar">
          <p>{!host?done?'Решение о новой партии принимает ведущий.':'Ждём начала игры.':done?'Состав участников и настройки сохранятся.':v.startError??'Держите вкладку открытой до конца игры.'}</p>
          {host&&<button disabled={lobby&&!!v.startError} className="btn primary" onClick={()=>send({type:done?'rematch':'start'})}><Play fill="currentColor"/>{done?'Снова в лобби':'Начать игру'}</button>}
        </div>}
      </section>
      <Chat view={v} send={send} clock={!!v.durationMs && <Clock view={v}/>}/>
    </div>
    {reveal&&me.role&&<MyCard role={me.role} initial={v.phase==='reveal'} hide={()=>setReveal(false)}/>}
    {kick&&<Modal title="Удалить игрока?" close={()=>setKick(null)}><p>Игрок {kick.name} покинет комнату.</p><div className="btn-pair"><button className="btn secondary" onClick={()=>setKick(null)}>Отмена</button><button className="btn primary" onClick={()=>{send({type:'kick',id:kick.id});setKick(null)}}><UserMinus/>Удалить</button></div></Modal>}
    {fallback&&<Modal title="Приглашение" close={()=>setFallback('')}><label>Скопируйте и отправьте друзьям<input readOnly value={fallback} autoFocus onFocus={e=>e.target.select()}/></label></Modal>}
  </main>
}
