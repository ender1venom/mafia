import type { Link } from './connections'

// One public WSS channel for discovery. Only ephemeral keys are broadcast.
// A host keeps its key across refreshes. Each guest generates a fresh key
// per dial and pins the first host key for the duration of that seat.
export interface RelayIdentity {
  hostKey?: string
  privateKey?: JsonWebKey
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const curve = { name: 'ECDH', namedCurve: 'P-256' }
const keyPattern = /^[A-Za-z0-9+/]{87}=$/
const chunkSize = 60_000

function base64(data: Uint8Array) {
  let s = ''
  for (let i = 0; i < data.length; i += 8192) {
    s += String.fromCharCode(...data.subarray(i, i + 8192))
  }
  return btoa(s)
}
const decode64 = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0))

async function keys(store?: RelayIdentity) {
  if (store?.privateKey && store.hostKey) {
    const secret = await crypto.subtle.importKey('jwk', store.privateKey, curve, false, ['deriveBits'])
    return { secret, pub: store.hostKey }
  }
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits'])
  const pub = base64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  if (store) {
    store.privateKey = await crypto.subtle.exportKey('jwk', pair.privateKey)
    store.hostKey = pub
  }
  return { secret: pair.privateKey, pub }
}

// Bind the key to this room and both server-issued connection IDs. Even a
// recorded handshake must not recreate a previous session on a new socket.
async function sessionKey(secret:CryptoKey, remote:string, code:string, host:string, guest:string) {
  const peer = await crypto.subtle.importKey('raw', decode64(remote), curve, false, [])
  const bits = await crypto.subtle.deriveBits({ name:'ECDH', public:peer }, secret, 256)
  const hkdf = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({
    name:'HKDF', hash:'SHA-256', salt:encoder.encode(code),
    info:encoder.encode('mafia-v1/' + host + '/' + guest),
  }, hkdf, {name:'AES-GCM', length:256}, false, ['encrypt', 'decrypt'])
}

async function seal(key:CryptoKey, label:string, value:unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    {name:'AES-GCM',iv,additionalData:encoder.encode(label)},key,encoder.encode(JSON.stringify(value)))
  return base64(iv) + base64(new Uint8Array(ciphertext))
}
async function unseal(key:CryptoKey, label:string, body:string) {
  const bytes = await crypto.subtle.decrypt({
    name:'AES-GCM',iv:decode64(body.slice(0,16)),additionalData:encoder.encode(label)
  },key,decode64(body.slice(16)))
  return JSON.parse(decoder.decode(bytes))
}

type Send = (data:unknown, uid?:string)=>void
interface Tunnel extends Link {
  receive(part:string,more:boolean):void
}

// Serialize asynchronous crypto in each direction. The sequence and sender
// are authenticated so dropping or reordering a delta forces a fresh snapshot.
function tunnel(key:CryptoKey, host:boolean, uid:string, send:Send, dispose:()=>void):Tunnel {
  let closed=false, received=Date.now(), out=0, incoming=0, partial=''
  let writing=Promise.resolve(), reading=Promise.resolve()
  const heartbeat=setInterval(()=>{
    if(Date.now()-received>65_000) link.close()
    else link.send('ping')
  },12_000)
  const link:Tunnel={
    viaRelay:true, onData:()=>{}, onClose:()=>{},
    close(){
      if(closed)return
      closed=true
      clearInterval(heartbeat)
      dispose()
      link.onClose()
    },
    send(value){
      if(closed)return
      writing=writing.then(async()=>{
        if(closed)return
        const body=await seal(key,(host?'h':'g')+out++, value)
        if(closed)return
        for(let at=0;at<body.length;at+=chunkSize){
          send({op:'data',part:body.slice(at,at+chunkSize),more:at+chunkSize<body.length},uid)
        }
      }).catch(link.close)
    },
    receive(part,more){
      if(closed)return
      if(partial.length+part.length>(host?16_384:720_000))return link.close()
      partial+=part
      if(more)return
      const body=partial
      partial=''
      reading=reading.then(async()=>{
        if(closed)return
        const data=await unseal(key,(host?'g':'h')+incoming++,body)
        if(closed)return
        received=Date.now()
        if(data!=='ping')link.onData(data)
      }).catch(link.close)
    }
  }
  return link
}

