// Itty Sockets carries discovery and point-to-point encrypted packets. Its
// public wire format for a direct message is "\x1f" + recipient UID + "\x1f"
// + JSON. The recipient receives {uid, date, message} from the service.
const VERSION = 'clocktower-relay-1';
const HOST_ALIAS = 'storyteller';
const CHUNK = 40 * 1024;
const MAX_MESSAGE = 2 * 1024 * 1024;
const MAX_QUEUE = 4 * MAX_MESSAGE;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal:true});
const subtle = () => globalThis.crypto.subtle;
const ecdh = {name:'ECDH',namedCurve:'P-256'};
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const validKey = raw => typeof raw === 'string' && /^[A-Za-z0-9_-]{87}$/.test(raw);
const errorOf = (type,message) => Object.assign(new Error(message),{type});

function base64(bytes) {
  const data = new Uint8Array(bytes);
  let raw = '';
  for (let offset=0; offset<data.length; offset+=8192) {
    raw += String.fromCharCode(...data.subarray(offset,offset+8192));
  }
  return btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function bytes(value) {
  return Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
}
async function ephemeral() {
  const pair = await subtle().generateKey(ecdh,false,['deriveBits']);
  return {privateKey:pair.privateKey, raw:base64(await subtle().exportKey('raw',pair.publicKey))};
}
async function keysFor(privateKey,remoteRaw,transcript,host) {
  const peerKey = await subtle().importKey('raw',bytes(remoteRaw),ecdh,false,[]);
  const bits = await subtle().deriveBits({name:'ECDH',public:peerKey},privateKey,256);
  const secret = await subtle().importKey('raw',bits,'HKDF',false,['deriveKey']);
  const salt = await subtle().digest('SHA-256',encoder.encode(JSON.stringify(transcript)));
  function derive(direction,usage) {
    return subtle().deriveKey({name:'HKDF',hash:'SHA-256',salt,info:encoder.encode(VERSION+'/'+direction)},
      secret,{name:'AES-GCM',length:256},false,[usage]);
  }
  const [sending,receiving] = await Promise.all([
    derive(host?'host-to-guest':'guest-to-host','encrypt'),derive(host?'guest-to-host':'host-to-guest','decrypt')
  ]);
  return {sending,receiving,binding:base64(salt)};
}
function cipherParams(counter,last,goodbye,binding) {
  // The keys are direction-specific and are replaced on every connection.
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4,BigInt(counter));
  return {name:'AES-GCM',iv,additionalData:encoder.encode(JSON.stringify([VERSION,binding,counter,last,goodbye]))};
}

class Events {
  constructor() { this.events = new Map(); }
  on(event,callback) {
    if (!this.events.has(event)) this.events.set(event,new Set());
    this.events.get(event).add(callback);
    return this;
  }
  emit(event,...args) {
    for (const callback of this.events.get(event) || []) callback(...args);
  }
}

