const fs=require('fs'),os=require('os'),path=require('path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {server,wss,roomManager:m,access,configureIdentity,routes}=require('../server');
const {passwordRecord}=require('../access');
const {probe}=require('../routes');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'routes-'));
 const errors=[];
 configureIdentity(dir);access.configure(await passwordRecord('only-demo'));
 m.configureTimings({deal:100,street:100,action:80,turn:60000});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 const port=server.address().port,a='http://127.0.0.1:'+port,b='http://localhost:'+port;
 const plan=(primary,urls)=>routes.update({url:primary,lines:urls.map(url=>({url,name:url===a?'A':'B',ms:20}))});
 try{
  await probe(a,routes.secret);
  plan(a,[a,b]);
  const pages=[];
  let code;
  for(let i=0;i<2;i++){
    const p=await browser.newPage({viewport:i?{width:390,height:844}:{width:1280,height:850}});
    p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(12000);
    await p.goto(a);await p.getByLabel('访问密码').fill('only-demo');
    await p.getByRole('button',{name:'验证并进入'}).click();await p.click('#accountToggle');
    for(const [name,value] of Object.entries({number:'001'+i,password:'7',confirmation:'7'}))await p.fill('#accountForm [name='+name+']',value);
    await p.click('#accountSubmit');await p.locator('#homeProfile').waitFor();
    if(!i){
      await p.click('#createBtn');await p.locator('#waitTip').filter({hasText:'房间已创建'}).waitFor();code=await p.textContent('#displayRoomCode');
    }else{
      await p.evaluate(code=>{document.getElementById('roomCodeInput').value=code;joinRoom();},code);
      await p.click('#readyBtn');
    }
    pages.push(p);
  }
  const host=pages[0],r=m.games.get(code);
  await host.click('#startBtn');
  await host.waitForFunction(()=>!!g);
  const game=r.game;
  const before=JSON.stringify(game.players.map(p=>[p.id,p.chips,p.holeCards]));
  const actor=pages[game.players[game.currentPlayerIndex].id];
  await actor.locator('.action-call').waitFor();
  const old=[...m.connections.get(code).values()];
  for(const ws of old)ws.terminate();
  plan(b,[b]);
  for(const p of pages)await p.waitForFunction(()=>wsConnected&&ws.url.includes('localhost:')&&RiverSession.getDiagnostics().connected);
  assert.equal(JSON.stringify(game.players.map(p=>[p.id,p.chips,p.holeCards])),before);
  assert.equal(r.game,game);
  await actor.locator('.action-call').click();
  await actor.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
  assert.equal(r.history.filter(e=>e.kind==='action').length,1);
  assert.equal(r.networkHold,undefined);
  for(const [i,p] of pages.entries()){
    p.once('dialog',d=>d.accept());
    await p.locator('#movePage').click();
    await p.waitForURL(b+'/**');
    await p.waitForFunction(()=>window.RiverSession?.getDiagnostics().connected&&!!clientGameState);
    assert.equal(await p.evaluate(()=>mySeatId),i);
    assert.equal(await p.evaluate(()=>isHost),i===0);
  }
  assert.equal(r.game,game);
  assert.deepEqual(errors,[]);
  console.log('PASS two signed-in clients, abrupt failure, resume, same cards and chips, one action');
 }finally{
   await browser.close();for(const ws of wss.clients)ws.terminate();
   wss.close();server.close();m.dispose();fs.rmSync(dir,{force:true,recursive:true,maxRetries:4});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
