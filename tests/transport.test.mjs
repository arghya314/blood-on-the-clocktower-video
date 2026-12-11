import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createTableTransport,isRoomCode} from '../docs/transport.js';

const base = 'https://example.github.io/blood-on-the-clocktower/';
function storage() {
  const data = new Map();
  return { getItem:k=>data.get(k) ?? null, setItem:(k,v)=>data.set(k,v), removeItem:k=>data.delete(k), key:i=>[...data.keys()][i], get length(){return data.size;}, data };
}

// Model an ordered WebRTC data channel. Messages cross an explicit clone boundary.
function network(options={}) {
  const peers = new Map(), packets=[];
  let next=0;
  class Channel extends EventEmitter {
    constructor(peer) {super();this.peer=peer;this.open=false;}
    send(payload) {
      if (!this.open) throw Error('closed');
      packets.push({to:this.peer,payload:structuredClone(payload)});
      const other=this.other, copy=structuredClone(payload);
      queueMicrotask(()=>{if (other.open) other.emit('data',copy);});
    }
    close() {
      for (const ch of [this,this.other]) {
        if (ch?.open) {ch.open=false;queueMicrotask(()=>ch.emit('close'));}
      }
    }
  }
  class Peer extends EventEmitter {
    constructor(id) {
      super();this.id=id || 'guest-'+(++next);this.channels=[];
      options.register?.(id);
      queueMicrotask(()=>{
        if (options.signalFailure) this.emit('error',{type:'server-error'});
        else if (peers.has(this.id)) this.emit('error',{type:'unavailable-id'});
        else {this.open=true;peers.set(this.id,this);this.emit('open',this.id);}
      });
    }
    connect(id) {
      const target=peers.get(id);
      const a=new Channel(id),b=new Channel(this.id);
      a.other=b;b.other=a;
      options.channels?.(a,b);
      if (options.connectFailure) {
        const type=options.connectFailure();
        if (type) { queueMicrotask(()=>this.emit('error',{type}));return a; }
      }
      if (!target) {queueMicrotask(()=>this.emit('error',{type:'peer-unavailable'}));return a;}
      this.channels.push(a);target.channels.push(b);
      queueMicrotask(()=>{
        target.emit('connection',b);
        a.open=true;b.open=true;
        a.emit('open');b.emit('open');
      });
      return a;
    }
    disconnect() {
      this.open=false;this.disconnected=true;peers.delete(this.id);this.emit('disconnected');
    }
    reconnect() {
      this.disconnected=false;this.open=true;peers.set(this.id,this);this.emit('open',this.id);
    }
    destroy() {
      if (this.destroyed) return;
      this.destroyed=true;
      if (peers.get(this.id)===this) peers.delete(this.id);
      for (const ch of this.channels) ch.close();
      this.emit('close');
    }
  }
  return {Peer,peers,packets};
}
function device(net,url=base,disk=storage(),tab=storage(),extra={}) {
  return {transport:createTableTransport({Peer:net.Peer,location:{href:url},localStorage:disk,sessionStorage:tab,...extra}),disk,tab};
}
async function call(t,path,body,token) {
  const result=await t.tableFetch(path, {method:body===undefined?'GET':'POST',
    headers:token?{Authorization:'Bearer '+token}:{},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:result.status,...await result.json()};
}
const mk = (d,name) => call(d.transport,'/api/rooms',{name,title:'Friends',relayTable:false});
const join = (d,c,name) => call(d.transport,'/api/rooms/'+c+'/join',{name});
const op = (d,s,action) => call(d.transport,'/api/rooms/'+s.code+(action?'/action':''),action,s.token);
const tick=()=>new Promise(r=>setImmediate(r));
function shutdown(net) {for(const peer of [...net.peers.values()]) peer.destroy();}

test('private views, concurrent play and restoring the host after reload',async t=>{
  const net=network(); t.after(()=>shutdown(net));
  const hd=device(net), h=await mk(hd,'Guide');
  assert.equal(h.status,201);
  const link=hd.transport.inviteUrl(h.code);
  assert.ok(link.startsWith(base+'?room='+h.code+'#key='));
  const pd=device(net,link), qd=device(net);
  const [p,q]=await Promise.all([join(pd,h.code,'One'),join(qd,h.code,'Two')]);
  assert.equal(p.status,201);assert.equal(q.status,201);
  assert.equal(pd.transport.inviteUrl(h.code),link);
  assert.equal((await op(hd,h)).view.players.length,2);
  await op(hd,h,{type:'assign',playerId:p.view.me.id,role:'Hidden Lamp',shownRole:'Green Light',notes:'only the host'});
  assert.equal((await op(pd,p)).view.me.role,'Green Light');
  const other=JSON.stringify((await op(qd,q)).view);
  assert.doesNotMatch(other,/Hidden Lamp|Green Light|only the host/);
  const guestPayloads=JSON.stringify(net.packets.filter(p=>p.to.startsWith('guest-')));
  assert.doesNotMatch(guestPayloads,/Hidden Lamp|only the host/);
  for (const data of [pd.disk,qd.disk]) {
    assert.ok(![...data.data.values()].some(s=>s.includes('Hidden Lamp')));
  }
  assert.equal((await op(qd,q,{type:'end',outcome:'Ended'})).status,403);
  const hostPeer=[...net.peers.values()].find(peer=>peer.id.startsWith('botc1-'));
  hostPeer.destroy();
  await tick();
  const reload=device(net,base,hd.disk);
  const restored=await op(reload,h);
  assert.equal(restored.status,200);
  assert.equal(restored.view.players.find(s=>s.id===p.view.me.id).notes,'only the host');
  const guestReload=device(net,base,pd.disk);
  assert.equal((await op(guestReload,p)).view.me.role,'Green Light');
  const freshTab=await join(device(net,link,pd.disk),h.code,'One');
  assert.equal(freshTab.status,409);
  assert.equal(freshTab.token,undefined);
  assert.ok(![...pd.tab.data.keys()].some(k=>k.includes('pending-join')));
});

test('invalid host fingerprint does not receive the saved bearer; missing host is retriable',async t=>{
  const net=network(); t.after(()=>shutdown(net));
  const host=device(net),h=await mk(host,'Keeper');
  const link=new URL(host.transport.inviteUrl(h.code));
  link.hash='key='+'A'.repeat(43);
  const wrong=device(net,link.href);
  const token='f'.repeat(64);
  const rejected=await op(wrong,{code:h.code,token});
  assert.equal(rejected.status,409);
  assert.ok(!JSON.stringify(net.packets).includes(token));
  const missing=await join(device(net),'WWW777','Ghost');
  assert.equal(missing.status,503);
  assert.match(missing.error,/reopen the original table.*copy its invite/i);
});

test('a guest loses table access when removed and cannot reuse their seat at another table',async t=>{
  const net=network(); t.after(()=>shutdown(net));
  const hd=device(net),h=await mk(hd,'Guide');
  const guest=device(net,hd.transport.inviteUrl(h.code)), player=await join(guest,h.code,'First');
  const otherHost=device(net), other=await mk(otherHost,'Other guide');
  const visitor=device(net,otherHost.transport.inviteUrl(other.code));
  assert.equal((await op(visitor,{code:other.code,token:player.token})).status,401);
  assert.equal((await op(hd,h,{type:'remove',playerId:player.view.me.id})).status,200);
  assert.equal((await op(guest,player)).status,401);
});

test('separates discovery and direct connection errors, and gives guest peers explicit IDs',async t=>{
  const ids=[];
  const options={register:id=>ids.push(id)};
  const net=network(options); t.after(()=>shutdown(net));
  const hd=device(net), h=await mk(hd,'Guide'), link=hd.transport.inviteUrl(h.code);
  options.signalFailure=true;
  const out=await join(device(net,link),h.code,'Signal');
  assert.equal(out.status,503);
  assert.match(out.error,/PeerJS connection service/);
  options.signalFailure=false;
  options.connectFailure=()=>'webrtc';
  const blocked=await join(device(net,link),h.code,'Blocked');
  assert.equal(blocked.status,503);
  assert.match(blocked.error,/direct connection.*Wi-Fi.*personal hotspot.*TURN/i);
  let attempts=0;
  options.connectFailure=()=>++attempts===1?'peer-unavailable':null;
  const afterWake=await join(device(net,link),h.code,'Arrived');
  assert.equal(afterWake.status,201);
  assert.equal(attempts,2);
  assert.equal(net.packets.filter(p=>p.payload.kind==='rpc' && p.payload.op==='join').length,1);
  for(const id of ids.slice(1)) assert.match(id,/^guest-[0-9a-f-]{36}$/);
});

test('host refreshes its signaling registration when its device comes online',async t=>{
  const net=network(); t.after(()=>shutdown(net));
  const windowEvents=new EventTarget();
  const hd=device(net,base,storage(),storage(),{
    addEventListener:windowEvents.addEventListener.bind(windowEvents),removeEventListener:windowEvents.removeEventListener.bind(windowEvents)
  });
  const h=await mk(hd,'Host');
  const entry=[...net.peers.values()].find(p=>p.id.startsWith('botc1-'));
  entry.disconnect();
  assert.ok(!net.peers.has(entry.id));
  windowEvents.dispatchEvent(new Event('online'));
  assert.ok(net.peers.has(entry.id));
  assert.equal((await join(device(net,hd.transport.inviteUrl(h.code)),h.code,'First')).status,201);
});

test('call-only Storyteller runs and restores a full game without connecting to PeerJS',async()=>{
  const names=['Alex','Bo','Cam'];
  const disk=storage(), activeLocks=new Set();
  let peerAttempts=0;
  class BlockedPeer {
    constructor() {peerAttempts++;throw Error('PeerJS blocked');}
  }
  function localBrowser() {
    const events=new EventTarget();
    const locks={
      async request(name,opts,callback) {
        assert.equal(opts.ifAvailable,true);
        if (activeLocks.has(name)) return callback(null);
        activeLocks.add(name);
        try {return await callback({name});}
        finally {activeLocks.delete(name);}
      }
    };
    return {
      events, transport:createTableTransport({
        location:{href:base}, Peer:BlockedPeer, localStorage:disk, sessionStorage:storage(), navigator:{locks},
        addEventListener:events.addEventListener.bind(events)
      })
    };
  }
  const host=localBrowser();
  const h=await call(host.transport,'/api/rooms',{name:'Storyteller',title:'Discord night',callOnlyTable:true});
  assert.equal(h.status,201);assert.equal(h.view.callOnlyTable,true);
  assert.equal(host.transport.inviteUrl(h.code),'');
  for (const name of names) {
    const state=await op(host,h,{type:'addCallSeat',name});
    assert.equal(state.status,200);assert.equal(state.view.callOnlyTable,true);
  }
  let current=(await op(host,h)).view;
  assert.deepEqual(current.players.map(p=>p.callOnly),[true,true,true]);
  const [alex,bo]=current.players;
  await op(host,h,{type:'deal',roles:['Lantern','Bell','Clock']});
  await op(host,h,{type:'phase',phase:'night'});
  await op(host,h,{type:'phase',phase:'day'});
  current=(await op(host,h,{type:'nominate',nominatorId:alex.id,playerId:bo.id})).view;
  const ballotId=current.ballot.id;
  for (const voter of [alex,bo]) {
    assert.equal((await op(host,h,{type:'callVote',ballotId,playerId:voter.id,yes:true})).status,200);
  }
  assert.equal((await op(host,h,{type:'closeBallot',ballotId})).view.blockId,bo.id);
  assert.equal((await op(host,h,{type:'resolve',execute:true})).view.phase,'night');
  assert.equal((await join(host,h.code,'Cannot join a disconnected table')).status,409);
  const restored=localBrowser();
  assert.equal((await op(restored,h)).status,409); // Original tab still owns the lock.
  host.events.dispatchEvent(new Event('pagehide'));
  await tick();
  const resumed=await op(restored,h);
  assert.equal(resumed.status,200);assert.equal(resumed.view.callOnlyTable,true);
  assert.equal(resumed.view.players.find(p=>p.id===bo.id).alive,false);
  assert.equal((await op(restored,h,{type:'end',outcome:'Town won'})).view.phase,'ended');
  assert.equal((await op(restored,h,{type:'reset'})).view.callOnlyTable,true);
  assert.equal(peerAttempts,0);
  // Ordinary hosting still reports its connection failure instead of switching mode.
  assert.equal((await mk(restored,'Regular host')).status,503);
  assert.equal(peerAttempts,1);
  restored.events.dispatchEvent(new Event('pagehide'));
});

function dualNetwork(t) {
  const directOptions={}, relayOptions={channels:(guest,host)=>{
    // The adapter computes this from both ephemeral keys, routing endpoints
    // and a per-connection nonce. This mock exercises the application binding.
    const binding=crypto.randomUUID();
    guest.binding=binding;
    host.binding=relayOptions.mismatch ? crypto.randomUUID() : binding;
  }};
  const direct=network(directOptions), relay=network(relayOptions);
  t.after(()=>{shutdown(direct);shutdown(relay);});
  const browser=(url=base,disk=storage(),tab=storage(),extra={})=>device(direct,url,disk,tab,{RelayPeer:relay.Peer,...extra});
  return {direct,relay,directOptions,relayOptions,browser};
}

test('six-character relay codes work by themselves, keep private views, and restore without PeerJS',async t=>{
  const {directOptions,direct,relay,browser}=dualNetwork(t);
  directOptions.signalFailure=true;
  const hd=browser(),h=await call(hd.transport,'/api/rooms',{name:'Keeper',relayTable:true});
  assert.equal(h.status,201); assert.equal(h.view.relayTable,true);
  assert.match(h.code,/^1[A-HJ-NP-Z2-9]{5}$/);assert.equal(isRoomCode(h.code),true);
  assert.equal(isRoomCode('1O0011'),false);
  const shared=new URL(hd.transport.inviteUrl(h.code));
  assert.equal(shared.searchParams.get('relay'),'1'); assert.ok(shared.hash.startsWith('#key='));
  const a=browser(),b=browser(shared.href);
  const [alice,bob]=await Promise.all([join(a,h.code,'Alice'),join(b,h.code,'Bob')]);
  assert.equal(alice.status,201);assert.equal(bob.status,201);
  const guestId=alice.view.me.id;
  assert.equal((await op(hd,h,{type:'assign',playerId:guestId,role:'Hidden star',shownRole:'Lamp',notes:'concealed'})).status,200);
  assert.equal((await op(a,alice)).view.me.role,'Lamp');
  assert.equal((await op(a,alice)).view.me.role,'Lamp');
  assert.ok(relay.packets.some(p=>p.payload.body===null && typeof p.payload.viewTag==='string'));
  assert.equal((await op(hd,h,{type:'assign',playerId:guestId,role:'Hidden star',shownRole:'Rose'})).status,200);
  assert.equal((await op(a,alice)).view.me.role,'Rose');
  assert.doesNotMatch(JSON.stringify((await op(b,bob)).view),/Hidden star|Lamp|concealed/);
  assert.equal((await op(b,bob,{type:'enableRelay'})).status,403);
  const reloaded=browser(base,a.disk);
  assert.equal((await op(reloaded,alice)).view.me.role,'Rose');
  assert.ok(![...a.disk.data.keys()].some(k=>k.includes(alice.token)));
  assert.equal(direct.peers.size,0);
  assert.ok(relay.peers.size>=3);
});

test('relay authentication rejects a changed ECDH transcript before sending a join ticket or seat token',async t=>{
  const {browser,relay,relayOptions}=dualNetwork(t);
  const host=browser(),h=await call(host.transport,'/api/rooms',{name:'Keeper',relayTable:true});
  const guest=browser(host.transport.inviteUrl(h.code)),p=await join(guest,h.code,'First');
  relayOptions.mismatch=true;
  relay.packets.length=0;
  const restore=await op(browser(base,guest.disk),p);
  assert.equal(restore.status,409);
  const fresh=await join(browser(host.transport.inviteUrl(h.code)),h.code,'Second');
  assert.equal(fresh.status,409);
  assert.ok(!relay.packets.some(v=>v.payload.kind==='rpc'));
  assert.ok(!JSON.stringify(relay.packets).includes(p.token));
  assert.equal((await op(host,h)).view.players.length,1);
});

test('legacy table enables relay alongside direct connections and survives a relay outage on restart',async t=>{
  const {browser,relayOptions}=dualNetwork(t);
  const events=new EventTarget();
  const hd=browser(base,storage(),storage(),{addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events)});
  const h=await mk(hd,'Keeper'), initial=hd.transport.inviteUrl(h.code);
  assert.ok(!h.code.startsWith('1'));
  const a=browser(initial),first=await join(a,h.code,'Direct guest');
  const prior=await op(hd,h,{type:'assign',playerId:first.view.me.id,role:'Scribe'});
  assert.equal(prior.status,200);
  const upgrade=await op(hd,h,{type:'enableRelay'});
  assert.equal(upgrade.status,200);assert.equal(upgrade.view.relayTable,true);
  const link=new URL(hd.transport.inviteUrl(h.code));
  assert.equal(link.hash,new URL(initial).hash);
  assert.equal((await op(a,first)).view.me.role,'Scribe');
  const b=browser(link.href),second=await join(b,h.code,'Relay guest');
  assert.equal(second.status,201);
  const restoredSeat=await op(browser(base,b.disk),second);
  assert.equal(restoredSeat.status,200);assert.equal(restoredSeat.view.me.name,'Relay guest');
  events.dispatchEvent(new Event('pagehide'));await tick();
  relayOptions.signalFailure=true;
  const resumed=browser(base,hd.disk), state=await op(resumed,h);
  assert.equal(state.status,200);assert.equal(state.view.players.length,2);
  assert.equal((await join(browser(initial),h.code,'Another direct guest')).status,201);
});

