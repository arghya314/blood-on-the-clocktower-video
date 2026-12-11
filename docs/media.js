import { loadRelay } from './ice.js';

const LEASE_MS = 15000;
const constraints = {
  audio: {echoCancellation:true,noiseSuppression:true,autoGainControl:true},
  video: {width:{ideal:320,max:480},height:{ideal:240,max:360},frameRate:{ideal:12,max:15}}
};

function element(tag,className,text) {
  const node=document.createElement(tag);
  if(className) node.className=className;
  if(text!==undefined) node.textContent=text;
  return node;
}
function timed(operation,ms) {
  let timer;
  return Promise.race([operation,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('Connection timed out')),ms);
  })]).finally(()=>clearTimeout(timer));
}
function captureMessage(kind,error) {
  const name=kind==='audio'?'microphone':'camera';
  if(error.name==='NotAllowedError')return 'Allow '+name+' access in your browser, then try again.';
  if(error.name==='NotFoundError')return 'No '+name+' was found on this device.';
  return 'Could not start your '+name+'. Check whether another app is using it.';
}
function tile(seat,local,onBlocked) {
  const box=element('figure','botc-call-tile');
  const video=element('video');
  video.setAttribute('playsinline','');
  video.autoplay=true;video.muted=local;
  video.dataset.seat=seat.id;
  if(local)video.dataset.local='';
  const initials=element('span','botc-call-initial',(Array.from(seat.name.trim())[0]||'•').toUpperCase());
  initials.setAttribute('aria-hidden','true');
  const label=element('figcaption','',seat.name+(local?' (you)':''));
  const stream=new MediaStream();
  video.srcObject=stream;
  const play=()=>{if(stream.active)video.play().catch(e=>{if(e.name==='NotAllowedError')onBlocked();});};
  const refresh=()=>{
    box.classList.toggle('botc-call-show-video',stream.getVideoTracks().some(t=>!t.muted&&t.readyState==='live'));
  };
  video.addEventListener('loadedmetadata',play);
  box.append(video,initials,label);
  return {box,video,label,stream,play,refresh,add(track) {
    for(const old of stream.getTracks())if(old.kind===track.kind && old!==track)stream.removeTrack(old);
    if(!stream.getTracks().includes(track))stream.addTrack(track);
    track.addEventListener('mute',refresh);
    track.addEventListener('unmute',()=>{refresh();play();});
    track.addEventListener('ended',refresh);
    refresh();play();
  },remove(){video.srcObject=null;box.remove();}};
}
// Stream addresses and passwords are separate keyed derivations. Only current
// room members and the authorized Storyteller receive the epoch secret.
async function epochNames(secret) {
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  async function name(purpose,id='') {
    const digest=await crypto.subtle.sign('HMAC',key,encoder.encode(JSON.stringify(['clocktower-media-v1',purpose,id])));
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  }
  const [room,password]=await Promise.all([name('room'),name('password')]);
  return {room:room.slice(0,30),password,name};
}

async function loadMediaSdk() {
  await import('./vendor/vdo/vdoninja-sdk.js');
  return window.VDONinjaSDK;
}

