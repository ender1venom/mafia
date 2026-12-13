import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowRight, BookOpen, Bot, Check, Clock3, Club, Diamond, Dices, GalleryVerticalEnd, Heart, LoaderCircle, LogIn, Maximize, Minimize, Pencil, Plus, Settings2, Spade, Users, Volume2, VolumeX } from 'lucide-react'
import { Avatar, DeckFan, Library, Modal, Rules } from './Cards'
import { Room } from './Room'
import { RoomSettings } from './Settings'
import { createRoom, joinRoom, normalizeCode, resumeRoom, roomLink } from './network'
import type { Callbacks, Session, Status } from './network'
import { AVATAR_IDS, type Action, type Profile, type Role, type View } from './types'
import './fonts.css'
import './style.css'
import './cards.css'
import './room.css'

type Identity = Omit<Profile,'id'>
type Popup = 'rules'|'library'|'profile'|'join'|'settings'|'options'|'leave'|null
const invitation=new URLSearchParams(location.search).get('room')
const invited=normalizeCode(invitation??'')
const codeHint='Код состоит из 6 символов. Используйте латинские буквы или цифры.'
function read(key:string) { try { return localStorage.getItem('mafia.'+key) } catch {return null} }
function store(key:string, value:string){try{localStorage.setItem('mafia.'+key,value)}catch{/* Private mode */}}
function randomAvatar(current?:number) {
  const choices=AVATAR_IDS.filter(id=>id!==current)
  return choices[Math.floor(Math.random()*choices.length)]
}
function firstProfile():Identity {
  try {
    const p=JSON.parse(read('profile')??'null')
    if (typeof p?.name==='string' && p.name.trim()) {
      return {name:p.name,avatar:AVATAR_IDS.includes(p.avatar)?p.avatar:randomAvatar()}
    }
  } catch { /* Ignore invalid preferences */ }
  return {name:'Гость '+Math.floor(Math.random()*900+100),avatar:randomAvatar()}
}

let audio: AudioContext | undefined
function chime(notes:number[]){
  try{
    audio??=new AudioContext()
    if(audio.state==='suspended') void audio.resume()
    const ctx=audio
    notes.forEach((frequency,i)=>{
      const osc=ctx.createOscillator(), gain=ctx.createGain(), time=ctx.currentTime+.12*i
      osc.type='sine'
      osc.frequency.value=frequency
      gain.gain.setValueAtTime(.001,time)
      gain.gain.exponentialRampToValueAtTime(.075,time+.014)
      gain.gain.exponentialRampToValueAtTime(.0001,time+(notes.length>1?1.35:.14))
      osc.connect(gain).connect(ctx.destination)
      osc.start(time)
      osc.stop(time+1.4)
    })
  }catch{/* Silent on devices without Web Audio */}
}

function ProfileForm({profile, joinCode, initialError='', onSave, view}:{
  profile:Identity
  joinCode?:string
  initialError?:string
  onSave:(p:Identity,code?:string)=>void
  view?:View|null
}) {
  const [name,setName]=useState(profile.name)
  const [code,setCode]=useState(joinCode??'')
  const [avatar,setAvatar]=useState(profile.avatar)
  const [error,setError]=useState(initialError)
  const alert=useRef<HTMLParagraphElement>(null)
  const join=joinCode!==undefined
  const fromLink=join&&code.length===6&&code===invited
  useEffect(()=>{
    if(error)alert.current?.scrollIntoView({block:'nearest'})
  },[error])
  function submit(e:FormEvent){
    e.preventDefault()
    if(join&&document.activeElement instanceof HTMLInputElement)document.activeElement.blur()
    const nick=name.trim().replace(/\s+/g,' ')
    if(join&&code.length!==6) return setError(codeHint)
    if(!nick) return setError('Укажите имя игрока')
    if(view?.players.some(p=>p.id!==view.myId&&p.name.toLowerCase()===nick.toLowerCase()))return setError('Это имя уже занято')
    onSave({name:nick,avatar},join?code:undefined)
  }
  return <form className="profile-form" onSubmit={submit}>
    {error&&<p className="error" role="alert" ref={alert}>{error}</p>}
    {join&&<div>
      <label>Код комнаты<input autoFocus={!joinCode&&!initialError&&matchMedia('(pointer:fine)').matches}
        className="code-input" value={code} placeholder="ABC234" autoComplete="off" autoCapitalize="characters"
        autoCorrect="off" spellCheck={false} aria-describedby="code-help" onChange={e=>{
          const raw=e.target.value
          setCode(normalizeCode(raw))
          setError(!/[?&]room=/i.test(raw)&&/[^A-Za-z0-9АВЕКМНРСТУХЗІ\s-]/i.test(raw)?codeHint:'')
        }}/></label>
      <p className="code-help" id="code-help">{fromLink
        ? 'Код из приглашения уже здесь. Проверьте имя и нажмите «Войти в комнату».'
        : 'Введите 6 символов (латинские буквы или цифры) либо вставьте ссылку.'}</p>
    </div>}
    <label>Ваше имя<input autoFocus={!join} placeholder="Введите имя" maxLength={20} value={name} onFocus={e=>e.target.select()} onChange={e=>{setName(e.target.value);setError('')}}/></label>
    <div role="group" aria-label="Аватар">
      <div className="avatar-heading">Аватар
        <button type="button" onClick={()=>setAvatar(randomAvatar(avatar))}><Dices size={17}/>Случайный</button>
      </div>
      <div className="avatars">{AVATAR_IDS.map(i=>
        <button type="button" key={i} aria-label={'Аватар '+(i+1)} aria-pressed={avatar===i} onClick={()=>setAvatar(i)}>
          <Avatar index={i}/>{avatar===i&&<Check size={16}/>}
        </button>
      )}</div>
    </div>
    <button className="btn primary">{join?'Войти в комнату':'Сохранить'}{join?<ArrowRight/>:<Check/>}</button>
  </form>
}