// https://ittysockets.com/docs/sending-messages — the public relay's direct
// message framing uses U+001F around the recipient uid, then the JSON payload.
// Stay below 500 messages per 10 s, including when many players rejoin at once.
function writer(ws:WebSocket){
  const queue:string[]=[]
  let timer:ReturnType<typeof setTimeout>|undefined
  let credit=32, last=Date.now()
  function flush(){
    timer=undefined
    if(ws.readyState!==WebSocket.OPEN)return
    const now=Date.now()
    credit=Math.min(32,credit+Math.max(0,now-last)/26)
    last=now
    while(queue.length&&credit>=1){
      ws.send(queue.shift()!)
      credit--
    }
    if(queue.length)timer=setTimeout(flush,30)
  }
  return (data:unknown,uid?:string)=>{
    if(ws.readyState!==WebSocket.OPEN)return
    if(queue.length>200||ws.bufferedAmount>3_000_000){ws.close();return}
    queue.push((uid?'\x1f'+uid+'\x1f':'')+JSON.stringify(data))
    if(!timer)flush()
  }
}

export function openRelay(code:string, identity:RelayIdentity, host:boolean,
  accept:(link:Link)=>void, available:(ready:boolean)=>void) {
  let stopped=false, socket:WebSocket|undefined
  let next:ReturnType<typeof setTimeout>|undefined
  let delay=1200
  const links=new Map<string,Tunnel>()
  function down(){
    if(stopped)return
    available(false)
    if(host){
      clearTimeout(next)
      next=setTimeout(start,delay)
      delay=Math.min(30_000,delay*2)
    }
  }
  async function start(){
    if(stopped)return
    try{
      const {secret,pub}=await keys(host?identity:undefined)
      const hash=await crypto.subtle.digest('SHA-256',encoder.encode('ender1venom/mafia/1/'+code))
      const room=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
      if(stopped)return
      const ws=socket=new WebSocket('wss://itty.ws/c/mafia-'+room+'?announce=true')
      const send=writer(ws)
      let self='', dialing=false
      const pending=new Set<string>()
      const greeting={op:'hello',key:pub}
      const watchdog=setTimeout(()=>{if(!self)ws.close()},8000)
      let knocks:ReturnType<typeof setInterval>|undefined
      function active(){return !stopped&&ws===socket&&ws.readyState===WebSocket.OPEN}
      function install(uid:string,key:CryptoKey){
        const link=tunnel(key,host,uid,send,()=>links.delete(uid))
        links.set(uid,link)
        accept(link)
      }
      async function receive(raw:string){
        if(!active()||typeof raw!=='string'||raw.length>102_400)return
        const {uid,message,type,self:own}=JSON.parse(raw)
        if(typeof uid!=='string'||!/^[\w-]{1,80}$/.test(uid))return
        if(own&&type==='join'&&!self){
          self=uid
          clearTimeout(watchdog)
          delay=1200
          available(true)
          if(!host){
            send(greeting)
            knocks=setInterval(()=>{if(!links.size)send(greeting)},2200)
          }
          return
        }
        if(!self||uid===self)return
        if(type==='leave'){links.get(uid)?.close();return}
        if(!message)return
        if(message.op==='data'){
          if(typeof message.part==='string'&&typeof message.more==='boolean')
            links.get(uid)?.receive(message.part,message.more)
          return
        }
        if(typeof message.key!=='string'||!keyPattern.test(message.key))return
        if(host&&message.op==='hello'){
          if(pending.has(uid)||links.has(uid)||pending.size+links.size>=24)return
          pending.add(uid)
          try{
            const key=await sessionKey(secret,message.key,code,self,uid)
            const proof=await seal(key,'welcome',true)
            if(!active())return
            install(uid,key)
            send({op:'welcome',key:pub,proof},uid)
          } finally {pending.delete(uid)}
        }else if(!host&&message.op==='welcome'&&!links.size&&!dialing){
          if(identity.hostKey&&identity.hostKey!==message.key)return
          if(typeof message.proof!=='string'||message.proof.length>160)return
          dialing=true
          try{
            const key=await sessionKey(secret,message.key,code,uid,self)
            if(!await unseal(key,'welcome',message.proof)||!active())return
            clearInterval(knocks)
            identity.hostKey=message.key
            install(uid,key)
          } finally {dialing=false}
        }
      }
      ws.onmessage=event=>{void receive(event.data).catch(()=>{/* Ignore malformed discovery packets */})}
      ws.onclose=()=>{
        clearTimeout(watchdog)
        clearInterval(knocks)
        if(ws!==socket)return
        for(const link of links.values())link.close()
        down()
      }
    }catch{down()}
  }
  if(typeof window!=='undefined'&&window.WebSocket&&globalThis.crypto?.subtle)void start()
  else queueMicrotask(()=>{if(!stopped)available(false)})
  return ()=>{
    stopped=true
    for(const link of links.values())link.close()
    socket?.close()
    clearTimeout(next)
  }
}