export function mountMedia(container,{loadSdk=loadMediaSdk}={}) {
  const panel=element('section','botc-call');
  panel.setAttribute('aria-label','Room audio and video');
  const header=element('div','botc-call-header');
  const heading=element('div');
  const title=element('h3','','Room call');
  const sub=element('p','botc-call-summary');
  const controls=element('div','botc-call-controls');
  const info=element('p','botc-call-note');
  info.setAttribute('role','status');
  const gallery=element('div','botc-call-grid');
  const buttons={};
  function button(key,text,fn) {
    const b=element('button','botc-call-button',text);b.type='button';b.dataset.mediaAction=key;
    b.addEventListener('click',fn);controls.append(b);buttons[key]=b;return b;
  }
  heading.append(title,sub);header.append(heading,controls);panel.append(header,info,gallery);container.append(panel);
  let access=null, own=null, current=null, joined=false, disposed=false, lease=0, freshUntil=0, wasBlocked=false;
  const wanted={audio:false,video:false};
  button('join','Join call',()=>join());
  button('mic','Turn on mic',()=>toggle('audio'));
  button('camera','Turn on camera',()=>toggle('video'));
  button('resume','Play audio',()=>{wasBlocked=false;for(const t of current?.tiles.values()||[])t.play();paint();});
  button('retry','Reconnect call',()=>{haltSession();if(joined&&access)start();});
  button('leave','Leave call',()=>leave());
  function note(text=''){info.textContent=text;info.hidden=!text;}
  function paint() {
    panel.hidden=!access;
    title.textContent=access?.observer?'Observe '+access.roomName:(access?.roomName || 'Room')+' call';
    sub.textContent=!joined?'Voice and video via VDO.Ninja · Ages 16+':
      current?.needsRetry?'Media connection interrupted':access?.observer?'Listening and viewing only':current?.reconnecting?'Reconnecting…':current?.ready?'Connected':
      current?.failed?'Call unavailable':'Connecting to your room…';
    buttons.join.hidden=joined;buttons.leave.hidden=!joined;
    buttons.mic.hidden=buttons.camera.hidden=!joined || !!access?.observer;
    buttons.mic.disabled=buttons.camera.disabled=!current?.ready;
    for(const [name,kind] of [['mic','audio'],['camera','video']]) {
      const b=buttons[name];const on=!!wanted[kind];
      b.textContent=kind==='audio'?(on?'Mute mic':'Turn on mic'):(on?'Turn off camera':'Turn on camera');
      b.setAttribute('aria-pressed',String(on));
    }
    buttons.retry.hidden=!joined || !(current?.failed || current?.needsRetry);
    buttons.resume.hidden=!joined || !wasBlocked;
  }
  function allowed(s){return !disposed&&joined&&s===current&&!s.closed&&Date.now()<freshUntil;}
  function getTile(s,seat,local=false) {
    let t=s.tiles.get(seat.id);
    if(!t){
      t=tile(seat,local,()=>{if(allowed(s)){wasBlocked=true;paint();}});
      s.tiles.set(seat.id,t);
      if(local)gallery.prepend(t.box);else gallery.append(t.box);
    }
    return t;
  }
  function forgetTile(s,id) {s.tiles.get(id)?.remove();s.tiles.delete(id);}
  function haltSession() {
    const s=current;current=null;wasBlocked=false;
    if(!s)return;
    s.closed=true;
    // Stop capture synchronously before disconnect may flush network messages.
    for(const track of s.captures.values()){track.enabled=false;track.stop();}
    s.captures.clear();
    for(const watch of s.watches?.values()||[])clearInterval(watch.timer);
    for(const t of s.tiles.values())t.remove();
    s.tiles.clear();
    for(const sdk of [s.publisher,s.sdk]){
      if(sdk)try{Promise.resolve(sdk.disconnect()).catch(()=>{});}catch{}
    }
  }
  function leave() {
    joined=false;wanted.audio=wanted.video=false;haltSession();note();paint();
  }
  function suspend() {haltSession();note();paint();}
  function failed(s) {
    if(!allowed(s))return;
    haltSession();current={failed:true,closed:false,tiles:new Map(),captures:new Map()};
    wanted.audio=wanted.video=false;
    note('The call service could not connect. Reconnect to try again.');paint();
  }
  function mediaWarning(s,id) {
    if(!allowed(s)||!s.viewing.has(id))return;
    const seat=s.seats.get(id);
    if(!seat)return;
    s.failedViews.add(id);s.needsRetry=true;
    s.lastWarning='No audio or video arrived from '+seat.name+'. Select Reconnect call. If it persists, try a different network or a personal TURN relay in Connection settings.';
    note(s.lastWarning);paint();
  }
  function clearWatch(s,id) {
    clearInterval(s.watches.get(id)?.timer);s.watches.delete(id);
    s.failedViews.delete(id);s.needsRetry=s.failedViews.size>0;
    if(!s.needsRetry&&info.textContent===s.lastWarning)note();
    paint();
  }
  function watchMedia(s,id) {
    const watch={started:Date.now(),pc:null,timer:0,checking:false};
    s.watches.set(id,watch);
    watch.timer=setInterval(async()=>{
      if(!allowed(s)||watch.checking)return;
      watch.checking=true;
      try{
        // A negotiated track can exist even when ICE never finds a path.
        const reports=watch.pc ? await watch.pc.getStats() : null;
        if(!allowed(s)||s.watches.get(id)!==watch)return;
        const flowing=reports&&Array.from(reports.values()).some(row=>row.type==='inbound-rtp'&&row.bytesReceived>0);
        if(flowing)clearWatch(s,id);
        else if(Date.now()-watch.started>=14000&&!s.failedViews.has(id))mediaWarning(s,id);
      }catch{
        if(allowed(s)&&Date.now()-watch.started>=14000&&!s.failedViews.has(id))mediaWarning(s,id);
      }finally{watch.checking=false;}
    },3000);
    return watch;
  }
  function wantView(s,id) {
    if(!allowed(s)||!s.ready||!s.known.has(id)||s.viewing.has(id)||id===s.ownStream)return;
    const seat=s.seats.get(id);
    if(!seat || seat.id===own?.id)return;
    s.viewing.add(id);
    const watch=watchMedia(s,id);
    s.sdk.view(id,{audio:true,video:true,downloads:false,allowresources:false}).then(pc=>{
      if(!allowed(s)||!pc||s.watches.get(id)!==watch)return;
      watch.pc=pc;
      pc.addEventListener('connectionstatechange',()=>{
        if(pc.connectionState==='failed'&&allowed(s)&&s.viewing.has(id))mediaWarning(s,id);
      });
    }).catch(()=>{if(allowed(s))mediaWarning(s,id);});
  }
  function discover(s,id) {
    if(typeof id!=='string'||!/^s[\da-f]{40}_[\da-f]{16}$/.test(id))return;
    if(!s.known.has(id)&&s.known.size>=64){
      const unused=Array.from(s.known).find(address=>!s.viewing.has(address));
      if(!unused)return;
      s.known.delete(unused);s.seats.delete(unused);
    }
    s.known.add(id);wantView(s,id);
  }
  async function updateSeats(s) {
    if(!s.names||!allowed(s))return;
    const members=access.participants;
    const generation=++s.rosterGeneration;
    const entries=await Promise.all(members.map(async p=>[
      's'+(await s.names.name('seat',p.id)).slice(0,40),p
    ]));
    if(!allowed(s)||generation!==s.rosterGeneration)return;
    s.prefixes=new Map(entries);
    for(const id of s.known) {
      const p=s.prefixes.get(id.split('_')[0]);
      if(p){s.seats.set(id,p);wantView(s,id);}
    }
    for(const [id,p] of s.seats) {
      if(!s.prefixes.has(id.split('_')[0])){
        clearWatch(s,id);s.sdk?.stopViewing(id);s.seats.delete(id);s.known.delete(id);s.viewing.delete(id);forgetTile(s,p.id);
      }
    }
  }
  async function syncDevices(s) {
    if(!allowed(s)||!s.ready||access.observer)return;
    for(const kind of ['audio','video']){
      const old=s.captures.get(kind);
      if(old && !wanted[kind]) {
        old.enabled=false;old.stop();s.captures.delete(kind);
        const local=s.tiles.get(own.id);
        local?.stream.removeTrack(old);local?.refresh();
        if(s.published)await s.publisher.removeTrack(old);
        if(!s.captures.size)forgetTile(s,own.id);
      } else if(!old && wanted[kind]) {
        let capture;
        try{capture=await navigator.mediaDevices.getUserMedia({[kind]:constraints[kind]});}
        catch(e){if(allowed(s)){wanted[kind]=false;note(captureMessage(kind,e));paint();}continue;}
        if(!allowed(s)||!wanted[kind]||access.observer){capture.getTracks().forEach(t=>t.stop());continue;}
        const t=capture.getTracks()[0];if(!t)continue;
        s.captures.set(kind,t);
        t.addEventListener('ended',()=>{if(allowed(s)&&s.captures.get(kind)===t){wanted[kind]=false;queueDevices(s);paint();}},{once:true});
        getTile(s,own,true).add(t);
        if(!s.published) {
          s.ownStream=s.ownPrefix+'_'+crypto.randomUUID().replaceAll('-','').slice(0,16);
          s.stream=new MediaStream([t]);
          // Distinct viewer and publisher sessions keep opposite-direction
          // negotiations independent when two seats turn cameras on together.
          const publisher=new s.SDK(s.options);
          s.publisher=publisher;
          publisher.addEventListener('reconnectFailed',()=>{if(s.publisher===publisher)failed(s);});
          await timed(publisher.connect(),16000);
          if(!allowed(s))return;
          await timed(publisher.publish(s.stream,{streamID:s.ownStream,room:s.names.room,password:s.names.password,
            media:{video:{maxBitrate:280000},audio:{maxBitrate:32000}}}),16000);
          if(!allowed(s))return;s.published=true;
        } else await s.publisher.addTrack(t,s.stream);
      }
      if(!allowed(s))return;
    }
    if(!s.captures.size && !wanted.audio && !wanted.video && s.published && allowed(s)) {
      const publisher=s.publisher;
      s.publisher=null;s.published=false;
      await publisher.disconnect();
    }
    paint();
  }
  function queueDevices(s) {
    if(!s?.ready)return;
    s.devices=s.devices.then(()=>syncDevices(s)).catch(()=>failed(s));
  }
  function toggle(kind) {
    if(!current?.ready||!allowed(current)||access?.observer)return;
    wanted[kind]=!wanted[kind];note();
    if(!wanted[kind]){const t=current.captures.get(kind);if(t){t.enabled=false;t.stop();}}
    paint();queueDevices(current);
  }
  async function start() {
    if(disposed||!joined||!access||current||Date.now()>=freshUntil)return;
    const s={closed:false,ready:false,failed:false,known:new Set(),viewing:new Set(),seats:new Map(),prefixes:new Map(),
      tiles:new Map(),captures:new Map(),peerStreams:new Map(),activeStreams:new Map(),watches:new Map(),failedViews:new Set(),devices:Promise.resolve(),rosterGeneration:0};
    current=s;paint();
    try{
      s.SDK=await loadSdk();
      s.names=await epochNames(access.secret);
      if(!allowed(s))return;
      const prefix=(await s.names.name('seat',own.id)).slice(0,40);
      s.ownPrefix='s'+prefix;
      if(!allowed(s))return;
      const relay=loadRelay();
      s.options={password:s.names.password,salt:'clocktower_media_v1',
        ...(relay?{turnServers:[{urls:relay.url,username:relay.username,credential:relay.credential}]}:{})};
      s.sdk=new s.SDK(s.options);
      await updateSeats(s);
      if(!allowed(s))return;
      const listing=e=>{
        if(!allowed(s))return;
        const items=e.detail.list || [e.detail.streamID];
        for(const item of items) {
          const id=typeof item==='string'?item:item?.streamID;
          if(typeof id==='string' && s.prefixes.has(id.split('_')[0]))s.seats.set(id,s.prefixes.get(id.split('_')[0]));
          discover(s,id);
        }
      };
      s.sdk.addEventListener('listing',listing);
      s.sdk.addEventListener('videoaddedtoroom',listing);
      s.sdk.addEventListener('track',e=>{
        if(!allowed(s))return;
        const id=e.detail.streamID, seat=s.seats.get(id),t=e.detail.track;
        if(!seat||seat.id===own.id||!s.viewing.has(id)||!t)return;
        if(e.detail.uuid)s.peerStreams.set(e.detail.uuid,id);
        const previous=s.activeStreams.get(seat.id);
        if(previous&&previous!==id) {
          clearWatch(s,previous);s.sdk.stopViewing(previous);
          s.viewing.delete(previous);s.known.delete(previous);s.seats.delete(previous);
          forgetTile(s,seat.id);
        }
        s.activeStreams.set(seat.id,id);
        const target=getTile(s,seat);
        target.add(t);
        t.addEventListener('ended',()=>{
          if(allowed(s)&&s.tiles.get(seat.id)===target&&target.stream.getTracks().every(track=>track.readyState==='ended'))forgetTile(s,seat.id);
        },{once:true});
      });
      s.sdk.addEventListener('peerDisconnected',e=>{
        if(!allowed(s)||e.detail.type==='publisher')return;
        const id=e.detail.streamID||s.peerStreams.get(e.detail.uuid);
        const seat=s.seats.get(id);
        if(!seat)return;
        // The SDK includes the viewer direction for an exhausted ICE path.
        // An ordinary publisher goodbye carries its UUID and needs no notice.
        if(e.detail.type==='viewer')mediaWarning(s,id);
        else {
          clearWatch(s,id);s.known.delete(id);s.viewing.delete(id);s.seats.delete(id);
          if(e.detail.uuid)s.peerStreams.delete(e.detail.uuid);
        }
        if(s.activeStreams.get(seat.id)!==id)return;
        forgetTile(s,seat.id);s.activeStreams.delete(seat.id);
      });
      s.sdk.addEventListener('disconnected',()=>{if(allowed(s)){s.reconnecting=true;paint();}});
      s.sdk.addEventListener('reconnected',()=>{if(allowed(s)){s.reconnecting=false;paint();}});
      s.sdk.addEventListener('reconnectFailed',()=>failed(s));
      // A room/listing subscription does not advertise a publisher. The SDK
      // publishes only after a user has explicitly enabled an input device.
      await timed(s.sdk.connect(),16000);
      if(!allowed(s))return;
      await timed(s.sdk.joinRoom({room:s.names.room,password:s.names.password}),14000);
      if(!allowed(s))return;
      s.ready=true;
      await updateSeats(s);
      if(!allowed(s))return;
      queueDevices(s);paint();
    }catch{failed(s);}
  }
  function join(){
    if(disposed||!access||Date.now()>=freshUntil)return;
    if(!globalThis.isSecureContext||!navigator.mediaDevices||!window.RTCPeerConnection){
      note('Open the table in an up-to-date browser over HTTPS to use the call.');return;
    }
    joined=true;note();start();paint();
  }
  function update(view){
    if(disposed)return;
    const next=view?.mediaAccess,me=view?.me;
    clearTimeout(lease);
    if(!next?.secret||!me?.id||!Array.isArray(next.participants)||
       (!next.observer&&!next.participants.some(p=>p.id===me.id))) {
      access=null;own=null;freshUntil=0;leave();return;
    }
    const moved=!access||next.secret!==access.secret||next.roomId!==access.roomId||
      !!next.observer!==!!access.observer||me.id!==own?.id;
    const rosterChanged=moved||JSON.stringify(next.participants)!==JSON.stringify(access.participants);
    if(moved){haltSession();note();}
    own=me;access=next;
    if(next.observer)wanted.audio=wanted.video=false;
    freshUntil=Date.now()+LEASE_MS;
    lease=setTimeout(()=>{
      if(disposed||!joined)return;
      leave();note('The table connection paused. Rejoin the call when your room reconnects.');
    },LEASE_MS);
    if(joined&&!current)start();else if(rosterChanged && current?.names)updateSeats(current).catch(()=>{});
    paint();
  }
  function dispose(){
    if(disposed)return;
    disposed=true;clearTimeout(lease);leave();panel.remove();window.removeEventListener('pagehide',leave);
  }
  window.addEventListener('pagehide',leave);
  note();paint();
  return {update,suspend,stopPublishing:suspend,dispose,get active(){return joined;}};
}