class Channel extends Events {
  constructor(owner,peer,cid) {
    super();
    this.owner=owner; this.peer=peer; this.cid=cid;
    this.open=false; this.closed=false; this.binding='';
    this.outgoing=Promise.resolve(); this.incoming=Promise.resolve();
    this.sendSeq=0; this.receiveSeq=0; this.queuedBytes=0; this.queuedFrames=0;
    this.parts=[]; this.size=0;
    this.timer=setTimeout(()=>this.fail('peer-unavailable','The table did not answer the relay handshake.'),18000);
  }
  ready(keys) {
    if (this.closed) return false;
    this.keys=keys; this.binding=keys.binding;
    clearTimeout(this.timer);
    this.open=true;
    return true;
  }
  send(value) {
    if (!this.open) throw new Error('The table connection is closed.');
    const data=encoder.encode(JSON.stringify(value));
    if (data.length>MAX_MESSAGE || data.length+this.queuedBytes>MAX_QUEUE) {
      throw new Error('This table update exceeds the relay message limit.');
    }
    this.queue(data,false);
  }
  queue(data,goodbye) {
    this.queuedBytes+=data.length;
    this.outgoing=this.outgoing.then(async()=>{
      if (this.closed) return;
      for (let offset=0; offset<data.length || (offset===0 && goodbye); offset+=CHUNK) {
        const last=offset+CHUNK>=data.length;
        const seq=++this.sendSeq;
        const sealed=await subtle().encrypt(cipherParams(seq,last,goodbye,this.binding),
          this.keys.sending,data.subarray(offset,offset+CHUNK));
        if (this.closed) return;
        await this.owner.packet(this.remoteUid,{op:'frame',cid:this.cid,seq,last,goodbye,body:base64(sealed)});
      }
      if (goodbye) this.finish();
    }).catch(()=>this.fail('network','The encrypted relay connection was interrupted.'))
      .finally(()=>{this.queuedBytes-=data.length;});
  }
  receive(packet) {
    if (!this.open || !Number.isSafeInteger(packet.seq) || packet.seq<1 ||
        typeof packet.last!=='boolean' || typeof packet.goodbye!=='boolean' || typeof packet.body!=='string' ||
        packet.body.length>Math.ceil((CHUNK+16)*4/3) || !/^[A-Za-z0-9_-]+$/.test(packet.body)) return;
    if (++this.queuedFrames>256) {this.finish();return;}
    this.incoming=this.incoming.then(async()=>{
      if (!this.open || packet.seq!==this.receiveSeq+1) return;
      let plain;
      try {
        plain=new Uint8Array(await subtle().decrypt(cipherParams(packet.seq,packet.last,packet.goodbye,this.binding),
          this.keys.receiving,bytes(packet.body)));
      } catch { return; }
      if (this.closed) return;
      this.receiveSeq=packet.seq;
      if (packet.goodbye) { this.finish(); return; }
      this.size+=plain.length;
      if (this.size>MAX_MESSAGE || this.parts.length>=Math.ceil(MAX_MESSAGE/CHUNK)) {this.finish();return;}
      this.parts.push(plain);
      if (!packet.last) return;
      const all=new Uint8Array(this.size);
      let at=0;
      for (const part of this.parts) {all.set(part,at);at+=part.length;}
      this.parts=[];this.size=0;
      let value;
      try {value=JSON.parse(decoder.decode(all));} catch {return;}
      this.emit('data',value);
    }).catch(()=>this.finish()).finally(()=>{this.queuedFrames--;});
  }
  fail(type,message) {
    if(this.closed)return;
    this.emit('error',errorOf(type,message));
    this.finish();
  }
  close() {
    if (this.closed || this.closing) return;
    this.closing=true;
    if (this.open && this.owner.socket?.readyState===1) {
      this.open=false;
      this.queue(new Uint8Array(),true);
      this.timer=setTimeout(()=>this.finish(),1000);
    } else this.finish();
  }
  finish() {
    if (this.closed) return;
    this.open=false;this.closed=true;this.keys=null;this.secret=null;
    clearTimeout(this.timer);
    this.parts=[];this.size=0;
    this.owner.forget(this);
    this.emit('close');this.events.clear();
  }
}

