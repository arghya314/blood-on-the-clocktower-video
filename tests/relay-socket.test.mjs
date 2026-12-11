import test from 'node:test';
import assert from 'node:assert/strict';
import {RelayPeer} from '../docs/relay-socket.js';

// A local, ordered message broker with the same presence and direct-message
// envelope as Itty Sockets. It records exactly what the network would receive.
function broker({duplicateDelivery = false} = {}) {
  const sockets = new Map();
  const packets = [];
  let ids = 0;
  class Socket {
    constructor(address) {
      const url = new URL(address);
      this.room = url.pathname;
      this.alias = url.searchParams.get('alias');
      this.uid = 'socket-' + (++ids);
      this.readyState = 0;
      this.bufferedAmount = 0;
      queueMicrotask(() => {
        if (this.readyState === 3) return;
        this.readyState = 1;
        sockets.set(this.uid, this);
        const users = [...sockets.values()].filter(s => s.room === this.room)
          .map(s => ({uid:s.uid, alias:s.alias, self:s === this}));
        this.deliver({type:'join', uid:this.uid, self:true, users});
      });
    }
    deliver(envelope) {
      const data = JSON.stringify(envelope);
      queueMicrotask(() => {if (this.readyState === 1) this.onmessage?.({data});});
    }
    send(raw) {
      assert.equal(this.readyState, 1);
      const parts = /^\x1f([^\x1f]+)\x1f([\s\S]+)$/.exec(raw);
      assert.ok(parts, 'Expected direct-message framing');
      const target = sockets.get(parts[1]);
      assert.ok(target && target.room === this.room, 'Recipient belongs to this room');
      const message = JSON.parse(parts[2]);
      packets.push({from:this.uid, to:target.uid, raw, message});
      const envelope = {uid:this.uid, date:new Date().toISOString(), message};
      target.deliver(envelope);
      if (duplicateDelivery && message.op === 'frame') target.deliver(envelope);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      sockets.delete(this.uid);
      for (const socket of sockets.values()) {
        if (socket.room === this.room) socket.deliver({type:'leave', uid:this.uid});
      }
    }
  }
  return {Socket, packets};
}

function nextEvent(target, name) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for ' + name)), 2500);
    target.on(name, value => {clearTimeout(timeout); resolve(value);});
    target.on('error', error => {clearTimeout(timeout); reject(error);});
  });
}
async function onlineHost(t, net) {
  const host = new RelayPeer('botc-test-room', {host:true, WebSocket:net.Socket});
  t.after(() => host.destroy());
  await nextEvent(host, 'open');
  return host;
}
async function connectGuest(t, net, host, id) {
  const guest = new RelayPeer(id, {host:false, WebSocket:net.Socket});
  t.after(() => guest.destroy());
  await nextEvent(guest,'open');
  const incoming = nextEvent(host,'connection');
  const toHost = guest.connect(host.id);
  await nextEvent(toHost,'open');
  return {guest, toHost, toGuest:await incoming};
}

test('separate relay recipients exchange private messages with distinct bound channels', async t => {
  const net = broker();
  const host = await onlineHost(t,net);
  const a = await connectGuest(t,net,host,'guest-a');
  const b = await connectGuest(t,net,host,'guest-b');
  assert.equal(a.toHost.binding,a.toGuest.binding);
  assert.equal(b.toHost.binding,b.toGuest.binding);
  assert.notEqual(a.toHost.binding,b.toHost.binding);

  const uniqueValues = ['private-material-a', 'private-material-b', 'only-the-storyteller-receives-this'];
  const one = {kind:'reply',body:{role:uniqueValues[0]}};
  const two = {kind:'reply',body:{role:uniqueValues[1]}};
  const answer = {kind:'rpc',token:uniqueValues[2]};
  const received = Promise.all([nextEvent(a.toHost,'data'), nextEvent(b.toHost,'data'), nextEvent(a.toGuest,'data')]);
  a.toGuest.send(one);
  b.toGuest.send(two);
  a.toHost.send(answer);
  assert.deepEqual(await received,[one,two,answer]);
  const frames = net.packets.filter(p => p.message.op === 'frame');
  assert.equal(frames.length,3);
  assert.equal(new Set(frames.map(p => p.to)).size,3);
  for (const value of uniqueValues) {
    for (const {raw} of net.packets) assert.ok(!raw.includes(value), 'Private values stay inside ciphertext');
  }
  for (const packet of frames) {
    assert.deepEqual(Object.keys(packet.message).sort(), ['v','op','cid','seq','last','goodbye','body'].sort());
    assert.match(packet.message.body,/^[A-Za-z0-9_-]+$/);
  }
});

