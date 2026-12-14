const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {SkinShop}=require('../skin-shop');
const {MatchStats,empty}=require('../match-stats');
const E=require('../public/poker-engine');

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'river-shop-'));
  t.after(()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));fs.rmSync(root,{force:true,recursive:true});});
  const accounts={byUid:new Map([['alice',{}],['bob',{}]])};
  const shop=new SkinShop(root,accounts);
  const stats=new MatchStats(root);stats.shop=shop;
  let index=0;
  function play(profit,blind=20,league=true){
    const game=E.createGame([0,1].map(id=>({id,chips:5000})),blind,{allowBuyIn:true});
    game.players[0].chips+=profit+400;game.players[0].bankDebt=400;
    game.players[1].chips-=profit;game.phase='tournament_over';
    const room={game,settings:{},leagueMatch:league?{id:'round-'+(++index),leagueCode:'12345678'}:null};
    stats.open(room,[]);
    room.statistics.hands=4;
    for(const [id,uid] of ['alice','bob'].entries())room.statistics.players.set(id,{uid,hands:4,metrics:empty()});
    stats.finish(room);
    return stats.matches.get(room.reportId);
  }
  return {root,shop,accounts,stats,play};
}
test('league rewards per completed room use net BB after loans, never round up or carry remainders',t=>{
  const {shop,play}=fixture(t);
  play(299);play(299);play(1400,20,false);
  assert.equal(shop.state('alice').balance,0);
  const a=play(300),b=play(1200,40),c=play(-300);
  assert.equal(a.coinVersion,2);
  assert.equal(a.players.find(p=>p.uid==='alice').bb,15);
  assert.equal(shop.receipt('alice',a.id).earned,1);
  assert.equal(shop.receipt('alice',b.id).earned,2);
  assert.equal(shop.state('alice').balance,3);
  assert.equal(shop.receipt('bob',c.id).earned,1);
  for(const patch of [{status:'running'},{coinVersion:undefined},{voidReason:'invalid'},{leagueCode:null}]){
    shop.reconcile({...b,id:'test',...patch});
  }
  shop.reconcile({...b,id:'other',players:[{uid:'alice',hands:0,bb:60},{uid:'bot',hands:4,bb:50}]});
  assert.equal(shop.state('alice').balance,3);assert.equal(shop.wallets.has('bot'),false);
});
test('receipts survive retries and restart, compensate voids once, and survive archive removal',async t=>{
  const {root,accounts,shop,stats,play}=fixture(t);
  const a=play(900);
  const next=new SkinShop(root,accounts),stored=new MatchStats(root);
  await stored.archive.backfill;
  for(const m of stored.matches.values()){next.reconcile(m);next.reconcile(m);}
  assert.equal(next.state('alice').balance,3);
  const item=(await shop.catalog('alice',true)).items.find(item=>item.price===2);
  await shop.change('alice',{action:'buy',...item});
  stats.save({...a,voidReason:'invalid'});stats.save({...a,voidReason:'invalid'});
  assert.equal(shop.state('alice').balance,-2);
  const b=play(1200);
  assert.equal(shop.state('alice').balance,2);
  stats.deleteMatches([a.id,b.id]);
  assert.equal(new SkinShop(root,accounts).state('alice').balance,2);
});
test('replaying historical and new reports uses their original reward thresholds',async t=>{
  const {root,accounts,shop,stats,play}=fixture(t);
  const current=play(900);
  const historical={...current,id:'legacy-reward',coinVersion:1};
  stats.save(historical);
  assert.equal(shop.receipt('alice',current.id).earned,3);
  assert.equal(shop.receipt('alice',historical.id).earned,1);
  const restarted=new SkinShop(root,accounts);
  const persisted=new MatchStats(root);
  await persisted.archive.backfill;
  for(const match of persisted.matches.values()){
    restarted.reconcile(match);
    restarted.reconcile(match);
  }
  assert.equal(restarted.state('alice').balance,4);
  restarted.reconcile({...historical,voidReason:'invalid'});
  assert.equal(restarted.receipt('alice',historical.id).earned,0);
  assert.equal(restarted.state('alice').balance,3);
});
test('one durable purchase even when two tabs submit concurrently, prices and ownership checked server-side',async t=>{
  const {root,accounts,shop,play}=fixture(t);
  const items=(await shop.catalog('alice',true)).items;
  assert.equal(items.filter(i=>i.price===2).length>=12,true);
  const item=items.find(i=>i.id==='river'),order={...item,action:'buy'};
  await assert.rejects(shop.change('alice',order),{status:409});
  await assert.rejects(shop.change('bob',{...order,action:'equip'}),{status:403});
  await assert.rejects(shop.asset('bob','back','river',item.version),{status:403});
  play(1200);
  await assert.rejects(shop.change('alice',{...order,price:0}),{status:409});
  await assert.rejects(shop.change('alice',{...order,id:'../x'}),{status:400});
  const pair=await Promise.allSettled([shop.change('alice',order),shop.change('alice',order)]);
  assert.equal(pair.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(shop.state('alice').balance,2);
  assert.equal(shop.state('alice').equipped.back,'river');
  const resumed=new SkinShop(root,accounts);
  assert.deepEqual(resumed.state('alice'),shop.state('alice'));
  assert.equal((await resumed.asset('alice','back','river',item.version)).layers.length>0,true);
  await resumed.change('alice',{action:'reset'});
  await resumed.change('alice',{...order,action:'equip'});
  assert.equal(resumed.state('alice').balance,2);
  assert.equal(resumed.state('bob').owned.length,0);
});
test('preview raster is versioned, deduplicated, and never grants an asset or changes a wallet',async t=>{
  const {shop}=fixture(t);
  const {items}=await shop.catalog('alice',true);
  const {id,kind,version}=items.find(item=>item.id==='river');
  const before=shop.state('alice');
  await assert.rejects(shop.preview(kind,id,'stale'),{status:409});
  await assert.rejects(shop.preview(kind,'../ruby',version),{status:404});
  const [a,b]=await Promise.all([shop.preview(kind,id,version),shop.preview(kind,id,version)]);
  assert.equal(a,b);
  assert.equal(await shop.preview(kind,id,version),a);
  const meta=await require('sharp')(a).metadata();
  assert.deepEqual([meta.format,meta.width,meta.height],['webp',108,158]);
  assert.equal(shop.rendering.size,0);
  assert.deepEqual(shop.state('alice'),before);
  await assert.rejects(shop.asset('alice',kind,id,version),{status:403});
  await assert.rejects(shop.change('alice',{action:'equip',kind,id,version}),{status:403});
});
test('legacy inventory gains a free chip set and paid chip designs remain personal',async t=>{
  const {shop,play,root,accounts}=fixture(t);
  play(1000);
  shop.commit({...shop.wallet('alice'),owned:{'back/ruby':2},equipped:{back:'ruby'}});
  const before=shop.state('alice');
  assert.equal(before.equipped.chip,'classic');
  assert.equal(shop.boot('alice').selected.length,1);
  const chips=(await shop.catalog('alice')).items.filter(x=>x.kind==='chip');
  assert.ok(chips.length>=5);
  const item=chips.find(i=>i.id==='orbit');
  const thumb=await shop.preview('chip',item.id,item.version);
  const meta=await require('sharp')(thumb).metadata();
  assert.deepEqual([meta.width,meta.height],[96,96]);
  assert.deepEqual(shop.state('alice'),before);
  const state=await shop.change('alice',{...item,action:'buy'});
  assert.equal(state.balance,before.balance-2);
  assert.equal(state.equipped.back,'ruby');
  assert.equal(state.equipped.chip,item.id);
  assert.deepEqual(new SkinShop(root,accounts).state('alice'),state);
  await assert.rejects(shop.asset('bob','chip',item.id,item.version),{status:403});
  await assert.rejects(shop.change('bob',{action:'equip',...item}),{status:403});
  assert.equal(shop.state('bob').equipped.chip,'classic');
  const again=await shop.change('alice',{action:'equip',kind:'chip',id:'classic'});
  assert.equal(again.balance,state.balance);
  assert.ok(again.owned.includes('chip/orbit'));
});
test('classic free items can be equipped with zero coins and keep previous ownership',async t=>{
  const {root,shop,accounts}=fixture(t);
  shop.commit({...shop.wallet('alice'),owned:{'back/ruby':2},equipped:{back:'ruby'}});
  const free=(await shop.catalog('bob',true)).items.filter(item=>item.price===0);
  assert.equal(free.length,8);
  for(const item of free){
    await assert.rejects(shop.change('bob',{...item,action:'buy'}),{status:409});
    await assert.rejects(shop.change('bob',{...item,action:'equip',version:'old'}),{status:409});
    const state=await shop.change('bob',{...item,action:'equip'});
    assert.equal(state.balance,0);
    assert.equal(state.equipped[item.kind],item.id);
    assert.deepEqual(state.owned,[]);
    const asset=await shop.asset('bob',item.kind,item.id,item.version);
    assert.equal(asset.id,item.id);
  }
  const restarted=new SkinShop(root,accounts);
  assert.deepEqual(restarted.state('bob'),shop.state('bob'));
  assert.equal(restarted.boot('bob').selected.length,4);
  assert.deepEqual(restarted.state('alice').owned,['back/ruby']);
  assert.equal(restarted.state('alice').equipped.back,'ruby');
});
test('drop-in folders refresh, stale prices and invalid art cannot be charged, missing styles fall back',async t=>{
  const {shop,root,play}=fixture(t);
  play(2400);
  shop.skinRoot=path.join(root,'drops');
  assert.equal((await shop.catalog('alice',true)).items.length,0);
  const dir=path.join(shop.skinRoot,'back','comet');
  fs.mkdirSync(dir,{recursive:true});
  const write=price=>fs.writeFileSync(path.join(dir,'skin.json'),JSON.stringify({name:'彗星',price,colors:{top:'#decafa',bottom:'#123123',trim:'#feefae'}}));
  write(1);
  assert.equal((await shop.catalog('alice',true)).skipped,1);
  write(3);
  const buy=async()=>({...(await shop.catalog('alice',true)).items[0],action:'buy'});
  const stale=await buy();write(4);
  await assert.rejects(shop.change('alice',stale),{status:409});
  fs.writeFileSync(path.join(dir,'art.json'),'[{"d":"<script>","fill":"#ffffff"}]');
  const bad=await buy();
  await assert.rejects(shop.preview(bad.kind,bad.id,bad.version),{status:422});
  assert.equal(shop.rendering.size,0);
  await assert.rejects(shop.change('alice',bad),{status:422});
  assert.equal(shop.state('alice').balance,8);
  fs.writeFileSync(path.join(dir,'art.json'),'[{"d":"M10 5L50 60Z","fill":"#ffffff"}]');
  await shop.change('alice',await buy());
  assert.equal(shop.boot('alice').selected.length,1);
  fs.renameSync(dir,path.join(shop.skinRoot,'back','.removed'));
  assert.equal(shop.boot('alice').selected.length,0);
  assert.deepEqual(shop.state('alice').owned,['back/comet']);
});
test('a PNG-only felt can be equipped and a damaged PNG is rejected before payment',async t=>{
  const {shop,root,play}=fixture(t);
  play(600);
  shop.skinRoot=path.join(root,'skins');
  const dir=path.join(shop.skinRoot,'felt','pearl');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'skin.json'),JSON.stringify({
    name:'珍珠',price:2,colors:{edge:'#222222',light:'#335544',rail:'#113333'}
  }));
  const file=path.join(dir,'art.png');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  fs.writeFileSync(file,png.subarray(0,-5));
  const order=async()=>({action:'buy',...(await shop.catalog('alice',true)).items[0]});
  await assert.rejects(shop.change('alice',await order()),{status:422});
  assert.equal(shop.state('alice').balance,2);
  fs.writeFileSync(file,png);
  const good=await order();
  const preview=await shop.preview(good.kind,good.id,good.version);
  const {width,height}=await require('sharp')(preview).metadata();
  assert.deepEqual([width,height],[512,244]);
  await shop.change('alice',good);
  assert.equal((await shop.asset('alice','felt','pearl',good.version)).png,png.toString('base64'));
});
