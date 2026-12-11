import test from 'node:test';
import assert from 'node:assert/strict';
import {mountMedia} from '../docs/media.js';

class NodeStub extends EventTarget {
  constructor() {super();this.children=[];this.dataset={};}
  append(...nodes) {this.children.push(...nodes);}
  setAttribute() {}
  remove() {}
  action(key) {
    if(this.dataset.mediaAction===key)return this;
    for(const child of this.children) {
      const match=child.action(key);
      if(match)return match;
    }
  }
}
function deferred() {
  let resolve;
  const promise=new Promise(finish=>{resolve=finish;});
  return {promise,resolve};
}
async function publisherAddress(secret,seat) {
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const mac=await crypto.subtle.sign('HMAC',key,encoder.encode(JSON.stringify(['clocktower-media-v1','seat',seat])));
  return 's'+Buffer.from(mac).toString('hex').slice(0,40)+'_123456789abcdef0';
}
test('a seat admitted during call setup can be viewed from the first room listing', {timeout:4000}, async()=>{
  const oldWindow=globalThis.window,oldDocument=globalThis.document,oldSecure=globalThis.isSecureContext;
  const originalDevices=Object.getOwnPropertyDescriptor(navigator,'mediaDevices');
  const container=new NodeStub();
  globalThis.window=Object.assign(new EventTarget(),{RTCPeerConnection:class {}});
  globalThis.document={createElement:()=>new NodeStub()};
  globalThis.isSecureContext=true;
  Object.defineProperty(navigator,'mediaDevices',{value:{},configurable:true});

  const began=deferred(),connect=deferred(),received=deferred();
  const secret='regression-test-room-secret';
  const address=await publisherAddress(secret,'Birch');
  const outsider=await publisherAddress(secret,'Unseated');
  const viewed=[];
  class Sdk extends EventTarget {
    async connect(){began.resolve();await connect.promise;}
    async joinRoom(){this.dispatchEvent(new CustomEvent('listing',{detail:{list:[address,outsider]}}));}
    async view(id){viewed.push(id);received.resolve();return null;}
    async disconnect(){}
  }
  const view=members=>({
    me:{id:'Aster',name:'Aster'},
    mediaAccess:{roomId:'side',roomName:'Side room',observer:false,secret,participants:members.map(id=>({id,name:id}))}
  });
  const controller=mountMedia(container,{loadSdk:async()=>Sdk});
  let timeout;
  try {
    controller.update(view(['Aster']));
    container.action('join').dispatchEvent(new Event('click'));
    await began.promise;
    controller.update(view(['Aster','Birch']));
    connect.resolve();
    await Promise.race([received.promise,new Promise((_,reject)=>{
      timeout=setTimeout(()=>reject(new Error('Admitted publisher never received a view request')),800);
    })]);
    assert.deepEqual(viewed,[address]);
  } finally {
    clearTimeout(timeout);controller.dispose();
    if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;
    if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;
    if(oldSecure===undefined)delete globalThis.isSecureContext;else globalThis.isSecureContext=oldSecure;
    if(originalDevices)Object.defineProperty(navigator,'mediaDevices',originalDevices);
    else delete navigator.mediaDevices;
  }
});
