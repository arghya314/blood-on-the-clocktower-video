// Only the room directory is public. Connection credentials belong to the media component.
export function conversationControls({getView, esc, btn, label, open, close, send, flash, root}) {
  let reviewedId = null;
  const roomById = (v,id) => (v.chatRooms || []).find(r=>r.id===id);
  const nameOf = (v,id) => id==='host' ? v.hostName+' (Storyteller)' : v.players.find(p=>p.id===id)?.name || 'Unknown seat';
  const locationOf = (v,id) => (v.chatRooms || []).find(r=>r.memberIds.includes(id))?.name || 'Town square';
  const people = (v,ids) => ids.length ? ids.map(id=>esc(nameOf(v,id))).join(', ') : 'None';
  const eligible = v => v.players.filter(p=>p.id!==v.me.id && v.chatEligibleIds.includes(p.id));
  const freeSeats = r => Math.max(0,r.capacity-r.memberIds.filter(id=>id!=='host').length);
  const active = v => v.phase==='day' && v.chatOpen && !v.recall && !v.ballot;

  function roomButton(action, roomId, text, style='') {
    return '<button type="button" class="botc-btn '+style+'" data-act="'+action+'" data-id="'+esc(roomId)+'">'+esc(text)+'</button>';
  }
  function roomDetails(v,r) {
    return '<dl class="chat-people"><dt>In room</dt><dd>'+people(v,r.memberIds)+'</dd><dt>Invited</dt><dd>'+people(v,r.invitedIds)+'</dd></dl>';
  }
  function roomCard(v,r) {
    const inside=r.memberIds.includes(v.me.id), pending=r.pendingIds.includes(v.me.id);
    const watching=v.me.isHost && v.me.monitorRoomId===r.id;
    const names=roomDetails(v,r);
    let actions='';
    if(v.me.isHost) {
      if(!watching && !inside) actions+=roomButton('chat-observe',r.id,'Observe silently','botc-primary');
      if(active(v) && !inside) actions+=roomButton('chat-enter',r.id,'Enter openly');
      if(active(v) && inside) actions+=roomButton('chat-leave','town','Return to town');
    } else if(active(v) && pending && !inside) {
      actions+=roomButton('chat-review',r.id,'Review invitation','botc-primary');
    } else if(active(v) && inside) actions+=roomButton('chat-leave','town','Return to town');
    const count=r.memberIds.filter(id=>id!=='host').length;
    const state=(watching?' · Observing':inside?' · You are here':pending?' · You’re invited':'')+(freeSeats(r)===0?' · Full':'');
    return '<article class="chat-card'+(inside||pending||watching?' chat-emphasis':'')+'" aria-label="'+esc(r.name)+'"><div class="chat-card-head"><h3>'+esc(r.name)+'</h3><span>'+count+' / '+r.capacity+'</span></div><p class="chat-byline">Opened by '+esc(nameOf(v,r.creatorId))+state+'</p>'+names+(actions?'<div class="botc-actions">'+actions+'</div>':'')+'</article>';
  }
  function render() {
    const v=getView();
    if(v.phase!=='day') return '';
    const rooms=v.chatRooms || [], town=v.townIds || [], monitor=v.me.monitorRoomId;
    const openRooms=active(v);
    const headingAction=openRooms && !v.me.isHost
      ? btn('chat-create','Create room','botc-primary',eligible(v).length===0)
      : openRooms && v.me.isHost ? btn('chat-recall','Recall everyone','botc-primary') : '';
    const monitorInfo=monitor ? '<div class="chat-monitor"><span>You are observing <strong>'+esc(roomById(v,monitor)?.name || 'Town square')+'</strong> silently.</span>'+btn('chat-unmonitor','Stop observing','botc-quiet')+'</div>' : '';
    const townObs=v.me.isHost && v.me.roomId!=='town' && monitor!=='town' ? roomButton('chat-observe','town','Observe silently') : '';
    const townCard='<article class="chat-card" aria-label="Town square"><div class="chat-card-head"><h3>Town square</h3><span>'+town.length+' present</span></div><p class="chat-byline">'+(v.me.roomId==='town'?'You are here':'Main room')+'</p><dl class="chat-people"><dt>In room</dt><dd>'+people(v,town)+'</dd></dl>'+(townObs?'<div class="botc-actions">'+townObs+'</div>':'')+'</article>';
    const hint=!openRooms&&!v.recall?'<p class="chat-summary">The town is gathered for the rest of this day.</p>':'';
    return '<section class="chat-directory" aria-label="Conversation rooms"><header class="chat-directory-head"><div><p class="botc-eyebrow">DAY '+v.day+'</p><h2>Conversation rooms</h2></div>'+headingAction+'</header>'+monitorInfo+hint+'<div class="chat-grid">'+townCard+rooms.map(r=>roomCard(v,r)).join('')+'</div></section>';
  }
  function invitations() {
    const v=getView();
    if(!active(v) || v.me.isHost) return '';
    return (v.chatRooms || []).filter(r=>r.pendingIds.includes(v.me.id)).map(r=>'<div class="chat-incoming"><span><strong>'+esc(nameOf(v,r.creatorId))+'</strong> invited you to <strong>'+esc(r.name)+'</strong>.</span><button type="button" class="botc-btn" data-act="chat-review" data-id="'+esc(r.id)+'" aria-label="Review invitation to '+esc(r.name)+'">Review invitation</button></div>').join('');
  }
  function createForm() {
    const v=getView(), choices=eligible(v);
    if(!active(v) || v.me.isHost || !choices.length) return;
    const candidates=choices.map(p=>'<label class="botc-choice"><input type="checkbox" name="chatInvitee" value="'+esc(p.id)+'" aria-label="'+esc(p.name)+'"><span>'+esc(p.name)+' <small>· '+esc(locationOf(v,p.id))+'</small></span></label>').join('');
    const moving=v.me.roomId!=='town'?'<p class="botc-caption">Creating a room moves you out of '+esc(locationOf(v,v.me.id))+'.</p>':'';
    open('createChat','Create conversation room',label('Room name','<input name="chatName" maxlength="48" required autocomplete="off" placeholder="Room name">')+
      label('Room size (including you)','<input name="chatSize" type="number" min="2" max="25" value="2" required>')+
      '<fieldset class="chat-chooser"><legend>Invite players</legend><p class="botc-caption" data-chat-selection></p><div class="botc-choices">'+candidates+'</div></fieldset>'+moving,'Create room');
    selectionChanged();
  }
  function selectionChanged() {
    const form=root.querySelector('dialog[open] form'), counter=form?.querySelector('[data-chat-selection]');
    if(!counter) return;
    const count=form.querySelectorAll('[name="chatInvitee"]:checked').length;
    counter.textContent=count+' selected. Invite at least one player. Invitees can enter while seats are available.';
    const error=form.querySelector('.botc-form-error'); if(error) error.textContent='';
  }
  function review(v,r) {
    if(!active(v) || !r?.pendingIds.includes(v.me.id)) return;
    reviewedId=r.id;
    open('reviewChat','Invitation to '+r.name,'<div data-chat-review></div><div class="botc-actions">'+btn('chat-decline','Decline invitation')+'</div>','Join room');
    refreshDialog('reviewChat');
  }
  function refreshDialog(kind) {
    if(kind!=='createChat' && kind!=='reviewChat') return;
    const v=getView();
    if(!active(v)) {close(); flash('Conversation rooms have closed.'); return;}
    if(kind==='createChat') return;
    const r=roomById(v,reviewedId), detail=root.querySelector('[data-chat-review]');
    if(!r || !r.pendingIds.includes(v.me.id)) {close();flash('This invitation is no longer open.');return;}
    if(!detail) return;
    const available=freeSeats(r);
    const space=available===0?'The room is full. You can join when a seat opens.':available+(available===1?' seat is open.':' seats are open.');
    const body='<p class="botc-muted">'+esc(nameOf(v,r.creatorId))+' invited you to a room for '+r.capacity+' players. '+space+'</p>'+roomDetails(v,r)+
      '<p class="botc-caption">Joining moves you from '+esc(locationOf(v,v.me.id))+' to '+esc(r.name)+'.</p>';
    if(detail.innerHTML!==body) detail.innerHTML=body;
    const confirm=detail.closest('form').querySelector('[type="submit"]'); if(confirm) confirm.disabled=available===0;
  }
  function click(el) {
    const v=getView(), id=el.dataset.id;
    switch(el.dataset.act) {
      case 'chat-create': createForm(); break;
      case 'chat-review': review(v,roomById(v,id)); break;
      case 'chat-decline': send({type:'declineChat',roomId:reviewedId}); break;
      case 'chat-enter': send({type:'joinChat',roomId:id}); break;
      case 'chat-observe': send({type:'monitorChat',roomId:id}); break;
      case 'chat-unmonitor': send({type:'monitorChat',roomId:null}); break;
      case 'chat-leave': send({type:'leaveChat'}); break;
      case 'chat-recall': send({type:'recallChats'}); break;
    }
  }
  function submit(kind,form,data) {
    if(kind==='reviewChat') {send({type:'joinChat',roomId:reviewedId});return;}
    const inviteeIds=data.getAll('chatInvitee');
    if(!inviteeIds.length) {
      form.querySelector('.botc-form-error').textContent='Choose at least one player to invite.';
      return;
    }
    send({type:'createChat',name:String(data.get('chatName')).trim(),capacity:Number(data.get('chatSize')),inviteeIds});
  }
  return {render,invitations,click,submit,selectionChanged,refreshDialog};
}