test('call-only tables can enable live joins while retaining the manual seats',async t=>{
  const {browser,directOptions}=dualNetwork(t);
  directOptions.signalFailure=true;
  const hd=browser(),h=await call(hd.transport,'/api/rooms',{name:'Guide',callOnlyTable:true});
  const manual=await op(hd,h,{type:'addCallSeat',name:'On call'});
  const upgraded=await op(hd,h,{type:'enableRelay'});
  assert.equal(upgraded.status,200);assert.equal(upgraded.view.relayTable,true);
  assert.ok(!upgraded.view.callOnlyTable);
  assert.equal(upgraded.view.players[0].id,manual.view.players[0].id);
  const guest=browser(hd.transport.inviteUrl(h.code));
  assert.equal((await join(guest,h.code,'Joining live')).status,201);
  assert.equal((await op(hd,h)).view.players.length,2);
});

test('video access follows actual room membership and private observation leaves the participant roster and keys alone',async t=>{
  const {browser}=dualNetwork(t);
  const hd=browser(), h=await call(hd.transport,'/api/rooms',{name:'Storyteller'});
  assert.match(h.code,/^1/);
  const [a,b,c]=[browser(),browser(),browser()];
  const [pa,pb,pc]=await Promise.all([join(a,h.code,'Alex'),join(b,h.code,'Bo'),join(c,h.code,'Cam')]);
  await op(hd,h,{type:'phase',phase:'night'});
  await op(hd,h,{type:'phase',phase:'day'});
  const townKey=(await op(c,pc)).view.mediaAccess.secret;
  const created=await op(a,pa,{type:'createChat',name:'Library',inviteeIds:[pb.view.me.id]});
  const side=created.view.mediaAccess;
  assert.equal(side.roomName,'Library');assert.notEqual(side.roomId,'town');
  assert.deepEqual(side.participants.map(m=>m.id),[pa.view.me.id]);
  const waiting=(await op(b,pb)).view;
  assert.equal(waiting.mediaAccess.roomId,'town');
  assert.notEqual(waiting.mediaAccess.secret,townKey);
  for (const view of [waiting,(await op(c,pc)).view]) assert.ok(!JSON.stringify(view).includes(side.secret));
  const admitted=(await op(b,pb,{type:'joinChat',roomId:side.roomId})).view;
  assert.equal(admitted.mediaAccess.secret,side.secret);
  const beforeWatch=(await op(a,pa)).view;
  assert.deepEqual(beforeWatch.mediaAccess.participants.map(m=>m.id),[pa.view.me.id,pb.view.me.id]);
  assert.equal((await op(c,pc,{type:'monitorChat',roomId:side.roomId})).status,403);
  const monitoring=(await op(hd,h,{type:'monitorChat',roomId:side.roomId})).view;
  assert.equal(monitoring.mediaAccess.observer,true);assert.equal(monitoring.mediaAccess.secret,side.secret);
  assert.deepEqual((await op(a,pa)).view,beforeWatch);
  assert.deepEqual((await op(b,pb)).view,admitted);
  const returned=(await op(hd,h,{type:'monitorChat',roomId:null})).view;
  assert.equal(returned.mediaAccess.observer,false);assert.equal(returned.mediaAccess.roomId,'town');
  assert.deepEqual((await op(a,pa)).view,beforeWatch);
  const left=(await op(b,pb,{type:'leaveChat'})).view;
  const staying=(await op(a,pa)).view;
  assert.equal(left.mediaAccess.roomId,'town');assert.notEqual(staying.mediaAccess.secret,side.secret);
  assert.deepEqual(staying.mediaAccess.participants.map(m=>m.name),['Alex']);
  assert.ok(!JSON.stringify(left).includes(staying.mediaAccess.secret));
  assert.ok(!JSON.stringify((await op(c,pc)).view).includes(staying.mediaAccess.secret));
  await op(hd,h,{type:'end',outcome:'Done'});
  const beforeReplay=(await op(c,pc)).view.mediaAccess.secret;
  await op(hd,h,{type:'reset'});
  assert.notEqual((await op(c,pc)).view.mediaAccess.secret,beforeReplay);
  const beforeRemoval=(await op(a,pa)).view.mediaAccess.secret;
  await op(hd,h,{type:'remove',playerId:pc.view.me.id});
  assert.notEqual((await op(a,pa)).view.mediaAccess.secret,beforeRemoval);
  assert.equal((await op(c,pc)).status,401);
});