function App(){
  const [profile,setProfile]=useState(firstProfile)
  const [popup,setPopup]=useState<Popup>(invitation!==null?'join':null)
  const [joinError,setJoinError]=useState(invitation!==null&&invited.length!==6?'В ссылке нет полного кода комнаты. Уточните код у ведущего.':'')
  const [role,setRole]=useState<Role|null>(null)
  const [sound,setSound]=useState(()=>read('sound')!=='off')
  const [motion,setMotion]=useState(()=>read('motion')!=='off'&&!matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [fullscreen,setFullscreen]=useState(false)
  const [view,setView]=useState<View|null>(null)
  const [status,setStatus]=useState<Status>('connecting')
  const [busy,setBusy]=useState(false)
  const [code,setCode]=useState(invited)
  const session=useRef<Session|null>(null)
  const toastTimeout=useRef<number>(0)
  const [toast,setToast]=useState('')
  const phase=useRef('')
  const bots=useRef(false)
  function notify(message:string){
    setToast(message)
    clearTimeout(toastTimeout.current)
    toastTimeout.current=window.setTimeout(()=>setToast(''),4000)
  }
  const close=()=>{setPopup(null);setJoinError('');if(!view&&!busy) history.replaceState(null,'',location.pathname)}
  const send=(a:Action)=>session.current?.send(a)
  function library(r:Role|null=null){setRole(r);setPopup('library')}
  function leave(){
    session.current?.leave()
    session.current=null
    phase.current=''
    setView(null)
    setBusy(false)
    setPopup(null)
    history.replaceState(null,'',location.pathname)
  }
  function saveProfile(p:Identity){
    setProfile(p)
    store('profile',JSON.stringify(p))
  }
  const callbacks:Callbacks={
    onError(message,fatal){
      if(fatal){
        const failed=phase.current ? null : session.current
        leave()
        if(failed&&!failed.isHost){
          setCode(failed.code)
          setJoinError(message)
          setPopup('join')
          return
        }
      }
      notify(message)
    },
    onStatus:setStatus,
    onView(v){
      if(!phase.current){
        setBusy(false)
        setJoinError('')
        setPopup(null)
        history.replaceState(null,'',roomLink(v.code))
        const me=v.players.find(p=>p.id===v.myId)
        if(me)setProfile({name:me.name,avatar:me.avatar})
        if(bots.current){
          bots.current=false
          queueMicrotask(()=>send({type:'addBot',count:6}))
        }
      }
      if(phase.current!==v.phase){
        if(v.phase!=='lobby'){
          setPopup(cur=>cur==='leave'?cur:null)
          if(read('sound')!=='off')chime(v.phase==='night'?[220,164.81,110]:v.phase==='finished'?[261.63,329.63,392,523.25]:[329.63,440])
        }
        phase.current=v.phase
      }
      setView(v)
    }
  }
  useEffect(()=>{
    const previous=invitation!==null&&invited.length!==6 ? null : resumeRoom(callbacks,invited||undefined)
    if(previous){session.current=previous;setBusy(true);setPopup(null)}
    const fs=()=>setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange',fs)
    return ()=>document.removeEventListener('fullscreenchange',fs)
  },[])
  useEffect(()=>{document.documentElement.dataset.motion=motion?'on':'off';store('motion',motion?'on':'off')},[motion])
  const toggleSound=()=>{
    if(!sound)chime([392,523.25])
    store('sound',sound?'off':'on');setSound(!sound)
  }
  function start(fill=false){
    if(session.current)return
    saveProfile(profile)
    bots.current=fill
    setBusy(true)
    session.current=createRoom(profile,callbacks)
  }
  function join(p:Identity,room?:string){
    if(!room||session.current)return
    saveProfile(p)
    setCode(room)
    setJoinError('')
    setPopup(null)
    setBusy(true)
    session.current=joinRoom(room,p,callbacks)
  }
  const me=view?.players.find(p=>p.id===view.myId)??profile
  const home=!view
  const editable=home||view.phase==='lobby'
  const DialogContent=()=>{
    switch(popup){
      case 'settings':return view&&<Modal title="Настройки комнаты" close={close} wide><RoomSettings view={view} close={close} send={send}/></Modal>
      case 'profile':return <Modal title="Профиль игрока" close={close}><ProfileForm profile={me} view={view} onSave={p=>{saveProfile(p);if(view)send({type:'profile',...p});close()}}/></Modal>
      case 'library':return <Modal key="library" title="Карты ролей" wide close={close}><Library initial={role}/></Modal>
      case 'rules':return <Modal title="Как играть" wide close={close}><Rules open={()=>library()}/></Modal>
      case 'join':return <Modal title="Войти в комнату" close={close}><ProfileForm key={joinError} profile={profile} joinCode={code} initialError={joinError} onSave={join}/></Modal>
      case 'leave':return <Modal title={session.current?.isHost?'Закрыть комнату?':'Выйти из комнаты?'} close={close}>
        <p>{session.current?.isHost?'Партия завершится для всех участников.':view?.phase==='lobby'?'Вы сможете вернуться по коду, пока игра не началась.':'Вернуться в текущую партию не получится.'}</p>
        <div className="btn-pair"><button className="btn secondary" onClick={close}>Остаться</button><button className="btn primary" onClick={leave}>{session.current?.isHost?'Закрыть комнату':'Выйти'}</button></div>
      </Modal>
      case 'options':return <Modal title="Настройки игры" close={close}>
        <div className="preferences">
          <button onClick={toggleSound} role="switch" aria-checked={sound}>Звуки игры<i/></button>
          <button onClick={()=>setMotion(!motion)} role="switch" aria-checked={motion}>Анимации<i/></button>
          {document.fullscreenEnabled&&<button onClick={async()=>{
            if(document.fullscreenElement)await document.exitFullscreen()
            else await document.documentElement.requestFullscreen()
          }}>{fullscreen?'Выйти из полноэкранного режима':'На весь экран'}{fullscreen?<Minimize/>:<Maximize/>}</button>}
        </div>
      </Modal>
    }
  }
  return <div className={home?'app home':'app playing'} onClickCapture={e=>{
    if(sound&&(e.target as HTMLElement).closest('button:not(:disabled)'))chime([330])
  }}>
    <div className="backdrop" aria-hidden="true"/>
    <a href="#main" className="skip">Перейти к игре</a>
    <header className="nav wrap">
      <button className="profile" onClick={()=>setPopup('profile')} disabled={!editable} aria-label={editable?'Изменить профиль':'Мой профиль'}>
        <Avatar index={me.avatar}/><span>{me.name}</span>{editable&&<Pencil size={14}/>}
      </button>
      <nav>
        <button onClick={()=>setPopup('rules')} aria-label="Как играть"><BookOpen/><span>Как играть</span></button>
        <button onClick={()=>library()} aria-label="Карты ролей"><GalleryVerticalEnd/><span>Карты ролей</span></button>
      </nav>
      <div className="tools">
        <button className="icon-btn" title={sound?'Выключить звук':'Включить звук'} aria-label={sound?'Выключить звук':'Включить звук'} onClick={toggleSound}>{sound?<Volume2/>:<VolumeX/>}</button>
        <button className="icon-btn" aria-label="Настройки игры" title="Настройки игры" onClick={()=>setPopup('options')}><Settings2/></button>
      </div>
    </header>
    {view?<Room view={view} status={status} send={send} notify={notify} settings={()=>setPopup('settings')} exit={()=>setPopup('leave')} library={library}/>:<>
      <main id="main" className="menu" tabIndex={-1}>
        <section className="hero" data-enter="" data-box="none" data-tone="dark">
          <div className="stage wrap">
            <div className="welcome">
              <div className="suits" aria-hidden><i/><Spade/><Heart/><Club/><Diamond/><i/></div>
              <h1>Мафия</h1>
              <p>Город засыпает. Мафия просыпается.</p>
              <div className="actions">
                <button className="btn primary" onClick={()=>start()}><Plus/>Создать комнату</button>
                <button className="btn secondary" onClick={()=>{setCode('');setPopup('join')}}><LogIn/>Войти по коду</button>
                <button className="bot-link" onClick={()=>start(true)}><Bot/>Играть с ботами</button>
              </div>
            </div>
            <DeckFan open={library}/>
          </div>
        </section>
      </main>
      <footer className="facts wrap"><i/><span><Users/>4–16 игроков</span><em/><span><Clock3/>15–40 минут</span><em/><span><GalleryVerticalEnd/>8 ролей</span><i/></footer>
    </>}
    {DialogContent()}
    {busy&&<Modal title="Подключение" close={leave}><div className="pending" role="status"><LoaderCircle/>{status==='reconnecting'?'Восстанавливаем связь с комнатой…':'Соединяемся с комнатой…'}</div><button className="btn secondary full" onClick={leave}>Отмена</button></Modal>}
    {toast&&popup!=='join'&&<div role="status" className="toast">{toast}</div>}
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