test('chunked UTF-8 payloads and consecutive messages survive routine broker redelivery in order', async t => {
  const net = broker({duplicateDelivery:true});
  const host = await onlineHost(t,net);
  const {toHost,toGuest} = await connectGuest(t,net,host,'guest');
  const first = {snapshot:'ঘড়ি🔔'.repeat(7500)};
  const followup = {type:'vote-count', raised:2};
  const received = [];
  const completed = new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('Incomplete table snapshot')),2500);
    toGuest.on('data', value => {
      received.push(value);
      if (value.type === followup.type) {clearTimeout(timer); resolve();}
    });
  });
  toHost.send(first);
  toHost.send(followup);
  await completed;
  const ack = nextEvent(toHost,'data');
  toGuest.send({type:'received',length:received[0].snapshot.length});
  assert.deepEqual(await ack,{type:'received',length:first.snapshot.length});
  assert.deepEqual(received,[first,followup]);
  const frames = net.packets.filter(p => p.message.op === 'frame' && p.message.cid === toHost.cid && p.to === host.uid);
  assert.ok(frames.length >= 4);
  assert.deepEqual(frames.map(p=>p.message.seq),frames.map((_,i)=>i+1));
});

test('rejoining the same room uses a fresh channel binding, with new ciphertext for the same message', async t => {
  const net = broker();
  const host = await onlineHost(t,net);
  const first = await connectGuest(t,net,host,'guest-stable-name');
  const note = {text:'A private update'};
  const before = nextEvent(first.toGuest,'data');
  first.toHost.send(note);
  assert.deepEqual(await before,note);
  const closed = nextEvent(first.toGuest,'close');
  first.guest.destroy();
  await closed;
  const again = await connectGuest(t,net,host,'guest-stable-name');
  assert.notEqual(again.toHost.binding,first.toHost.binding);
  assert.notEqual(again.toHost.cid,first.toHost.cid);
  const after = nextEvent(again.toGuest,'data');
  again.toHost.send(note);
  assert.deepEqual(await after,note);
  const frames = net.packets.filter(p => p.message.op === 'frame' && p.to === host.uid);
  assert.equal(frames.length,2);
  assert.equal(frames[0].message.seq,1);
  assert.equal(frames[1].message.seq,1);
  assert.notEqual(frames[0].message.body,frames[1].message.body);
});

test('a fingerprinted table invite carries private roles over the real encrypted adapter', async t => {
  const {createTableTransport} = await import('../docs/transport.js');
  const net = broker();
  const peers = [];
  class TestPeer extends RelayPeer {
    constructor(id, options) {super(id, {...options,WebSocket:net.Socket}); peers.push(this);}
  }
  t.after(() => {for (const peer of peers) peer.destroy();});
  function browser(href) {
    const store = new Map();
    return createTableTransport({location:{href},RelayPeer:TestPeer,localStorage:{
      getItem:k=>store.get(k) ?? null, setItem:(k,v)=>store.set(k,v),
    }});
  }
  async function request(browser, path, body, token) {
    const response = await browser.tableFetch(path, {
      method:body ? 'POST' : 'GET', body:body ? JSON.stringify(body) : undefined,
      headers:token ? {Authorization:'Bearer ' + token} : {},
    });
    const result = await response.json();
    assert.ok(response.ok, result.error);
    return result;
  }
  const host = browser('https://table.example/game/');
  const room = await request(host,'/api/rooms',{name:'Storyteller',relayTable:true});
  const invite = host.inviteUrl(room.code);
  assert.ok(new URL(invite).hash.startsWith('#key='));
  const guest = browser(invite);
  const path = '/api/rooms/' + room.code;
  const player = await request(guest,path+'/join',{name:'Private seat name'});
  await request(host,path+'/action',{type:'assign',playerId:player.view.me.id,role:'Private role for this seat'},room.token);
  const result = await request(guest,path,undefined,player.token);
  assert.equal(result.view.me.role,'Private role for this seat');
  const log = net.packets.map(p=>p.raw).join('\n');
  for (const secret of [player.token,room.token,'Private seat name','Private role for this seat']) {
    assert.ok(!log.includes(secret), 'Broker received only encrypted table RPCs');
  }
});
