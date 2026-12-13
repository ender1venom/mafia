import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { X, ChevronLeft, ChevronRight, Search, HeartPulse, VenetianMask, Shield, Crown, Moon, Newspaper, Flower2, Spade, Club, Diamond, Heart } from 'lucide-react'
import { AVATAR_IDS, ROLES, ROLE_INFO } from './types'
import type { Role, Team } from './types'

export const teamName: Record<Team, string> = { mafia:'Мафия', town:'Мирные жители', maniac:'Одиночка' }
const symbols = { detective:Search, doctor:HeartPulse, mafia:VenetianMask, bodyguard:Shield, don:Crown, maniac:Moon, citizen:Newspaper, beauty:Flower2 }
const suits = { mafia: Spade, don: Spade, doctor: Heart, beauty: Heart, citizen: Diamond, bodyguard: Club, detective: Club, maniac: Diamond }

export function Avatar({ index }: { index:number }) {
  const id = AVATAR_IDS.includes(index) ? index : 0
  const file = String(id + 1).padStart(2, '0')
  return <span className={'avatar avatar-'+id}><img alt="" draggable={false} src={'./avatars/'+file+'.webp'}/></span>
}

export function Modal({title, children, close, wide = false, className=''}: { title:string; children:ReactNode; close:()=>void; wide?:boolean; className?:string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const el=ref.current!
    el.showModal()
    return ()=>el.close()
  },[])
  return <dialog className={(wide?'wide ':'')+className} ref={ref} aria-label={title}
    onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===ref.current)close()}}>
    <div className="modal-inner">
      <div className="modal-top"><h2>{title}</h2><button className="icon-btn" aria-label="Закрыть" onClick={close}><X/></button></div>
      {children}
    </div>
  </dialog>
}

export function Card({role, back=false}:{role: Role; back?: boolean}) {
  const Glyph=symbols[role]
  const Suit=suits[role]
  const {name}=ROLE_INFO[role]
  return <span className={'role-card '+role+(back?' card-back':'')}>
    {!back && <img src={'./art/'+role+'.webp'} alt="" draggable={false}/>}
    <span className="inset"/>
    <span className="inset inset-2"/>
    {[0,1,2,3].map(i=><svg key={i} className={'orn corner'+i} viewBox="0 0 40 40" aria-hidden>
      <path d="M1 39V14L14 1H39M5 32V17L17 5H32M1 23L23 1M1 5H5V1" stroke="currentColor" fill="none" strokeWidth=".9"/>
      <path d="M8 8 15 5 11 11 5 15ZM2 2H7L2 7Z" fill="currentColor"/>
    </svg>)}
    {back?<div className="secret"><Spade fill="currentColor"/><b>М</b></div>:<>
      <span className="card-suit"><Suit fill="currentColor"/></span>
      <span className="card-title">
        <span className="stamp"><i/><span><Glyph strokeWidth={1.7}/></span><i/></span>
        <b className={name.length>11?'long':''}>{name}</b>
        <span className="card-diamonds">◆</span>
      </span>
    </>}
  </span>
}

export function DeckFan({ open }:{open:(r:Role)=>void}) {
  return <div className="fan" aria-label="Карты ролей">
    {(['detective','doctor','mafia'] as Role[]).map(role=><button key={role} className={'fan-card fan-'+role} aria-label={'О роли «'+ROLE_INFO[role].name+'»'} onClick={()=>open(role)}>
      <Card role={role}/>
    </button>)}
  </div>
}

export function Library({initial}:{initial:Role | null}){
  const [role,setRole] = useState<Role | null>(initial)
  function next(n:number) { setRole(ROLES[(ROLES.indexOf(role!)+n+ROLES.length)%ROLES.length]) }
  return role ? <div className="study">
    <div className="card-switch">
      <button type="button" className="icon-btn" onClick={()=>next(-1)} aria-label="Предыдущая карта"><ChevronLeft/></button>
      <div className="show-card" key={role}><Card role={role}/></div>
      <button type="button" className="icon-btn" onClick={()=>next(1)} aria-label="Следующая карта"><ChevronRight/></button>
    </div>
    <strong>{teamName[ROLE_INFO[role].team]}</strong>
    <p>{ROLE_INFO[role].description}</p>
    <button className="btn secondary" onClick={()=>setRole(null)}>Все карты</button>
  </div>:<div className="library">{ROLES.map(r=><button key={r} onClick={()=>setRole(r)}><Card role={r}/></button>)}</div>
}

export function Rules({open}:{open:()=>void}){
  return <div className="rules">
    <p>За столом от 4 до 16 игроков. Создатель комнаты приглашает друзей по ссылке или коду и может занять свободные места ботами. Ведущего заменяет игра.</p>
    <h3>Кто победит?</h3>
    <p>Мирным нужно вычислить всю мафию и маньяка. Мафия побеждает, когда маньяка нет, а её участников столько же, сколько мирных, или больше. Маньяку нужно остаться одному или с одним соперником.</p>
    <h3>Ночь</h3>
    <p>В начале партии откройте свою карту. Ночью выберите игрока в списке, если у вашей роли есть действие. Мафия договаривается в отдельном чате. До конца таймера выбор можно изменить.</p>
    <h3>Утро и обсуждение</h3>
    <p>Утром город узнаёт, кто выбыл. Комиссар получает результат проверки лично. Обсудите подозрения в общем чате. Выбывшие могут наблюдать до конца игры и общаться в своём чате, если он включён.</p>
    <p>Нажмите @ или имя автора, чтобы упомянуть игрока. Во время обсуждения боты чаще голосуют против тех, кого упомянули в общем чате. Они учитывают даже упоминания в защиту игрока. Повторы от одного автора не усиливают подозрение.</p>
    <p>Нажмите на смайлик рядом со временем сообщения, чтобы выбрать реакцию. Её увидят участники этого чата. Нажмите на свою реакцию ещё раз, чтобы убрать её.</p>
    <h3>Голосование</h3>
    <p>Выберите подозреваемого. Из города уходит игрок с наибольшим числом голосов. Воздержавшиеся не влияют на результат. При ничьей можно провести второй тур среди лидеров. Если равенство осталось, никто не выбывает.</p>
    <p>После последнего слова город снова засыпает. Три круга подряд без выбываний заканчиваются ничьей.</p>
    <h3>За столом</h3>
    <p>Создатель задаёт время этапов, состав колоды и правила голосования, ставит игру на паузу и завершает этапы досрочно. Его вкладка должна оставаться открытой. Если связь пропала, обновите ту же вкладку.</p>
    <button className="btn secondary" onClick={open}>Посмотреть карты ролей</button>
  </div>
}
