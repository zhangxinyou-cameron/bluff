const test=require('node:test');
const assert=require('node:assert/strict');
const {startRoutes}=require('../routes');
const {RoomManager}=require('../room-manager');
const {network}=require('../handoff');
const {EventEmitter}=require('node:events');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('Only verified endpoints are selected, with manual override and fallback',async t=>{
  let state,stopped=0;
  const handlers={};
  const pool=startRoutes({launch(name,ready,failed){
    handlers[name]={ready,failed};return ()=>stopped++;
  },log(){},update:v=>state=v,check:async url=>url.endsWith('a')?350:80});
  t.after(()=>pool.stop());
  handlers.Cloudflare.failed('限流 429');
  handlers.Pinggy.ready('https://a');
  assert.equal(state.url,'');
  await flush();assert.equal(state.url,'https://a');
  handlers['localhost.run'].ready('https://b');
  await flush();assert.equal(state.url,'https://b');
  assert.throws(()=>pool.select('Cloudflare'));
  pool.select('Pinggy');assert.equal(state.url,'https://a');
  handlers.Pinggy.failed('exit');assert.equal(state.url,'https://b');
  pool.stop();assert.equal(stopped,3);
});

test('Only affected rooms pause, preserving action, reveal and vote timers',()=>{
  const at=Date.now();
  const room={game:{runoutVote:{expiresAt:at+100},peekRequests:[{status:'pending',expiresAt:at+30}]},
    people:new Map([[0,{id:0,connected:true,routeUrl:'a'}],[1,{id:1,connected:true,routeUrl:'b'}]]),
    deadline:at+3000,aiDue:at+10,blockedUntil:at+11,presentation:{startedAt:at,until:at+11}};
  const other={game:{},people:new Map([[1,{id:1,connected:true,routeUrl:'b'}]])};
  const m=Object.assign(Object.create(RoomManager.prototype),{games:new Map([[1,room],[2,other]]),publish(){},tryStart(){}});
  m.protectRoute('a');
  const pause=room.networkHold.at;
  assert.deepEqual([...room.networkHold.waiting],[0]);assert.equal(other.networkHold,undefined);
  assert.ok(m.checkHold(room,pause+44999));assert.equal(room.networkHold.resumeAt,0);
  assert.ok(m.checkHold(room,pause+45000));assert.equal(room.networkHold.resumeAt,pause+48000);
  m.checkHold(room,pause+48000);
  assert.equal(room.networkHold,undefined);
  assert.equal(room.deadline,at+51000);assert.equal(room.aiDue,at+48010);
  assert.equal(room.presentation.until,at+48011);assert.equal(room.game.runoutVote.expiresAt,at+48100);
  assert.equal(room.game.peekRequests[0].expiresAt,at+48030);
});

test('A transfer requires the correct origin, host, seat and a live session, and cannot be replayed',()=>{
  const server=new EventEmitter(),until=Date.now()+90000;
  let items,accepted=0,rejected=0;
  const seat={uid:'u',token:'seat',connected:true};
  const ws={uid:'u',roomCode:'123456',seatId:0,accountToken:'a',accessKey:'b',readyState:1,send:s=>items=JSON.parse(s).items};
  const room={code:ws.roomCode,people:new Map([[0,seat]])};
  const m={games:new Map([[room.code,room]]),connections:new Map([[room.code,new Map([[0,ws]])]])};
  const wss={clients:[],handleUpgrade(){accepted++;}};
  const login={uid:'u',expires:until,gateKey:'b'};
  const n=network({server,wss,manager:m,accounts:()=>({sessions:new Map([['a',login]])}),access:{sessions:new Map([['b',until]])}});
  n.update({url:'https://a',lines:[{name:'a',url:'https://a'},{name:'b',url:'https://b'}]});
  n.joined(ws,{headers:{host:'a',origin:'https://a'}});
  const attempt=(host='b',origin='https://a')=>n.upgrade({url:'/_river/move',headers:{host,origin,'sec-websocket-protocol':'river, '+items[1].key}},{destroy(){rejected++;}});
  attempt('a');attempt('b','https://c');
  seat.retired=true;attempt();seat.retired=false;
  login.expires=0;attempt();login.expires=until;
  assert.equal(accepted,0);attempt();attempt();
  assert.equal(accepted,1);assert.equal(rejected,5);
  server.emit('close');
});