test('relay polls resample the host clock and a recall commits without an arriving packet',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const {browser,relay}=dualNetwork(t);
  const hd=browser(), h=await call(hd.transport,'/api/rooms',{name:'Keeper'});
  const a=browser(), b=browser();
  const [pa,pb]=await Promise.all([join(a,h.code,'A'),join(b,h.code,'B')]);
  await op(hd,h,{type:'phase',phase:'night'});
  await op(hd,h,{type:'phase',phase:'day'});
  await op(a,pa,{type:'createChat',name:'Side room',inviteeIds:[pb.view.me.id]});
  const began=await op(hd,h,{type:'resolve',execute:false});
  assert.equal(began.view.recall.endsDay,true);
  const first=(await op(a,pa)).view;
  const original=first.mediaAccess.secret;
  t.mock.timers.tick(3200);
  const second=(await op(a,pa)).view;
  assert.equal(second.recall.deadline,first.recall.deadline);
  assert.equal(second.recall.serverNow-first.recall.serverNow,3200);
  assert.ok(relay.packets.some(p=>p.payload.body===null && p.payload.serverNow===second.recall.serverNow));
  t.mock.timers.tick(6800);
  const savedEntry=[...hd.disk.data.entries()].find(([k])=>k.endsWith('host:'+h.code));
  const persisted=JSON.parse(savedEntry[1]);
  assert.equal(persisted.room.phase,'night');assert.equal(persisted.room.recall,null);
  assert.ok(!Object.values(persisted.mediaSecrets).includes(original));
  assert.equal((await op(a,pa)).view.mediaAccess.roomId,'town');
});

test('restoring a legacy host creates media keys and preserves them across subsequent reloads',async t=>{
  const {browser,relay}=dualNetwork(t);
  const hd=browser(), h=await call(hd.transport,'/api/rooms',{name:'Keeper'});
  const key=[...hd.disk.data.keys()].find(k=>k.endsWith('host:'+h.code));
  const hostPeer=()=>[...relay.peers.values()].find(p=>p.id.startsWith('botc1-'));
  hostPeer().destroy();await tick();
  const old=JSON.parse(hd.disk.getItem(key));
  delete old.mediaSecrets;
  hd.disk.setItem(key,JSON.stringify(old));
  const first=(await op(browser(base,hd.disk),h)).view.mediaAccess;
  assert.equal(first.roomId,'town');assert.match(first.secret,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.parse(hd.disk.getItem(key)).mediaSecrets.town,first.secret);
  hostPeer().destroy();await tick();
  assert.deepEqual((await op(browser(base,hd.disk),h)).view.mediaAccess,first);
});
