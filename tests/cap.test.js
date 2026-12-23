const {test}=require('node:test'),assert=require('node:assert/strict');
const E=require('../public/poker-engine'),AI=require('../poker-ai');
const {RoomManager}=require('../room-manager');
function table(stacks,cap,blindMode='standard'){
  const g=E.createGame(stacks.map((chips,id)=>({id,chips})),20,{allInBB:cap,blindMode,runTwiceEnabled:true});
  assert.ok(E.startHand(g));return g;
}
function act(g,action,amount){
  const p=g.players[g.currentPlayerIndex];
  assert.ok(E.applyAction(g,p.id,action,amount).ok);
  return p;
}
test('prior streets count, oversized raises fail and the cap resets next hand',()=>{
  const g=table([2000,2000],50);
  act(g,'raise',300);act(g,'call');assert.equal(g.phase,'flop');
  const me=g.players[g.currentPlayerIndex];
  assert.equal(E.available(g,me),700);
  assert.equal(AI.observe(g,me.id).players[me.id].chips,700);
  assert.equal(E.applyAction(g,me.id,'raise',701).ok,false);
  assert.equal(act(g,'raise',700).allIn,true);
  assert.equal(act(g,'call').allIn,true);
  assert.equal(g.pot,2000);assert.equal(g.phase,'runout_vote');
  assert.ok(E.resolveRunout(g,true));
  for(const p of g.players){assert.ok(p.chips>=1000);E.confirmNextHand(g,p.id,g.handNumber);}
  assert.ok(E.startHand(g));
  for(const p of g.players)assert.equal(p.totalBet+E.available(g,p),1000);
});
test('short stacks split a capped pot and excess is refunded',()=>{
  const g=table([2000,120,2000],10);
  act(g,'allin');act(g,'allin');act(g,'call');E.resolveRunout(g,false);
  assert.deepEqual(g.pots.map(p=>p.amount),[360,160]);
  const heads=table([2000,95],10);
  act(heads,'allin');act(heads,'call');E.resolveRunout(heads,false);
  assert.equal(heads.pots[0].amount,190);assert.ok(heads.players[0].chips>=1905);
});
test('2 to 8 players across all blinds keep their reserve even after double boards',()=>{
  for(const mode of ['standard','ante','position'])for(let n=2;n<=8;n++)for(const cap of [2,5,50]){
    const g=table(Array(n).fill(2000),cap,mode);
    for(let i=0;i<n&&E.betting(g);i++)act(g,'allin');
    assert.equal(g.phase,'runout_vote');assert.equal(g.pot,n*cap*20);
    for(const p of g.players)assert.equal(p.chips,2000-cap*20);
    E.resolveRunout(g,true);
    assert.equal(g.players.reduce((s,p)=>s+p.chips,0),2000*n);
  }
});
test('host only, validated, visible and event amounts exclude reserved chips',t=>{
  const m=new RoomManager(new Map());t.after(()=>m.dispose());
  m.join({readyState:1,send(){},close(){}},{roomCode:'456789',seatId:0,name:'Host'});
  const r=m.games.get('456789'),host=r.people.get(0);
  const set=(allInBB,user=host)=>m.command(r,user,{type:'roomSettings',settings:{...r.settings,allInBB},aiSlots:{1:true}});
  assert.ok(!set(10,{id:1}).ok);
  for(const v of [0,1,3.5,'50',1000001])assert.ok(!set(v).ok);
  assert.ok(set(10).ok);assert.ok(m.command(r,host,{type:'startGame'}).ok);
  assert.equal(m.serialize(r,0).allInBB,10);assert.ok(!set(null).ok);
  const g=r.game,p=g.players[g.currentPlayerIndex],paid=200-p.totalBet;
  assert.ok(m.act(r,p.id,'allin').ok);
  const event=r.history.find(e=>e.kind==='action');
  assert.equal(event.amount,paid);assert.ok(event.shoved);
});
test('manual raise or push at each street reaches the same limit including earlier calls',()=>{
  for(const phase of ['pre_flop','flop','turn','river'])for(const action of ['allin','raise']){
    const g=table([5000,5000],100);
    if(phase!=='pre_flop'){act(g,'raise',300);act(g,'call');}
    while(g.phase!==phase){act(g,'check');act(g,'check');}
    const player=act(g,action,phase==='pre_flop'?2000:1700);
    assert.equal(player.totalBet,2000);
    assert.equal(player.chips,3000);
    assert.ok(player.allIn);
    const other=act(g,'call');assert.ok(other.allIn);
    if(g.phase==='runout_vote')E.resolveRunout(g,false);
    assert.equal(g.pots[0].amount,4000);
  }
});