// Only public ECDH keys, routing identifiers and framing are visible to the
// service. transport.js signs and verifies ch.binding before the first seat RPC.
export class RelayPeer extends Events {
  constructor(id,options={}) {
    super();
    this.host=options.host ?? !!id;
    this.id=id || 'guest-'+crypto.randomUUID();
    this.WebSocket=options.WebSocket || globalThis.WebSocket;
    this.channels=new Map();
    this.open=false;this.destroyed=false;this.disconnected=false;
    if (this.host) this.dial(this.id);
    else queueMicrotask(()=>{if(!this.destroyed){this.open=true;this.emit('open',this.id);}});
  }
  forget(ch) {
    if (this.channels.get(ch.cid)===ch) this.channels.delete(ch.cid);
  }
  connect(target) {
    if (this.host || this.destroyed || this.guest || !validId(target)) throw new Error('Invalid relay destination.');
    const ch=new Channel(this,target,crypto.randomUUID());
    this.guest=ch;
    this.channels.set(ch.cid,ch);
    this.dial(target);
    return ch;
  }
  async packet(uid,values) {
    const ws=this.socket;
    if (!validId(uid) || ws?.readyState!==1) throw new Error('The relay is unavailable.');
    // All guest channels share the host's socket. Reserve a send slot across
    // those channels to stay below the service's 500 messages per 10 seconds.
    const now=Date.now();
    const slot=Math.max(now,this.nextPacketAt || 0);
    this.nextPacketAt=slot+26;
    if (slot>now) await new Promise(resolve=>setTimeout(resolve,slot-now));
    if (this.socket!==ws || ws.readyState!==1 || ws.bufferedAmount>MAX_QUEUE) {
      throw new Error('The relay connection was interrupted.');
    }
    ws.send('\x1f'+uid+'\x1f'+JSON.stringify({v:VERSION,...values}));
  }
  dial(target) {
    if (this.destroyed) return;
    this.target=target;
    const url=new URL('wss://itty.ws/c/'+encodeURIComponent(target));
    url.search=new URLSearchParams({announce:'1',list:'1',alias:this.host?HOST_ALIAS:'player'}).toString();
    const ws=new this.WebSocket(url.href);
    this.socket=ws;
    this.nextPacketAt=0;
    this.uid=null;this.disconnected=false;
    const deadline=setTimeout(()=>failed('network','The relay did not answer.'),14000);
    let dead=false;
    const failed=(type,message)=>{
      if (dead || this.socket!==ws) return;
      dead=true;clearTimeout(deadline);
      this.socket=null;this.open=false;this.disconnected=true;
      ws.onclose=ws.onerror=ws.onmessage=null;try{ws.close();}catch{}
      this.emit('error',errorOf(type,message));
      for (const ch of [...this.channels.values()]) ch.finish();
      if (!this.destroyed) this.emit('disconnected');
    };
    ws.onerror=()=>failed('network','The browser could not reach the relay.');
    ws.onclose=()=>failed('network','The relay connection closed.');
    ws.onmessage=event=>{
      if (this.socket!==ws || typeof event.data!=='string' || event.data.length>100000) return;
      let envelope;
      try{envelope=JSON.parse(event.data);}catch{return;}
      if (!envelope || typeof envelope!=='object') return;
      if (envelope.type==='error') {failed('network','The relay could not deliver this connection.');return;}
      if (!validId(envelope.uid)) return;
      if (envelope.type==='join' && envelope.self===true && !this.uid) {
        clearTimeout(deadline);
        this.uid=envelope.uid;
        const otherHosts=Array.isArray(envelope.users)
          ? envelope.users.filter(p=>p && p.uid!==this.uid && p.alias===HOST_ALIAS && validId(p.uid)) : [];
        if (this.host) {
          if (otherHosts.length) {failed('unavailable-id','This table address is in use.');return;}
          this.open=true;this.emit('open',this.id);
        } else {
          if (otherHosts.length!==1) {failed('peer-unavailable','The Storyteller is offline.');return;}
          this.knock(otherHosts[0].uid).catch(()=>failed('network','The relay handshake failed.'));
        }
        return;
      }
      if (envelope.type==='leave') {
        for(const ch of [...this.channels.values()]) if(ch.remoteUid===envelope.uid) ch.finish();
        return;
      }
      if (envelope.type || !this.uid) return;
      const p=envelope.message;
      if (!p || p.v!==VERSION || typeof p.cid!=='string' || !/^[\da-f-]{36}$/.test(p.cid)) return;
      if (p.op==='knock' && this.host) {this.welcome(p,envelope.uid).catch(()=>{});return;}
      const ch=this.channels.get(p.cid);
      if (!ch || ch.remoteUid!==envelope.uid) return;
      if (p.op==='welcome' && !this.host) {this.accept(ch,p).catch(()=>ch.fail('network','The table handshake was invalid.'));return;}
      if (p.op==='frame') ch.receive(p);
    };
    this.cancelSocket=()=>{
      dead=true;clearTimeout(deadline);ws.onerror=ws.onclose=ws.onmessage=null;
      try{ws.close();}catch{}
    };
  }
  async knock(hostUid) {
    const ch=this.guest;
    if (!ch || ch.closed) return;
    ch.remoteUid=hostUid;
    ch.secret=await ephemeral();
    if (!ch.closed) await this.packet(hostUid,{op:'knock',cid:ch.cid,guest:this.id,pub:ch.secret.raw});
  }
  async welcome(p,uid) {
    if(!validId(p.guest) || !validKey(p.pub) || this.channels.has(p.cid) || this.channels.size>=32) return;
    // One active channel per remote socket. A reconnect obtains a new UID.
    for (const current of this.channels.values()) if (current.remoteUid===uid) return;
    const ch=new Channel(this,p.guest,p.cid);
    ch.remoteUid=uid;this.channels.set(ch.cid,ch);
    try {
      const key=await ephemeral();
      const keys=await keysFor(key.privateKey,p.pub,[VERSION,this.id,p.guest,this.uid,uid,p.cid,p.pub,key.raw],true);
      if (!ch.ready(keys)) return;
      await this.packet(uid,{op:'welcome',cid:ch.cid,pub:key.raw});
      if (ch.closed) return;
      this.emit('connection',ch);
      ch.emit('open');
    } catch {ch.finish();}
  }
  async accept(ch,p) {
    if (ch.open || ch.closed || ch.checking || !ch.secret || !validKey(p.pub)) return;
    ch.checking=true;
    const keys=await keysFor(ch.secret.privateKey,p.pub,
      [VERSION,this.target,this.id,ch.remoteUid,this.uid,ch.cid,ch.secret.raw,p.pub],false);
    ch.secret=null;
    if (ch.ready(keys)) ch.emit('open');
  }
  disconnect() {
    if(this.destroyed || this.disconnected) return;
    this.cancelSocket?.();this.socket=null;this.open=false;this.disconnected=true;
    for(const ch of [...this.channels.values()]) ch.finish();
    this.emit('disconnected');
  }
  reconnect() {
    if(!this.destroyed && this.disconnected && this.host) this.dial(this.id);
  }
  destroy() {
    if(this.destroyed) return;
    this.destroyed=true;this.open=false;this.disconnected=true;
    this.cancelSocket?.();this.socket=null;
    for(const ch of [...this.channels.values()]) ch.finish();
    this.emit('close');this.events.clear();
  }
}
