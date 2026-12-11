import { tableFetch, inviteUrl } from './transport.js';
import { mountMedia } from './media.js';
import { conversationControls } from './conversations.js';

// The Storyteller's browser owns the room and sends each seat its own private view.
const icons = {
  bell: '<path d="M6 16c2-2 1-5 2-8a4.2 4.2 0 0 1 8 0c1 3 0 6 2 8l1 1H5l1-1Zm4.5 4h3M12 3V1"/>',
  moon: '<path d="M19.5 15.5A8.8 8.8 0 0 1 8.5 4.3 8.8 8.8 0 1 0 19.5 15.5Z"/><path d="m17 3 .7 2.3L20 6l-2.3.7L17 9l-.7-2.3L14 6l2.3-.7Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4.5 4.5l2 2m11 11 2 2m0-15-2 2m-11 11-2 2"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 19v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m1 2c2 0 4 2 4 5"/>',
  share: '<path d="M10 14l4-4m-5 1-2 2a3 3 0 0 0 4 4l2-2m-2-6 2-2a3 3 0 1 1 4 4l-2 2"/>',
  voice: '<path d="M4 14v-3a8 8 0 0 1 16 0v3M4 12h2v6H5a2 2 0 0 1-2-2v-2a2 2 0 0 1 1-2Zm16 0h-2v6h1a2 2 0 0 0 2-2v-2a2 2 0 0 0-1-2Z"/>',
  settings: '<path d="M3 6h11m3 0h4M3 12h3m3 0h12M3 18h9m3 0h6"/><circle cx="15.5" cy="6" r="1.5"/><circle cx="7.5" cy="12" r="1.5"/><circle cx="13.5" cy="18" r="1.5"/>',
  hand: '<path d="M7 12V6a1.2 1.2 0 0 1 2.4 0v5-7a1.3 1.3 0 0 1 2.6 0v7-7a1.2 1.2 0 0 1 2.4 0v7-5a1.2 1.2 0 0 1 2.4 0v6l.9-1.2a1.5 1.5 0 0 1 2.4 1.7l-2.5 5.2a6 6 0 0 1-10.2.9L3.7 13a1.4 1.4 0 0 1 2.2-1.7L7 13Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>', lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>', back: '<path d="m14 5-7 7 7 7"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M3 6h1m-1 6h1m-1 6h1"/>', circle: '<circle cx="12" cy="12" r="8" stroke-dasharray="3 3"/>',
  message: '<path d="M4 4h16v12H9l-5 4V4Z"/><path d="M7 8h10m-10 4h6"/>',
  flag: '<path d="M5 21V3c4-3 9 4 14 0v10c-5 4-10-3-14 0"/>',
  book: '<path d="M4 3h12a3 3 0 0 1 3 3v15H7a3 3 0 0 1-3-3V3Zm0 15a3 3 0 0 1 3-3h12M8 6h7"/>',
  crown: '<path d="m3 7 4 3 5-7 5 7 4-3-3 11H6L3 7Zm4 14h10"/>',
  cards: '<rect x="7" y="5" width="12" height="16" rx="2"/><path d="m5 17-2-13 11-2m-4 11 3-4 3 4-3 4-3-4Z"/>',
};
function ico(name, size = 18) {
  return '<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(icons[name] || '')+'</svg>';
}
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
}
function btn(action, label, style = '', disabled = false) {
  return '<button type="button" class="botc-btn '+style+'" data-act="'+action+'"'+(disabled?' disabled':'')+'>'+label+'</button>';
}
function initials(name) {
  const words = name.trim().split(/\s+/);
  return [Array.from(words[0])[0], words.length>1 ? Array.from(words[words.length-1])[0] : ''].join('').toLocaleUpperCase();
}
let current = null;
export function startRoom(session) {
  if (current) current.dispose();
  const root = document.getElementById('room');
  const lobby = document.getElementById('lobby');
  root.hidden = false;
  if (lobby) lobby.hidden = true;
  let view = session.view, tab = 'table', selection = '', reveal = false, list = false, grimoire = false;
  let modal = null, active = true, busy = false, epoch = 0, timer = null, toastTimer = null, lastError = '', first = true;
  let seenMessages = new Set(), media = null, mediaUnavailable = false, lastInvitations='';
  let recallTimer=null, recallKey=null, recallEnd=0, recallExpired=false;
  const api = '/api/rooms/'+encodeURIComponent(session.code);
  const get = sel => root.querySelector(sel);
  const person = id => view.players.find(p=>p.id === id);
  const who = id => person(id)?.name || 'Unknown player';
  const host = () => !!view.me.isHost;
  const roomHref = () => inviteUrl(view.code);
  const chats=conversationControls({getView:()=>view,root,esc,btn,label,open,close,send,flash});
  function dispose() {
    active=false; epoch++; clearTimeout(timer); clearTimeout(toastTimer); clearInterval(recallTimer);
    media?.dispose();
    root.removeEventListener('click',click); root.removeEventListener('submit',submit); root.removeEventListener('change',change);
    document.removeEventListener('visibilitychange',visibility);
    root.querySelector('dialog[open]')?.close();
    root.innerHTML=''; root.hidden=true;
  }
  current={dispose};
  function leave() {
    const leftRoom=view?.phase==='day' && !view.recall && (view.me.roomId!=='town' || view.me.monitorRoomId);
    dispose(); current=null;
    if(leftRoom) void request(api+'/action',{type:'leaveChat'}).catch(()=>{});

    if(lobby) lobby.hidden=false;
    window.dispatchEvent(new CustomEvent('blood-on-the-clocktower:leave',{detail:{code:session.code}}));
  }
  function phaseTitle() {
    if(view.phase==='ended') return 'Game over';
    if(view.phase==='lobby') return 'Gathering';
    return (view.phase==='night'?'Night ':'Day ')+view.day;
  }
  const phaseIcon = () => ({lobby:'bell',day:'sun',night:'moon',ended:'flag'}[view.phase] || 'bell');
  const namesOptions = (players, selected='') => players.map(p=>'<option value="'+esc(p.id)+'"'+(p.id===selected?' selected':'')+'>'+esc(p.name)+'</option>').join('');
  function flash(text, error=false) {
    const box=get('.botc-flash'); if(!box) return;
    clearTimeout(toastTimer); box.textContent=text; box.hidden=false; box.classList.toggle('botc-error',error);
    toastTimer=setTimeout(()=>box.hidden=true,4500);
  }
  async function request(path, action) {
    const r=await tableFetch(path,{method:action?'POST':'GET',cache:'no-store',headers:{Authorization:'Bearer '+session.token,...(action?{'Content-Type':'application/json'}:{})},...(action?{body:JSON.stringify(action)}:{})});
    const data=await r.json().catch(()=>({})); if(!r.ok) {const e=new Error(data.error || 'The table could not be reached.'); e.status=r.status; throw e;} return data.view;
  }
  function schedule(delay=2300) {
    clearTimeout(timer); if(active && (!document.hidden || media?.active)) timer=setTimeout(refresh,delay);
  }
  function visibility() { if(document.hidden && !media?.active) clearTimeout(timer); else schedule(0); }
  async function refresh() {
    if(!active || busy) return;
    const version=++epoch;
    try {
      const next=await request(api);
      if(!active || version!==epoch) return;
      const changed=JSON.stringify(next)!==JSON.stringify(view);
      if(changed) view=next;
      if(changed || lastError || first) {lastError=''; render();}
      confirmMedia();
    } catch(e) {
      if(!active || version!==epoch) return;
      if(e.status===401 || e.status===403 || e.status===404) {
        media?.suspend(); lastError=e.message+' Return to the lobby to join a table.'; render();
        return;
      }
      if(!lastError) {lastError=host()?'Table connection interrupted. Keep this tab open while it reconnects.':'Waiting for the Storyteller to reconnect. Keep this tab open to return to your seat.'; render();}
    } finally { if(active && version===epoch && !busy) schedule(lastError?5000:2300); }
  }
  async function send(action, success='') {
    if(busy || !active) return false;
    busy=true; epoch++; clearTimeout(timer);
    const switchMedia=['joinChat','leaveChat','createChat','monitorChat','end','reset'].includes(action.type);
    if(switchMedia) media?.suspend();
    const target=get('dialog[open]'); if(target) { const err=target.querySelector('.botc-form-error'); if(err) err.textContent=''; }
    const submitBtn=target?.querySelector('[type=submit]'); if(submitBtn) submitBtn.disabled=true;
    try {
      const next=await request(api+'/action',action);
      if(!active) return false;
      view=next; lastError=''; close(); render(); confirmMedia();
      if(success) flash(success);
      return true;
    } catch(e) {
      if(active) {const err=get('dialog[open] .botc-form-error'); if(err) err.textContent=e.message; else flash(e.message,true);}
      return false;
    } finally {busy=false; if(active) {if(submitBtn) submitBtn.disabled=false; schedule(400);} }
  }
  function top() {
    return '<div class="botc-top">'+btn('back',ico('back',15)+' Lobby','botc-quiet')+
      '<div class="botc-top-actions">'+(host()?btn('settings',ico('settings')+'<span>Table settings</span>','botc-quiet'):'')+btn('invite',ico('share')+' Invite friends','botc-gold')+'</div></div>'+
      '<div class="botc-heading"><div><p class="botc-eyebrow">PRIVATE TABLE <span> / </span> '+esc(view.code)+'</p><h1>'+esc(view.title)+'</h1><p class="botc-sub">'+(host()?'You are the Storyteller. Keep this browser tab open to host.':'Hosted by '+esc(view.hostName)+'.')+'</p></div><span class="botc-pill">'+ico(phaseIcon(),15)+esc(phaseTitle())+'</span></div>'+
      (lastError?'<div class="botc-callout botc-error" role="status">'+esc(lastError)+'</div>':'');
  }
  function seat(p,i,n) {
    const a=(2*Math.PI*i/n)-Math.PI/2;
    const x=50+40*Math.cos(a), y=50+39*Math.sin(a);
    const name=p?.name || 'Open seat';
    const flags=[!p?'botc-empty':'',p && !p.alive?'botc-dead':'',p?.id===selection?'botc-selected':'',p?.id===view.me.id?'botc-self':''].join(' ');
    const inner='<span class="botc-avatar">'+(p?esc(initials(name)):ico('people',19))+'</span><span class="botc-seat-name">'+esc(name)+'</span>'+
      (p&&host()&&grimoire?'<span class="botc-mini botc-character">'+esc(p.role||'Unassigned')+'</span>':'')+
      (p?.id===view.blockId?'<span class="botc-mini">On the block</span>':view.ballot?.yesIds.includes(p?.id)?'<span class="botc-mini">'+ico('hand',12)+' Hand up</span>':'');
    if(!p) return '<span aria-hidden="true" class="botc-seat '+flags+'" style="--x:'+x+'%;--y:'+y+'%">'+inner+'</span>';
    return '<button class="botc-seat '+flags+'" style="--x:'+x+'%;--y:'+y+'%;--seat-index:'+i+'" data-act="seat" data-id="'+esc(p.id)+'" aria-label="'+esc(name+', '+(p.alive?'alive':'dead')+(p.id===view.me.id?', you':''))+'">'+inner+'</button>';
  }
  function board() {
    const count=view.players.length, alive=view.players.filter(p=>p.alive).length, n=Math.max(6,count);
    const roster = '<div class="botc-roster">'+(count?view.players.map((p,i)=>'<button class="botc-roster-row" data-act="seat" data-id="'+esc(p.id)+'"><span class="botc-roster-no">'+String(i+1).padStart(2,'0')+'</span><span>'+esc(p.name)+(p.id===view.me.id?' <small>· You</small>':'')+(host()&&grimoire?'<span class="botc-roster-role">'+esc(p.role||'Unassigned')+'</span>':'')+'</span><small>'+(!p.alive?'Dead':p.id===view.blockId?'On the block':'Alive')+'</small></button>').join(''):'<p class="botc-muted">'+'Seats will appear as friends join.'+'</p>')+'</div>';
    const shortHint=view.phase==='lobby'?'Waiting for the Storyteller':view.phase==='ended'?(view.outcome||'Session complete'):view.ballot?'Vote in progress':view.phase==='night'?'Town is asleep':view.blockId?who(view.blockId)+' is on the block':'Town is awake';
    const circle='<div class="botc-orbit'+(count>12?' botc-dense':'')+(count>18?' botc-crowded':'')+'"><div class="botc-ring" aria-hidden="true"></div><div class="botc-center"><span class="botc-phase-icon">'+ico(phaseIcon(),33)+'</span><strong>'+esc(phaseTitle())+'</strong><span>'+esc(shortHint)+'</span></div>'+Array.from({length:n},(_,i)=>seat(view.players[i],i,n)).join('')+'</div>';
    return '<section class="botc-board"><div class="botc-board-head"><div><p class="botc-eyebrow">SEATING</p><h2 class="botc-section-title">Town square</h2></div><div class="botc-board-actions">'+(host()?'<button class="botc-btn botc-quiet botc-roles-toggle" type="button" data-act="grimoire" aria-pressed="'+grimoire+'">'+ico('lock',15)+(grimoire?' Hide characters':' Show characters')+'</button>':'')+'<button class="botc-iconbtn" data-act="layout" title="'+(list?'Show seating circle':'Show seat list')+'" aria-label="'+(list?'Show seating circle':'Show seat list')+'">'+ico(list?'circle':'list')+'</button></div></div>'+(list?roster:circle)+'<div class="botc-board-foot"><span class="botc-meta">'+ico('people',17)+count+' seated'+(view.phase==='lobby'?'':' · '+alive+' alive')+'</span></div></section>';
  }
  function panelHead(icon,title,hint='') {
    return '<div class="botc-pane-head"><span class="botc-pane-glyph">'+ico(icon,21)+'</span><div><h3>'+esc(title)+'</h3>'+(hint?'<p class="botc-muted">'+esc(hint)+'</p>':'')+'</div></div>';
  }
  function ballotPanel() {
    const b=view.ballot;
    const self=person(view.me.id);
    const canVote=!host() && (self?.alive || self?.ghostVote) && !b.lockedIds.includes(view.me.id);
    return panelHead('hand','Vote on '+who(b.nomineeId),who(b.nominatorId)+' nominated.')+
      '<div class="botc-vote-count"><strong>'+b.yesIds.length+'</strong><span>hands raised<br>'+b.threshold+' needed</span></div>'+
      (b.currentId?'<p class="botc-caption">Next in clockwise order <strong>'+esc(who(b.currentId))+'</strong></p>':'<p class="botc-caption">All hands have been counted.</p>')+
      '<div class="botc-stack">'+(host()?(b.currentId?btn('advanceVote','Count '+esc(who(b.currentId))+'’s hand','botc-primary'):'')+btn('closeBallot','Finish count',b.currentId?'':'botc-primary'):
      btn('vote',ico('hand')+(b.myVote?' Lower my hand':' Raise my hand'),'botc-primary',!canVote)+(!canVote?'<p class="botc-muted">'+(b.lockedIds.includes(view.me.id)?'Your hand has been counted.':'Your dead vote has been spent.')+'</p>':self && !self.alive?'<p class="botc-muted">A counted raised hand spends your one dead vote.</p>':''))+'</div>';
  }
  function tablePanel() {
    const me=person(view.me.id);
    if(view.ballot) return ballotPanel();
    if(view.phase==='ended') return panelHead('flag','Game over')+'<p class="botc-outcome">'+esc(view.outcome)+'</p>'+(host()?btn('reset','Prepare another game','botc-primary'):'<p class="botc-muted">The Storyteller can start another game with the same seats.</p>');
    if(view.phase==='lobby') return (host()?panelHead('cards','Prepare the table','Gather your friends and deal characters privately.')+
      '<div class="botc-stack">'+btn('deal',ico('cards')+' Deal characters','',!view.players.length)+btn('firstNight',ico('moon')+' Begin first night','botc-primary',!view.players.length)+'</div><p class="botc-caption">'+
      (view.players.length?'Select any seat to edit its character or position.':'Invite a friend to take the first seat.')+'</p>':
      panelHead('bell','You’re seated','Your Storyteller will begin the first night when everyone is ready.'));
    if(view.phase==='night') return (host()?panelHead('moon','Run the night','Use private messages to ask for choices and send information.')+
      '<div class="botc-stack">'+btn('compose',ico('message')+' Send a private message','',!view.players.length)+btn('day',ico('sun')+' Wake the town','botc-primary')+'</div>':
      panelHead('moon','The town sleeps','Check your private messages for prompts from the Storyteller.')+
      btn('compose',ico('message')+' Message Storyteller'));
    const nominee=person(view.blockId);
    const nomPossible=view.players.some(p=>p.alive&&!p.hasNominated) && view.players.some(p=>!p.nominated);
    return panelHead('sun','Day in town',nominee?nominee.name+' is on the block with '+view.highVotes+(view.highVotes===1?' vote.':' votes.'):view.highVotes?'The lead is tied at '+view.highVotes+' votes.':'The floor is open for nominations.')+
      '<div class="botc-stack">'+(host()||me?.alive?btn('nominate',ico('hand')+' Open a nomination','',!nomPossible||!!view.recall||!!view.chatRooms?.length||(!host()&&me?.hasNominated)):'')+
      (host()?btn('resolve',ico('moon')+' Close the day','botc-primary',!!view.recall):'')+'</div>'+
      (view.chatRooms?.length && !view.recall?'<p class="botc-caption">Gather everyone in town before opening a nomination.</p>':'');
  }
  function roleCard() {
    if(host()) return '';
    const role=view.me.role || '';
    const ability=reveal?(view.script || []).find(c=>c.name===role)?.ability:'';
    return '<section class="botc-role-box"><p class="botc-eyebrow">'+ico('lock',13)+' YOUR CHARACTER</p>'+
      (role?'<button class="botc-role-reveal" data-act="reveal" aria-expanded="'+reveal+'"><strong>'+esc(reveal?role:'Reveal character')+'</strong><small>'+(reveal?'Tap to conceal':'Only visible to you')+'</small></button>'+(ability?'<p class="botc-caption">'+esc(ability)+'</p>':''):'<p class="botc-muted">Your Storyteller has yet to assign a character.</p>')+'</section>';
  }
  function messagesPane() {
    const messages=view.messages;
    return panelHead('message','Private messages',host()?'Messages pass between you and each player.':'Only you and your Storyteller can read this thread.')+
      (messages.length?'<div class="botc-thread">'+messages.slice(-50).map(m=>'<div class="botc-bubble '+((host()&&m.from==='host')||(!host()&&m.from==='player')?'botc-mine':'')+'"><strong>'+esc(host()?(m.from==='host'?'To '+who(m.playerId):who(m.playerId)):(m.from==='host'?'Storyteller':'You'))+'</strong><p>'+esc(m.text)+'</p></div>').join('')+'</div>':'<p class="botc-caption">No messages yet.</p>')+
      btn('compose',ico('message')+(host()?' Write message':' Message Storyteller'),'botc-primary',!view.players.length || view.phase==='ended');
  }
  function scriptPane() {
    const script=view.script || [];
    return panelHead('book','Character script','Everyone at this table can see this reference.')+
      (host()&&view.phase==='lobby'?btn('editScript',(script.length?'Edit public script':'Add public script'),'botc-new-script'):'')+
      (script.length?'<dl class="botc-script">'+script.map(c=>'<dt>'+esc(c.name)+'</dt>'+(c.ability?'<dd>'+esc(c.ability)+'</dd>':'')).join('')+'</dl>':'<p class="botc-caption">The Storyteller can publish a list of possible characters before the first night.</p>');
  }
  function consoleView() {
    const incoming=view.messages.filter(m=>host()?m.from==='player':m.from==='host');
    const newCount=incoming.filter(m=>!seenMessages.has(m.id)).length;
    if(tab==='messages') seenMessages=new Set(incoming.map(m=>m.id));
    const items=[['table',host()?'Controls':'My seat'],['messages','Messages'],['script','Script'],['history','History']];
    const tabs=items.map(([k,t])=>'<button type="button" data-act="tab" data-key="'+k+'" class="botc-tab '+(tab===k?'is-on':'')+'" aria-pressed="'+(tab===k)+'">'+t+(k==='messages'&&newCount&&tab!=='messages'?' <span class="botc-counter">'+newCount+'</span>':'')+'</button>').join('');
    const pane=tab==='messages'?messagesPane():tab==='script'?scriptPane():tab==='history'?panelHead('book','Table history')+'<ol class="botc-log">'+view.log.slice().reverse().map(e=>'<li>'+esc(e.text)+'</li>').join('')+'</ol>':tablePanel()+roleCard();
    return '<aside class="botc-console"><div class="botc-board-head"><div><p class="botc-eyebrow">'+(host()?'STORYTELLER':'PLAYER')+'</p><h2 class="botc-section-title">'+(host()?'Storyteller’s desk':'Your desk')+'</h2></div>'+ico(host()?'crown':'book',25)+'</div><nav class="botc-tabs" aria-label="Room tools">'+tabs+'</nav><div class="botc-pane">'+pane+'</div></aside>';
  }
  function drawCountdown() {
    if(!view?.recall || !active) return;
    const remaining=Math.max(0,Math.ceil((recallEnd-performance.now())/1000));
    const counter=get('[data-recall-seconds]');
    if(counter && counter.textContent!==String(remaining)) {
      counter.textContent=String(remaining);
      get('[data-recall-unit]').textContent=remaining===1?'second':'seconds';
    }
    if(remaining===0 && !recallExpired) {
      recallExpired=true; media?.suspend(); schedule(0);
    }
  }
  function syncRecall() {
    const bar=get('.chat-recall-banner'), recall=view.recall;
    if(!recall) {
      bar.hidden=true; clearInterval(recallTimer); recallTimer=null; recallKey=null; recallExpired=false; return;
    }
    const until=performance.now()+Math.max(0,recall.deadline-recall.serverNow);
    if(recallKey!==recall.deadline) {
      recallKey=recall.deadline; recallEnd=until; recallExpired=false; bar.hidden=false;
      bar.innerHTML='<strong>Returning to town in <span data-recall-seconds></span> <span data-recall-unit>seconds</span></strong><span>'+(recall.endsDay?'Conversation rooms close as night begins.':'All conversation rooms will close.')+'</span>';
      clearInterval(recallTimer); recallTimer=setInterval(drawCountdown,200);
    } else recallEnd=Math.min(recallEnd,until);
    drawCountdown();
  }
  function mediaFallback() {
    media?.dispose(); media=null; mediaUnavailable=true;
    get('#table-media').innerHTML='<div class="chat-media-error"><p>Audio and video could not open.</p>'+btn('mediaRetry','Retry audio and video')+'</div>';
  }
  function confirmMedia() {
    if(recallExpired || !media) return;
    try { media.update(view); } catch { mediaFallback(); }
  }
  function attachMedia() {
    const panel=get('#table-media'); panel.replaceChildren();
    try { media=mountMedia(panel); mediaUnavailable=false; } catch { mediaFallback(); }
  }
  function render() {
    if(!active || !view) return;
    if(first) {
      root.innerHTML='<div class="botc-shell"><div class="botc-room-header"></div><div class="chat-recall-banner" role="status" hidden></div><section class="chat-inbox" aria-label="Your room invitations" aria-live="polite" hidden></section><section id="table-media" aria-label="Audio and video"></section><div class="botc-screen"></div><div class="botc-flash" role="status" hidden></div><dialog class="botc-dialog"></dialog></div>';
      first=false; document.title=view.title+' · Blood on the Clocktower'; attachMedia();
    }
    const screen=get('.botc-screen'), header=get('.botc-room-header');
    const focused=(screen.contains(document.activeElement)||header.contains(document.activeElement))?document.activeElement:null;
    const prev=focused?{act:focused.dataset.act,id:focused.dataset.id,key:focused.dataset.key}:null;
    const thread=get('.botc-thread'), scroll=thread?thread.scrollTop:null, atEnd=!thread||thread.scrollHeight-thread.scrollTop-thread.clientHeight<20;
    header.innerHTML=top();
    const invitations=chats.invitations();
    if(invitations!==lastInvitations) {
      const inbox=get('.chat-inbox'); inbox.hidden=!invitations; inbox.innerHTML=invitations;
      lastInvitations=invitations;
    }
    screen.innerHTML=chats.render()+'<div class="botc-layout">'+board()+consoleView()+'</div>';
    if(prev) Array.from(root.querySelectorAll('.botc-room-header [data-act],.botc-screen [data-act]')).find(el=>el.dataset.act===prev.act && el.dataset.id===prev.id && el.dataset.key===prev.key)?.focus({preventScroll:true});
    const freshThread=get('.botc-thread'); if(freshThread) freshThread.scrollTop=atEnd?freshThread.scrollHeight:scroll;
    syncRecall(); chats.refreshDialog(modal);
  }
  function open(kind,title,body,submitText='',style='botc-primary') {
    const dlg=get('.botc-dialog');
    const wasOpen=dlg.open;
    modal=kind;
    dlg.innerHTML='<form class="botc-fields"><div class="botc-dialog-top"><h2 id="botc-dialog-title">'+esc(title)+'</h2><button class="botc-iconbtn" type="button" data-act="dismiss" aria-label="Close">'+ico('close')+'</button></div>'+body+'<p class="botc-form-error" role="alert"></p>'+(submitText?'<button class="botc-btn '+style+'" type="submit">'+esc(submitText)+'</button>':'')+'</form>';
    dlg.setAttribute('aria-labelledby','botc-dialog-title');
    if(!wasOpen) dlg.showModal();
    dlg.oncancel=()=>{modal=null;};
  }
  function close() { const d=get('.botc-dialog'); if(d?.open) d.close(); modal=null; }
  function label(title,input) {return '<label class="botc-label"><span>'+esc(title)+'</span>'+input+'</label>';}
  function seatDialog(id) {
    const p=person(id); if(!p) return;
    selection=id; render();
    const n=view.players.indexOf(p);
    const summary='<p class="botc-caption">Seat '+(n+1)+' · '+(p.alive?'Alive':p.ghostVote?'Dead · One vote remaining':'Dead · Final vote spent')+'</p>';
    if(!host()) {open('seat',p.name,summary+(id===view.me.id?'<p>This is your seat.</p>':'')); return;}
    const tools=view.phase==='ended'?'':'<div class="botc-actions">'+btn('toSeat',ico('message')+' Message')+(view.phase==='lobby'?btn('move','Move seat','',view.players.length<2)+btn('remove','Remove seat','botc-danger'):btn('life',p.alive?'Mark dead':'Revive','botc-danger',!!view.ballot))+'</div>';
    open('assign',p.name,summary+label('True character','<input name="role" maxlength="80" value="'+esc(p.role)+'" placeholder="Character name">')+
      label('Character shown to player (optional)','<input name="shownRole" maxlength="80" value="'+esc(p.shownRole)+'" placeholder="Defaults to the true character">')+
      label('Storyteller notes','<textarea name="notes" maxlength="500" placeholder="Private reminders">'+esc(p.notes)+'</textarea>')+tools,view.phase==='ended'?'':'Save character');
  }
  function compose(id='') {
    const reachable=view.players;
    if(!reachable.length) return;
    open('message','Private message',(host()?label('Recipient','<select name="playerId">'+namesOptions(reachable,id)+'</select>'):'<p class="botc-muted">To your Storyteller, '+esc(view.hostName)+'.</p>')+label('Message','<textarea name="text" maxlength="400" rows="4" required placeholder="Write a private message…"></textarea>'),'Send message');
  }
  let rolePool=[];
  function readCharacters(text) {
    const chars=[];
    function add(name,ability='') {
      if(typeof name!=='string') return;
      name=name.trim(); if(!name || name.startsWith('_')) return;
      if(name.length>80) throw new Error('Keep character names to 80 characters or fewer.');
      if(typeof ability!=='string') ability='';
      if(ability.length>500) throw new Error('Keep each ability to 500 characters or fewer.');
      chars.push({name,ability:ability.trim()});
    }
    if(text.trimStart().startsWith('[')||text.trimStart().startsWith('{')) {
      let json; try{json=JSON.parse(text);}catch{throw new Error('The script JSON is invalid. Check the brackets and quotation marks.');}
      const arr=Array.isArray(json)?json:json.roles || json.characters || json.script;
      if(!Array.isArray(arr)) throw new Error('Provide a character list or a script JSON array.');
      for(const c of arr) {
        if(c && typeof c==='object' && c.id==='_meta') continue;
        if(typeof c==='string') add(c); else add(c?.name||c?.id,c?.ability);
      }
    } else text.split(/\r?\n/).forEach(name=>add(name));
    if(!chars.length) throw new Error('Enter at least one character name.');
    if(chars.length>80) throw new Error('Use a script with up to 80 character names.');
    return chars;
  }
  function pickDeal(characters) {
    rolePool=characters.map(c=>c.name);
    if(rolePool.length<view.players.length) throw new Error('Add at least '+view.players.length+' character names, one for each player.');
    open('deal','Choose characters','<p class="botc-muted">Select exactly '+view.players.length+' for this game. The selection is private. Dealing replaces all current character assignments and Storyteller notes.</p><div class="botc-choices">'+rolePool.map((role,i)=>'<label class="botc-choice"><input type="checkbox" name="roles" value="'+i+'"'+(rolePool.length===view.players.length?' checked':'')+'><span>'+esc(role)+'</span></label>').join('')+'</div>','Shuffle and deal');
  }
  function scriptFile() {
    return label('Import a file (optional)','<input type="file" name="scriptFile" accept=".json,.txt,application/json,text/plain">');
  }
  async function change(e) {
    const input=e.target;
    if(input.name==='chatInvitee' || input.name==='chatSize') {chats.selectionChanged(); return;}
    if(input.name!=='scriptFile') return;
    const file=input.files?.[0], dlg=get('.botc-dialog'), field=dlg?.querySelector('textarea');
    if(!file || !field) return;
    const error=dlg.querySelector('.botc-form-error');
    error.textContent='';
    if(file.size>800000) { error.textContent='Choose a script file smaller than 800 KB.'; return; }
    try {
      const raw=await file.text();
      if(!dlg.open || !field.isConnected) return;
      if(raw.length>200000) throw new Error('Use a script up to 200,000 characters long.');
      readCharacters(raw);
      field.value=raw;
    } catch(err) {
      if(dlg.open&&field.isConnected) error.textContent=err.message || 'This file could not be read.';
    }
  }
  function nomination() {
    const eligible=view.players.filter(p=>p.alive && !p.hasNominated);
    const available=view.players.filter(p=>!p.nominated);
    if(!eligible.length || !available.length) return;
    open('nominate','Open a nomination',(host()?label('Nominator','<select name="nominatorId">'+namesOptions(eligible)+'</select>'):'<p class="botc-muted">You can nominate once today.</p>')+label('Nominee','<select name="playerId">'+namesOptions(available)+'</select>'),'Open vote');
  }
  async function copy(text, codeOnly=false) {
    try {await navigator.clipboard.writeText(text); if(!active) return; close(); flash(codeOnly?'Room code copied.':'Room link copied.');}
    catch {open('copy','Invite friends to the live table',label(codeOnly?'Room code':'Live room invite link','<input readonly value="'+esc(text)+'">')); get('dialog input')?.select();}
  }
  function showLiveInvite() {
    open('invite','Invite friends to the live table','<p class="botc-muted">Friends can open Join with code, enter this code and their name, then select Join table.</p><div class="botc-invite-code" aria-label="Room code">'+esc(view.code)+'</div>'+
      btn('copyCode',ico('share')+' Copy room code','botc-primary')+label('Live room invite link','<input readonly value="'+esc(roomHref())+'">')+
      btn('copy',ico('share')+' Copy live room link'));
  }
  function click(e) {
    if(e.target===get('.botc-dialog') && e.target.open) {
      const b=e.target.getBoundingClientRect(); if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom) close();
      return;
    }
    const el=e.target.closest('[data-act]'); if(!el || el.disabled || busy || (el.closest('#table-media') && el.dataset.act!=='mediaRetry')) return;
    const act=el.dataset.act;
    if(act.startsWith('chat-')) {chats.click(el); return;}
    switch(act) {
      case 'back': leave(); break;
      case 'invite': showLiveInvite(); break;
      case 'copyCode': copy(view.code,true); break;
      case 'mediaRetry': if(mediaUnavailable) {attachMedia(); schedule(0);} break;
      case 'copy': copy(roomHref()); break;
      case 'settings':
        open('settings','Table settings','<p class="botc-caption">The table is saved in this browser. Return to the same browser to resume hosting.</p>'+(view.phase==='ended'?'':btn('end','End game…','botc-danger'))); break;
      case 'seat': seatDialog(el.dataset.id); break;
      case 'layout': list=!list; render(); break;
      case 'grimoire': grimoire=!grimoire; render(); break;
      case 'tab': tab=el.dataset.key; render(); break;
      case 'dismiss': close(); break;
      case 'reveal': reveal=!reveal; render(); break;
      case 'compose': compose(); break;
      case 'toSeat': compose(selection); break;
      case 'move': open('move','Move '+who(selection),label('New position in clockwise order','<select name="position">'+view.players.map((p,i)=>'<option value="'+i+'" '+(p.id===selection?'selected':'')+'>'+String(i+1)+(p.id===selection?' · current seat':'')+'</option>').join('')+'</select>'),'Move seat'); break;
      case 'remove': open('remove','Remove '+who(selection)+'?', '<p class="botc-muted">This frees their seat. They can use the room invite to join again before the first night.</p>','Remove from table','botc-danger'); break;
      case 'life': {
        const p=person(selection); if(!p) return;
        open('life',(p.alive?'Mark '+p.name+' dead?':'Revive '+p.name+'?'),'<p class="botc-muted">'+(view.phase==='night'?'Players will see the life change at dawn.':'Players will see the life change in the town square.')+'</p><input type="hidden" name="alive" value="'+(!p.alive)+'">',p.alive?'Mark dead':'Revive player'); break;
      }
      case 'editScript': {
        const shared=view.script || [];
        open('script','Publish a character script',scriptFile()+label('Character names or script JSON','<textarea name="script" rows="8" required maxlength="200000" placeholder="One name per line, or paste a script JSON array">'+esc(shared.length?JSON.stringify(shared,null,2):'')+'</textarea>')+'<p class="botc-caption">Publish the full list of possible characters. Include ability text in your JSON to show it here. You will select in-play characters separately.</p>','Publish to everyone'); break;
      }
      case 'deal':
        if(view.script?.length>=view.players.length) {pickDeal(view.script);break;}
        open('pool','Deal characters',scriptFile()+label('Character list','<textarea name="pool" rows="7" maxlength="200000" required placeholder="One character per line, or paste your script JSON"></textarea>')+'<p class="botc-caption">Bring your own character names. Next, choose '+view.players.length+' to shuffle and deal privately. A new deal replaces previous character assignments and notes.</p>','Choose characters'); break;
      case 'firstNight':
        open('firstNight','Begin the first night?','<p class="botc-muted">This closes the seating circle to new players. '+view.players.filter(p=>!!p.role).length+' of '+view.players.length+' seats have a character assigned.</p>','Begin night'); break;
      case 'day': send({type:'phase',phase:'day'}); break;
      case 'vote': if(view.ballot) send({type:'vote',yes:!view.ballot.myVote,ballotId:view.ballot.id}); break;
      case 'advanceVote': if(view.ballot) send({type:'advanceVote',ballotId:view.ballot.id,currentId:view.ballot.currentId}); break;
      case 'closeBallot': if(view.ballot) open('closeBallot','Finish counting?', '<input type="hidden" name="ballotId" value="'+esc(view.ballot.id)+'"><p class="botc-muted">Count all remaining hands as they are now and close this vote.</p>','Finish count'); break;
      case 'nominate': nomination(); break;
      case 'resolve': {
        const p=person(view.blockId);
        open('resolve','Close the day',p?label('Execution','<select name="execute"><option value="true">Execute '+esc(p.name)+'</option><option value="false">No execution</option></select>'):'<p class="botc-muted">Nobody is on the block. The town will go to sleep without an execution.</p>',view.chatRooms?.length?'Recall everyone and end day':'Begin next night'); break;
      }
      case 'end': open('end','End this game',label('Result to announce','<input name="outcome" required maxlength="120" placeholder="Who won?">')+'<p class="botc-caption">This closes play for everyone at the table.</p>','Announce result','botc-danger'); break;
      case 'reset': open('reset','Prepare another game?', '<p class="botc-muted">Everyone keeps their seat. The new game starts with fresh characters, votes, private messages and history.</p>','Open new game'); break;
    }
  }
  async function submit(e) {
    if(!e.target.closest('.botc-dialog')) return;
    e.preventDefault(); if(busy) return;
    const form=e.target, data=new FormData(form), val=k=>String(data.get(k)??'').trim();
    switch(modal) {
      case 'createChat':
      case 'reviewChat': chats.submit(modal,form,data); break;
      case 'assign': send({type:'assign',playerId:selection,role:val('role'),shownRole:val('shownRole'),notes:val('notes')},'Character saved.'); break;
      case 'message': send({type:'message',...(host()?{playerId:val('playerId')}:{}),text:val('text')},'Private message delivered.'); break;
      case 'script': {
        let characters; try{characters=readCharacters(val('script'));}catch(err){get('.botc-form-error').textContent=err.message;return;}
        send({type:'script',characters},'Public script published.'); break;
      }
      case 'pool': {
        try { pickDeal(readCharacters(val('pool'))); }catch(err) {get('.botc-form-error').textContent=err.message;}
        break;
      }
      case 'deal': {
        const roles=data.getAll('roles').map(i=>rolePool[Number(i)]);
        if(roles.length!==view.players.length){get('.botc-form-error').textContent='Choose '+view.players.length+' characters. You selected '+roles.length+'.';return;}
        send({type:'deal',roles},'Characters dealt privately.'); break;
      }
      case 'firstNight': send({type:'phase',phase:'night'}); break;
      case 'move': {
        const order=view.players.filter(p=>p.id!==selection).map(p=>p.id);
        order.splice(Number(val('position')),0,selection); send({type:'reorder',order},'Seating updated.'); break;
      }
      case 'remove': send({type:'remove',playerId:selection},'Seat removed.');break;
      case 'life': send({type:'life',playerId:selection,alive:val('alive')==='true'},'Life state updated.');break;
      case 'nominate': send({type:'nominate',playerId:val('playerId'),...(host()?{nominatorId:val('nominatorId')}:{})});break;
      case 'closeBallot': if(String(view.ballot?.id)!==val('ballotId')){close();flash('The vote has already changed.');break;} send({type:'closeBallot',ballotId:view.ballot.id});break;
      case 'resolve': send({type:'resolve',execute:val('execute')==='true'});break;
      case 'end': send({type:'end',outcome:val('outcome')});break;
      case 'reset': reveal=false; grimoire=false; seenMessages.clear(); send({type:'reset'});break;
    }
  }
  root.addEventListener('click',click); root.addEventListener('submit',submit); root.addEventListener('change',change);
  document.addEventListener('visibilitychange',visibility);
  if(view){render(); confirmMedia(); schedule();} else refresh();
}
