const assert=require('node:assert/strict'),{chromium}=require('playwright');
const {server,wss,access,roomManager}=require('../server'),{passwordRecord}=require('../access'),E=require('../public/poker-engine');
(async()=>{
  const password='loan-limits-browser-only';access.configure(await passwordRecord(password));roomManager.configureTimings({deal:80,action:30,street:70,runout:80});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}/`;
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'}),errors=[];
  const idle=p=>p.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
  async function open(code){const context=await browser.newContext({viewport:code?{width:390,height:844}:{width:1280,height:800}});await context.addInitScript(()=>localStorage.setItem('river_audio',JSON.stringify({music:false,sfx:false})));
    const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));await p.goto(base+(code?'#room='+code:''));await p.getByLabel('访问密码').fill(password);await p.getByRole('button',{name:'验证并进入'}).click();await p.waitForFunction(()=>!!window.RiverSession);
    if(code){await p.waitForFunction(()=>wsConnected&&mySeatId>0);await p.locator('#readyBtn').click();await idle(p);}else{await p.locator('#createBtn').click();await p.locator('#waitTip').filter({hasText:'房间已创建'}).waitFor();await p.locator('#allowBuyInSel').selectOption('yes');await idle(p);}return p;}
  try{
    const host=await open();
    await host.selectOption('#allowBuyInSel','no');await idle(host);
    await host.fill('#allInBB','50');await host.press('#allInBB','Tab');await idle(host);
    const code=await host.textContent('#displayRoomCode'),guest=await open(code);
    await guest.locator('#waitRuleSummary').filter({hasText:'50 BB（1000'}).waitFor();
    await host.click('#startBtn');
    const room=roomManager.games.get(code);
    await host.waitForFunction(()=>!!g);
    const game=room.game,actor=game.players[game.currentPlayerIndex],page=[host,guest][actor.id],other=[guest,host][actor.id];
    const amount=1000-actor.totalBet;
    await page.click('.action-raise');
    assert.equal(Number(await page.getAttribute('#raiseAmount','max')),amount+actor.currentBet);
    await page.click('#raiseMaxBtn');await page.click('.action-confirm');
    await page.locator('#allinDialog[open]').waitFor();
    assert.equal(await page.textContent('#allinAmount'),String(amount));
    assert.match(await page.textContent('#allinReserve'),/1,000/);
    await page.click('#allinConfirm');
    await other.click('.action-call');
    await idle(other);
    assert.equal(game.pot,2000);assert.equal(game.phase,'runout_vote');
    assert.deepEqual(game.players.map(p=>p.chips),[1000,1000]);
    assert.deepEqual(errors,[]);console.log('PASS capped raise, confirmation, guest, call and runout');
  }finally{await browser.close();for(const ws of wss.clients)ws.terminate();await new Promise(r=>wss.close(r));await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
