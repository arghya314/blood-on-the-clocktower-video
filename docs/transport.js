import {applyAction, chatRoomOf, createRoom, getView, joinRoom, settleRecall, GameError} from './game.mjs';
import {iceConfiguration} from './ice.js';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const isRoomCode = value => typeof value==='string' && /^(?:[A-Z2-9]{6}|1[A-HJ-NP-Z2-9]{5})$/.test(value);
const tokenPattern = /^[a-f0-9]{64}$/;
const noncePattern = /^[a-zA-Z0-9_-]{16,96}$/;
const encoder = new TextEncoder();
const PROTOCOL = 'blood-on-the-clocktower-v1';
const connectionMessages = {
  'host-offline': 'The connection service could not find this table. Ask the Storyteller to reopen the original table, keep its tab open, and copy its invite again.',
  'signaling-offline': 'This browser could not reach the PeerJS connection service. Check your internet connection, then try again. Switching Wi-Fi or using a personal hotspot may help.',
  'direct-connection': 'The browsers could not open a direct connection. Ask the Storyteller to enable live code joins via relay, then select “Join through free relay” with the same room code. You can also switch between Wi-Fi and a personal hotspot, or configure TURN in Connection settings.',
  'relay-offline': 'The room relay could not connect. Check your internet connection and ask the Storyteller to keep the table open.',
  'host-unresponsive': 'The connection opened, but the Storyteller’s tab did not answer. Ask them to bring the original table back to the foreground and try again.',
  'session-interrupted': 'The table connection was interrupted. Bring the Storyteller’s tab to the foreground and reconnect. Check the table before repeating your last action.'
};
function connectionError(reason) {
  const error = new TableError(503,connectionMessages[reason]);
  error.reason = reason;
  return error;
}
class TableError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function fail(status, message) { throw new TableError(status, message); }
function response(status, body) {
  return Response.json(body, {status, headers: {'Cache-Control':'no-store'}});
}
function publicError(error) {
  return error instanceof TableError || error instanceof GameError
    ? {status:error.status, error:error.message}
    : {status:503,error:'The room connection failed. Please try again.'};
}
function base64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function from64(text) {
  return Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
}
const nonce = () => base64(crypto.getRandomValues(new Uint8Array(24)));
const code = relay => (relay?'1':'')+Array.from(crypto.getRandomValues(new Uint8Array(relay?5:6)), n=>alphabet[n%32]).join('');
const digest = async bytes => base64(await crypto.subtle.digest('SHA-256',bytes));
const algorithm = {name:'ECDSA',namedCurve:'P-256'};
const signature = {name:'ECDSA',hash:'SHA-256'};
function withTimeout(promise, ms, message, cleanup) {
  let timer;
  const timeout = new Promise((_,reject)=>{
    timer = setTimeout(()=>{
      const error = typeof message === 'function' ? message() : new TableError(503,message);
      reject(error); cleanup?.(error);
    },ms);
  });
  return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
}
// Dependency injection lets independent browser instances share a test signaling network.
export function createTableTransport(runtime = globalThis) {
  const location = runtime.location?.href ?? 'https://localhost/';
  const base = new URL('./',location);
  const ns = 'blood-on-the-clocktower.p2p.v1:' + base.pathname + ':';
  const here = new URL(location);
  const invitedCode = (here.searchParams.get('room') || '').toUpperCase();
  const invitedKey = new URLSearchParams(here.hash.slice(1)).get('key');
  const memories = new Map(), hosts = new Map(), guests = new Map();
  const starting = new Map(), cooldowns = new Map(), joinTickets = new Map(), seatRoutes = new Map();
  const reloaded = runtime.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'reload';
  if (!reloaded) {
    // A new or duplicated tab can inherit its opener's sessionStorage.
    // Drop copied pending-admission capabilities before this tab can be reloaded.
    try {
      const tabStorage = runtime.sessionStorage;
      for (let i=(tabStorage?.length || 0)-1; i>=0; i--) {
        const key=tabStorage.key(i);
        if (key?.startsWith(ns+'pending-join:')) tabStorage.removeItem(key);
      }
    } catch {}
  }
  let namespaceDigest;
  function saved(key) {
    try { return runtime.localStorage?.getItem(ns+key) ?? memories.get(key); }
    catch { return memories.get(key); }
  }
  function save(key,value,required = false) {
    try {
      if (!runtime.localStorage) throw Error();
      runtime.localStorage.setItem(ns+key,value);
    } catch { if (required) fail(507,'Allow this site to save data, or free some browser storage, before hosting.'); }
    memories.set(key,value);
  }
  function savedHost(c) {
    const data = saved('host:'+c);
    if (!data) return null;
    try { return JSON.parse(data); } catch { fail(500,'This browser’s saved table could not be read.'); }
  }
  const roomId = async c => {
    namespaceDigest ||= crypto.subtle.digest('SHA-256',encoder.encode(base.href)).then(bytes =>
      Array.from(new Uint8Array(bytes).slice(0,8),n=>n.toString(16).padStart(2,'0')).join(''));
    return 'botc1-'+(await namespaceDigest).slice(0,16)+'-'+c;
  };
  function inviteUrl(c) {
    const local=hosts.get(c)?.record || savedHost(c);
    if (local?.callOnlyTable) return '';
    const link = new URL(base);
    link.searchParams.set('room',c);
    const pin = saved('pin:'+c) || (c===invitedCode && invitedKey);
    if (c.startsWith('1') || local?.relayTable || (pin && saved('relay-invite:'+c)===pin)) link.searchParams.set('relay','1');
    if (pin) link.hash = 'key='+encodeURIComponent(pin);
    return link.href;
  }
  async function makePeer(id,relay=false,host=false) {
    let peer;
    if (relay) {
      try {
        const Peer = runtime.RelayPeer || (await import('./relay-socket.js')).RelayPeer;
        peer = new Peer(id,{host});
      } catch { throw connectionError('relay-offline'); }
    } else {
      const Peer = runtime.Peer;
      if (!Peer) fail(503,'The peer connection library could not load. Reload this page.');
      try { peer = new Peer(id,{debug:0,config:iceConfiguration()}); }
      catch { fail(503,'WebRTC is unavailable in this browser. Open the HTTPS page in a current browser.'); }
    }
    const unavailable = () => connectionError(relay?'relay-offline':'signaling-offline');
    const ready = new Promise((resolve,reject)=>{
      peer.on('open',()=>resolve(peer));
      peer.on('error',error=>{
        if (error?.type === 'unavailable-id') reject(new TableError(409,'This room address is already in use.'));
        else reject(unavailable());
      });
    });
    return withTimeout(ready,15000,unavailable,()=>peer.destroy())
      .catch(error=>{peer.destroy();throw error;});
  }
  async function identity() {
    const pair = await crypto.subtle.generateKey(algorithm,true,['sign','verify']);
    const raw = await crypto.subtle.exportKey('raw',pair.publicKey);
    return {key:await crypto.subtle.exportKey('jwk',pair.privateKey),pub:base64(raw),pin:await digest(raw)};
  }
  function challenge(c,remote,challengeNonce,pub,ch,relay) {
    const fields=[PROTOCOL,base.href,c,remote,challengeNonce,pub];
    if (relay) {
      // Authenticate the actual ECDH session. Never accept a binding supplied
      // in a peer message, or a signature from an unrelated direct channel.
      if (!/^[a-zA-Z0-9_-]{32,128}$/.test(ch.binding || '')) fail(409,'The relay channel could not be verified.');
      fields.push('encrypted-ws-v1',ch.binding);
    }
    return encoder.encode(JSON.stringify(fields));
  }

  function monitorSignaling(peer,onClose,relay=false) {
    let retry, hiddenAt = 0;
    function reconnect() {
      clearTimeout(retry);
      if (peer.destroyed || !peer.disconnected) return;
      try { peer.reconnect(); } catch { /* A later attempt can recover signaling. */ }
      if (peer.disconnected) retry = setTimeout(reconnect,4000);
    }
    function scheduleReconnect() {
      clearTimeout(retry);
      retry = setTimeout(reconnect,900);
    }
    function resumeSignaling() {
      if (peer.destroyed) return;
      // A suspended device may wake up with an apparently open, stale socket.
      // PeerJS disconnects signaling separately from established game data channels.
      if (!relay && peer.open && !peer.disconnected) peer.disconnect();
      if (peer.disconnected) reconnect();
    }
    function onVisibility() {
      if (runtime.document?.hidden) hiddenAt = Date.now();
      else if (hiddenAt) {
        if (Date.now()-hiddenAt > 30000) resumeSignaling();
        else if (peer.disconnected) reconnect();
        hiddenAt = 0;
      }
    }
    function onPageShow(event) { if (event.persisted) resumeSignaling(); }
    runtime.addEventListener?.('online',resumeSignaling);
    runtime.addEventListener?.('pageshow',onPageShow);
    runtime.document?.addEventListener?.('visibilitychange',onVisibility);
    peer.on('disconnected',scheduleReconnect);
    peer.on('open',()=>clearTimeout(retry));
    peer.on('close',()=>{
      clearTimeout(retry);
      runtime.removeEventListener?.('online',resumeSignaling);
      runtime.removeEventListener?.('pageshow',onPageShow);
      runtime.document?.removeEventListener?.('visibilitychange',onVisibility);
      onClose();
    });
  }
  // Access follows authenticated game-room membership, independently of the
  // public roster UI. Manual seats have no browser credential or publisher.
  function mediaGroups(room) {
    const groups=new Map([['town',{name:'Town Square',members:[]}]]);
    for (const chat of room.chatRooms || []) groups.set(chat.id,{name:chat.name,members:[]});
    for (const seat of [room.host,...room.players]) {
      if (seat.callOnly) continue;
      groups.get(chatRoomOf(room,seat.id))?.members.push({id:seat.id,name:seat.name});
    }
    return groups;
  }
  function reconcileMedia(previous,next,reset=false) {
    const updated={};
    if (!next.callOnlyTable) {
      const before=previous ? mediaGroups(previous.room) : new Map();
      for (const [id,group] of mediaGroups(next.room)) {
        const staying=new Set(group.members.map(member=>member.id));
        const departed=before.get(id)?.members.some(member=>!staying.has(member.id));
        const existing=previous?.mediaSecrets?.[id];
        updated[id]=!reset && !departed && typeof existing==='string' && /^[A-Za-z0-9_-]{43}$/.test(existing)
          ? existing : base64(crypto.getRandomValues(new Uint8Array(32)));
      }
    }
    next.mediaSecrets=updated;
  }
  function recordView(record,token) {
    const view = getView(record.room,token);
    if (record.callOnlyTable && view.me.isHost) view.callOnlyTable = true;
    if (record.relayTable) view.relayTable = true;
    view.mediaAccess=null;
    if (!record.callOnlyTable) {
      const observer=!!(view.me.isHost && view.me.monitorRoomId);
      const roomId=observer ? view.me.monitorRoomId : view.me.roomId;
      const group=mediaGroups(record.room).get(roomId);
      const secret=record.mediaSecrets?.[roomId];
      if (group && secret && (observer || group.members.some(member=>member.id===view.me.id))) {
        view.mediaAccess={roomId,roomName:group.name,secret,participants:group.members,observer};
      }
    }
    return view;
  }
  function activate(c,record,peer,privateKey,release,primaryRelay,standby) {
    const host = {record,channels:new Set()};
    const endpoints = new Map(), connecting = new Map(), lastAttempt = new Map();
    let upgrade, recallTimer, scheduledDeadline;
    hosts.set(c,host);
    function closeHost() {
      if (hosts.get(c)!==host) return;
      hosts.delete(c);
      clearTimeout(recallTimer);
      for (const ch of host.channels) ch.close();
      for (const endpoint of endpoints.values()) endpoint.destroy();
      release();
    }
    runtime.addEventListener?.('pagehide',closeHost,{once:true});
    function scheduleRecall() {
      const deadline=host.record.room.recall?.deadline;
      if (scheduledDeadline===deadline && recallTimer) return;
      clearTimeout(recallTimer);
      recallTimer=null;
      scheduledDeadline=deadline;
      if (!Number.isFinite(deadline)) return;
      function fireRecall() {
        recallTimer=null;
        if (hosts.get(c)!==host) return;
        try {host.settleDue();scheduleRecall();}
        catch {
          // A transient persistence failure must not silently consume a recall.
          recallTimer=setTimeout(fireRecall,5000);
          recallTimer.unref?.();
        }
      }
      recallTimer=setTimeout(fireRecall,Math.max(0,deadline-Date.now()));
      recallTimer.unref?.();
    }
    function commit(next,reset=false) {
      reconcileMedia(host.record,next,reset);
      save('host:'+c,JSON.stringify(next),true);
      host.record=next;
      scheduleRecall();
    }
    host.settleDue = () => {
      const current=host.record;
      if (!current.room.recall || Date.now()<current.room.recall.deadline) return;
      const next=structuredClone(current);
      if (settleRecall(next.room)) commit(next);
    };
    host.run = (op,body,token,localRequest,joinKey) => {
      host.settleDue();
      const old = host.record;
      if (old.callOnlyTable && op==='join') {
        fail(409,'This is a call-only table. Join your group call so the Storyteller can manage your seat.');
      }
      if (op==='join') {
        if (!noncePattern.test(joinKey || '')) fail(400,'Invalid join request.');
        const retryToken = old.joins[joinKey];
        if (retryToken && old.room.players.some(p=>p.token===retryToken)) {
          return {code:c,token:retryToken,view:recordView(old,retryToken)};
        }
        const next = structuredClone(old);
        const joined = joinRoom(next.room,{name:body?.name});
        next.joins[joinKey] = joined.token;
        commit(next);
        return {code:c,token:joined.token,view:recordView(next,joined.token)};
      }
      if (!tokenPattern.test(token||'')) fail(401,'Rejoin the table to continue.');
      const view = recordView(old,token);
      if (!localRequest && view.me.isHost) fail(403,'The Storyteller uses the browser hosting this table.');
      if (op==='get') return {view};
      if (op!=='action') fail(400,'Unknown table action.');
      const next = structuredClone(old);
      applyAction(next.room,token,body);
      if (body.type==='remove') {
        const seats = new Set(next.room.players.map(p=>p.token));
        for (const key of Object.keys(next.joins)) if (!seats.has(next.joins[key])) delete next.joins[key];
      }
      commit(next,body.type==='reset');
      return {view:recordView(next,token)};
    };
    function attach(endpoint,key,relay) {
      endpoints.set(relay,endpoint);
      monitorSignaling(endpoint,()=>{
        if (endpoints.get(relay)!==endpoint) return;
        endpoints.delete(relay);
        if (!endpoints.size) closeHost();
      },relay);
      endpoint.on('connection', ch=>{
        host.channels.add(ch);
        let proven = false, proving = false, seat = null, closed = false, lastPoll = null;
        const timer = setTimeout(()=>{ if (!seat) ch.close(); },30000);
        const cleanup = ()=>{
          if (closed) return;
          closed = true;clearTimeout(timer);host.channels.delete(ch);
        };
        ch.on('close',cleanup);
        ch.on('error',cleanup);
        ch.on('data',async msg=>{
          if (closed || !msg || typeof msg!=='object') return;
          try {
            if (msg.kind==='hello' && !proven && !proving && noncePattern.test(msg.nonce || '')) {
              proving = true;
              const proof = await crypto.subtle.sign(signature,key,challenge(c,ch.peer,msg.nonce,host.record.identity.pub,ch,relay));
              if (ch.open && !closed) {
                ch.send({kind:'proof',pub:host.record.identity.pub,sig:base64(proof)});
                proven=true;
              }
              return;
            }
            if (!proven || msg.kind!=='rpc' || !noncePattern.test(msg.id || '')) return;
            if (JSON.stringify(msg).length > 150000) fail(413,'The table request is too large.');
            if (seat && (msg.op==='join' || msg.token!==seat)) fail(403,'This connection already belongs to a different seat.');
            const data = host.run(msg.op,msg.body,msg.token,false,msg.joinKey);
            seat = msg.op==='join' ? data.token : msg.token;
            clearTimeout(timer);
            const reply={kind:'reply',id:msg.id,status:msg.op==='join'?201:200,body:data};
            if (relay && msg.op==='get' && msg.cacheView===true) {
              // Compare only this authenticated seat's visible information.
              // A private event elsewhere does not invalidate its cached view.
              // A timer's clock sample changes at each read even when its
              // deadline and every other visible field stay the same.
              const {recall}=data.view;
              if (recall) reply.serverNow=recall.serverNow;
              const visible=JSON.stringify(recall ? {...data.view,recall:{...recall,serverNow:0}} : data.view);
              if (lastPoll?.visible!==visible) lastPoll={visible,tag:nonce()};
              reply.viewTag=lastPoll.tag;
              if (msg.viewTag===lastPoll.tag) reply.body=null;
            }
            ch.send(reply);
          } catch (error) {
            const e = publicError(error);
            if (ch.open && msg.kind==='rpc') ch.send({kind:'reply',id:msg.id,status:e.status,body:{error:e.error}});
          }
        });
      });
    }
    // Upgrading a live table adds a transport without disturbing active seats.
    // Save the latest state after asynchronous connection setup to keep actions
    // performed during registration, including newly joined players.
    host.enableRelay = () => {
      if (endpoints.has(true)) return Promise.resolve();
      if (connecting.has(true)) return connecting.get(true).then(()=>host.enableRelay());
      if (upgrade) return upgrade;
      upgrade=(async()=>{
        const ident=host.record.identity || await identity();
        const key=await crypto.subtle.importKey('jwk',ident.key,algorithm,false,['sign']);
        const endpoint=await makePeer(await roomId(c),true,true);
        try {
          if (hosts.get(c)!==host) fail(409,'Reopen the table before enabling the relay.');
          const current=host.record;
          const next={...current,identity:ident,callOnlyTable:false,relayTable:true,relayOnly:!!(current.callOnlyTable || current.relayOnly)};
          save('pin:'+c,ident.pin,true);
          commit(next);
          attach(endpoint,key,true);
        } catch (error) {endpoint.destroy();throw error;}
      })().finally(()=>{upgrade=null;});
      return upgrade;
    };
    host.maintain = () => {
      if (!host.record.relayTable || host.record.relayOnly) return;
      for (const relay of [true,false]) {
        if (endpoints.has(relay) || connecting.has(relay) || (relay && upgrade)) continue;
        if (Date.now()-(lastAttempt.get(relay)||0)<15000) continue;
        lastAttempt.set(relay,Date.now());
        const attempt=(async()=>{
          const key=await crypto.subtle.importKey('jwk',host.record.identity.key,algorithm,false,['sign']);
          const endpoint=await makePeer(await roomId(c),relay,true);
          if (hosts.get(c)===host && !endpoints.has(relay)) attach(endpoint,key,relay);
          else endpoint.destroy();
        })().catch(()=>{}).finally(()=>connecting.delete(relay));
        connecting.set(relay,attempt);
      }
    };
    if (peer) attach(peer,privateKey,primaryRelay);
    if (standby) {
      const alternate=!primaryRelay;
      lastAttempt.set(alternate,Date.now());
      const attempt=standby.then(({endpoint})=>{
        if (hosts.get(c)===host && !endpoint.destroyed) attach(endpoint,privateKey,alternate);
        else endpoint.destroy();
      }).catch(()=>{}).finally(()=>connecting.delete(alternate));
      connecting.set(alternate,attempt);
    }
    scheduleRecall();
    host.maintain();
    return host;
  }

  async function startHost(c,record,isNew) {
    if (hosts.has(c)) return hosts.get(c);
    if (starting.has(c)) return starting.get(c);
    let release = ()=>{}, peer, standby;
    const locks = runtime.navigator?.locks;
    const task = (async()=>{
      if (locks) {
        let announce;
        const acquired = new Promise(resolve=>{announce=resolve;});
        const keep = new Promise(resolve=>{release=resolve;});
        locks.request(ns+'host:'+c,{ifAvailable:true},async lock=>{
          announce(!!lock);
          if (lock) await keep;
        }).catch(()=>announce(false));
        if (!await acquired) fail(409,'This table is already hosted in another tab. Return to that tab.');
      }
      try {
        // Re-read after acquiring the ownership lock, in case the previous tab just closed.
        if (!isNew) record = savedHost(c) || record;
        let key, primaryRelay=!!record.relayTable;
        if (!record.callOnlyTable) {
          key = await crypto.subtle.importKey('jwk',record.identity.key,algorithm,false,['sign']);
          const address=await roomId(c);
          if (record.relayTable && !record.relayOnly) {
            // Resume a dual-mode table on whichever route is available first.
            const attempts=[false,true].map(relay=>makePeer(address,relay,true).then(endpoint=>({endpoint,relay})));
            let first;
            try { first=await Promise.any(attempts); }
            catch (error) { throw error.errors?.[0] || error; }
            peer=first.endpoint;
            primaryRelay=first.relay;
            standby=attempts[primaryRelay ? 0 : 1];
          } else peer=await makePeer(address,primaryRelay,true);
        }
        // Migrate locally persisted games before projecting the first media view.
        // Existing valid keys survive a Storyteller refresh.
        const restored={...record};
        reconcileMedia(record,restored);
        if (isNew || JSON.stringify(record.mediaSecrets)!==JSON.stringify(restored.mediaSecrets)) {
          save('host:'+c,JSON.stringify(restored),true);
        }
        record=restored;
        if (!record.callOnlyTable) save('pin:'+c,record.identity.pin,true);
        return activate(c,record,peer,key,release,primaryRelay,standby);
      } catch (error) {
        peer?.destroy();
        standby?.then(({endpoint})=>endpoint.destroy()).catch(()=>{});
        release();
        throw error;
      }
    })();
    starting.set(c,task);
    try { return await task; } finally { starting.delete(c); }
  }

  function expectedPin(c,restoring) {
    const old = saved('pin:'+c);
    const link = c===invitedCode ? invitedKey : null;
    if (link && (!/^[a-zA-Z0-9_-]{43}$/.test(link) || (old && old!==link))) {
      fail(409,'This invite does not match the Storyteller previously saved for this code. Check the link with your friend.');
    }
    if (restoring && !old && !link) fail(409,'Open the original invite link to verify this table before restoring your seat.');
    return link || old;
  }
  async function openGuest(c,key,restoring,relay) {
    const pin = expectedPin(c,restoring);
    let peer,ch;
    const pending = new Map();
    const client = {dead:false};
    let lastPoll=null;
    let rejectReady;
    function close(error = connectionError('session-interrupted')) {
      if (client.dead) return;
      client.dead=true;
      if (error.status===503) cooldowns.set(key,{until:Date.now()+1500,error});
      for (const p of pending.values()) p.reject(error);
      pending.clear();
      rejectReady?.(error);
      try { ch?.close(); } catch {}
      try { peer?.destroy(); } catch {}
    }
    try {
      // An explicit random ID avoids an additional HTTP /id request to PeerServer.
      peer = await makePeer('guest-'+crypto.randomUUID(),relay,false);
      const target = await roomId(c);
      ch = peer.connect(target,{reliable:true,serialization:'binary'});
      const hello = nonce();
      const ready = new Promise((resolve,reject)=>{
        rejectReady = reject;
        let verified=false,checking=false;
        peer.on('error',error=>{
          if (error?.type==='peer-unavailable') close(connectionError('host-offline'));
          else if (!ch.open) close(connectionError(relay ? 'relay-offline' : (error?.type==='webrtc' ? 'direct-connection' : 'signaling-offline')));
        });
        ch.on('open',()=>{
          if (relay && !/^[a-zA-Z0-9_-]{32,128}$/.test(ch.binding || '')) {
            reject(new TableError(409,'The relay channel could not be verified.'));
            return;
          }
          ch.send({kind:'hello',nonce:hello});
        });
        ch.on('error',()=>close(connectionError(verified ? 'session-interrupted' : (relay?'relay-offline':'direct-connection'))));
        ch.on('close',()=>close(connectionError(verified ? 'session-interrupted' : (relay?'relay-offline':'direct-connection'))));
        ch.on('data',async msg=>{
          if (!msg || client.dead) return;
          if (!verified && msg.kind==='proof' && !checking) {
            checking=true;
            try {
              if (typeof msg.pub!=='string' || msg.pub.length!==87 || typeof msg.sig!=='string' || msg.sig.length!==86) throw Error();
              const pub = from64(msg.pub);
              const fingerprint = await digest(pub);
              if (pin && pin!==fingerprint) fail(409,'This peer is not the saved Storyteller. Check the invite with your friend.');
              const pubKey = await crypto.subtle.importKey('raw',pub,algorithm,false,['verify']);
              if (!await crypto.subtle.verify(signature,pubKey,from64(msg.sig),challenge(c,peer.id,hello,msg.pub,ch,relay))) throw Error();
              if (client.dead) return;
              const latestPin=expectedPin(c,restoring);
              if (latestPin && latestPin!==fingerprint) fail(409,'The Storyteller’s saved identity changed. Check your invite.');
              save('pin:'+c,fingerprint);
              verified=true;resolve();
            } catch (error) {reject(error instanceof TableError?error:new TableError(409,'Could not verify the Storyteller’s identity.'));}
            return;
          }
          if (!verified) return;
          if (msg.kind==='reply' && pending.has(msg.id)) {
            const p=pending.get(msg.id);
            pending.delete(msg.id);
            if (!Number.isInteger(msg.status) || msg.status<200 || msg.status>599) {
              p.reject(connectionError('session-interrupted'));
              return;
            }
            let body=msg.body;
            if (p.cacheView && msg.status===200 && noncePattern.test(msg.viewTag||'')) {
              if (body===null && p.previous?.tag===msg.viewTag) {
                body=p.previous.body;
                if (body.view.recall && Number.isFinite(msg.serverNow)) {
                  body={...body,view:{...body.view,recall:{...body.view.recall,serverNow:msg.serverNow}}};
                }
              }
              if (!body?.view) { p.reject(connectionError('session-interrupted')); return; }
              lastPoll={tag:msg.viewTag,body};
            }
            p.resolve({status:msg.status,body});
          }
        });
      });
      await withTimeout(ready,24000,()=>connectionError(ch.open ? 'host-unresponsive' : (relay?'relay-offline':'direct-connection')),close);
      cooldowns.delete(key);
      client.rpc = (op,body,token,joinKey) => {
        if (client.dead || !ch.open) throw connectionError('session-interrupted');
        const id = nonce();
        const wait = new Promise((resolve,reject)=>{
          const cacheView=relay && op==='get';
          pending.set(id,{resolve,reject,cacheView,previous:cacheView?lastPoll:null});
          const rpc={kind:'rpc',id,op,body,token,joinKey};
          if (cacheView) {rpc.cacheView=true;rpc.viewTag=lastPoll?.tag;}
          try {ch.send(rpc);}
          catch {close();}
        });
        return withTimeout(wait,14000,()=>connectionError('session-interrupted'),close).finally(()=>pending.delete(id));
      };
      return client;
    } catch (error) {close(error);throw error;}
  }
  async function guest(c,key,restoring,relay) {
    let attempt = guests.get(key);
    if (attempt) {
      const active = await attempt;
      if (!active.dead) return active;
      if (guests.get(key)===attempt) guests.delete(key);
      return guest(c,key,restoring,relay);
    }
    const cached = cooldowns.get(key);
    if (cached?.until > Date.now()) throw cached.error;
    attempt = (async()=>{
      try { return await openGuest(c,key,restoring,relay); }
      catch (error) {
        // The host can be registering its room after wake/reload. Retry only
        // discovery, before any application RPC or private bearer is sent.
        if (error.reason!=='host-offline') throw error;
        await new Promise(resolve=>setTimeout(resolve,900));
        return openGuest(c,key,restoring,relay);
      }
    })();
    guests.set(key,attempt);
    try {return await attempt;}
    catch (error) {if (guests.get(key)===attempt) guests.delete(key);throw error;}
  }
  function ticketKey(c,name) { return ns+'pending-join:'+c+':'+String(name).trim().toLowerCase(); }
  function joinId(c,name) {
    const key = ticketKey(c,name);
    let ticket = joinTickets.get(key);
    // Duplicating/opening a tab may copy sessionStorage. Only a real reload
    // resumes an unfinished join; a fresh tab starts with its own identity.
    if (!ticket && reloaded) {
      try { ticket = runtime.sessionStorage?.getItem(key); } catch {}
    }
    if (!noncePattern.test(ticket||'')) ticket=nonce();
    joinTickets.set(key,ticket);
    try { runtime.sessionStorage?.setItem(key,ticket); } catch {}
    return ticket;
  }
  function finishJoin(c,name) {
    const key = ticketKey(c,name);
    joinTickets.delete(key);
    try { runtime.sessionStorage?.removeItem(key); } catch {}
  }
  async function routeKey(c,token) {
    // Keep bearer secrets out of cross-tab storage keys.
    if (!seatRoutes.has(token)) seatRoutes.set(token,digest(encoder.encode(token)));
    return 'route:'+c+':'+await seatRoutes.get(token);
  }
  async function run(c,op,body,token,routeOverride) {
    if (op!=='join' && !tokenPattern.test(token||'')) fail(401,'Rejoin the table to continue.');
    const local = hosts.get(c)?.record || savedHost(c);
    if (op!=='join' && local && local.room.host.token===token) {
      if (!local.callOnlyTable) expectedPin(c,true);
      const host = await startHost(c,local,false);
      if (op==='action' && body?.type==='enableRelay') {
        await host.enableRelay();
        host.settleDue();
        return {status:200,body:{view:recordView(host.record,token)}};
      }
      host.maintain();
      const data = host.run(op,body,token,true);
      return {status:200,body:data};
    }
    if (local?.callOnlyTable && !(invitedCode===c && invitedKey)) {
      fail(409,'This is a call-only table. Join the group call and ask the Storyteller to add your seat.');
    }
    const joining = op==='join';
    const ticket = joining ? joinId(c,body?.name) : null;
    const explicit = typeof routeOverride==='boolean' ? routeOverride : joining && typeof body?.relayTable==='boolean' ? body.relayTable : undefined;
    const stored = !joining ? saved(await routeKey(c,token)) : null;
    const viaInvite = invitedCode===c && here.searchParams.get('relay')==='1';
    const relay = c.startsWith('1') || (explicit ?? (stored ? stored==='relay' : viaInvite));
    const prefix=c+':'+(relay?'relay:':'direct:');
    const key = prefix+(token || ticket);
    const client = await guest(c,key,!joining,relay);
    const result = await client.rpc(op,body,token,ticket);
    if (result.status<400 && result.body?.view) {
      const seatKey=await routeKey(c,joining ? result.body.token : token);
      const mode=relay?'relay':'direct';
      if (saved(seatKey)!==mode) save(seatKey,mode);
      if (result.body.view.relayTable && saved('relay-invite:'+c)!==saved('pin:'+c)) save('relay-invite:'+c,saved('pin:'+c));
    }
    if (joining && result.status===201) {
      finishJoin(c,body?.name);
      guests.set(prefix+result.body.token,Promise.resolve(client));
      guests.delete(key);
    }
    return result;
  }
  async function tableFetch(path,options={}) {
    try {
      const url=new URL(path,base);
      if (url.origin!==base.origin) fail(404,'Unknown table endpoint.');
      const method=(options.method||'GET').toUpperCase();
      let body;
      if (method==='POST') {
        if (typeof options.body!=='string' || options.body.length>50000) fail(400,'Send a JSON table request.');
        try {body=JSON.parse(options.body);} catch {fail(400,'Invalid table request.');}
        if (!body || Array.isArray(body) || typeof body!=='object') fail(400,'Invalid table request.');
      }
      if (url.pathname==='/api/rooms' && method==='POST') {
        const callOnlyTable=body.callOnlyTable===true;
        const relayTable=body.relayTable!==false && !callOnlyTable;
        const ident=callOnlyTable ? null : await identity();
        for (let i=0;i<6;i++) {
          const c=code(relayTable);
          if (saved('host:'+c) || saved('pin:'+c)) continue;
          const {room,token}=createRoom({code:c,name:body.name,title:body.title,discordUrl:body.discordUrl});
          const record={room,identity:ident,joins:{},callOnlyTable,relayTable,relayOnly:relayTable};
          let host;
          try {host=await startHost(c,record,true);}
          catch (error) {if (error.status===409) continue;throw error;}
          return response(201,{code:c,token,view:recordView(host.record,token)});
        }
        fail(503,'Could not reserve a room code. Try again.');
      }
      const match=/^\/api\/rooms\/([a-zA-Z0-9]{6})(?:\/(join|action))?$/.exec(url.pathname);
      if (!match || !isRoomCode(match[1].toUpperCase())) fail(404,'Unknown table endpoint.');
      const op=match[2]||'get';
      if (method!==(op==='get'?'GET':'POST')) fail(405,'Unsupported table method.');
      const token = /^Bearer (.+)$/i.exec(new Headers(options.headers).get('Authorization') || '')?.[1];
      const result=await run(match[1].toUpperCase(),op,body,token,options.relayTable);
      return response(result.status,result.body);
    } catch (error) {
      const e=publicError(error);
      return response(e.status,{error:e.error});
    }
  }
  return {tableFetch,inviteUrl};
}
export const {tableFetch,inviteUrl} = createTableTransport();
