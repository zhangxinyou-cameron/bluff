const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const {server,wss,access,roomManager}=require('../server');
const {passwordRecord}=require('../access');
(async()=>{
  const password='recovery-'+require('node:crypto').randomBytes(12).toString('hex');access.configure(await passwordRecord(password));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}/`;
  const upgrade=server.listeners('upgrade')[0];
  let stallUpgrade=null;
  server.off('upgrade',upgrade);
  server.on('upgrade',(request,socket,head)=>{
    if(!stallUpgrade){upgrade(request,socket,head);return;}
    const hold=stallUpgrade;
    stallUpgrade=null;
    hold(socket);
  });
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'}),errors=[],checks=[];
  async function open(room){
    const context=await browser.newContext({viewport:{width:390,height:844}});
    await context.addInitScript(()=>localStorage.setItem('river_audio',JSON.stringify({music:false,sfx:false})));
    const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
    await page.goto(base+(room?'#room='+room:''));await page.getByLabel('访问密码').fill(password);await page.getByRole('button',{name:'验证并进入'}).click();
    if(room){await page.waitForFunction(()=>typeof mySeatId!=='undefined'&&mySeatId>0);await page.locator('#readyBtn').click();}
    else{await page.locator('#createBtn').click();await page.locator('#waitTip').filter({hasText:'房间已创建'}).waitFor();await page.locator('#allowBuyInSel').selectOption('yes');await page.waitForFunction(()=>!RiverSession.getDiagnostics().pending);}
    return page;
  }
  const current=page=>page.evaluate(()=>isHost?g:clientGameState);
  async function idle(page){await page.waitForFunction(()=>!RiverSession.getDiagnostics().pending);}
  async function act(page,action){await page.locator('.action-'+action).click();await idle(page);}
  try{
    const host=await open(),code=await host.locator('#displayRoomCode').textContent(),guest=await open(code),third=await open(code),pages=[host,guest,third];
    await host.locator('#startBtn').click();await guest.locator('#dealingStage').waitFor({state:'visible'});
    assert.equal(await guest.locator('#actionPanel button').count(),0);checks.push('fixed dealing animation locks actions');
    const room=roomManager.games.get(code),first=room.game.players[room.game.currentPlayerIndex];assert.equal(first.id,1);
    await guest.locator('.action-call').waitFor();
    // The local deal timer can end just before the server publishes the final deal delta.
    // That valid state would satisfy the probe before the deliberately dropped reply is retried.
    await guest.waitForFunction(version=>RiverSession.getDiagnostics().version>=version, room.version+Number(!!room.presentation));
    const liveSocket=roomManager.connections.get(code).get(1);
    await guest.evaluate(()=>{
      window.__activeSocket=ws;
      const receive=ws.onmessage,send=ws.send.bind(ws);
      let syncs=0;
      ws.send=payload=>{if(JSON.parse(payload).type==='sync')syncs++;send(payload);};
      ws.onmessage=event=>{
        if(JSON.parse(event.data).type==='snapshot'){
          if(syncs<2)return;
          ws.onmessage=receive;
          ws.send=send;
          window.__retriedState=true;
        }
        receive(event);
      };
      let hidden=true;
      Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});
      document.dispatchEvent(new Event('visibilitychange'));
      hidden=false;
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    });
    await guest.waitForFunction(()=>window.__retriedState,null,{timeout:6500});
    assert.equal(await guest.evaluate(()=>ws===window.__activeSocket&&wsConnected),true);
    assert.equal(await guest.locator('.action-call').isEnabled(),true);
    assert.equal(await guest.locator('#connectionBanner').getAttribute('data-state'),'ok');
    assert.equal(roomManager.connections.get(code).get(1),liveSocket);
    checks.push('one missing sync response is retried without replacing the healthy socket');
    const requested=await guest.evaluate(()=>{
      const socket=ws,send=socket.send.bind(socket);
      let syncs=0;
      socket.send=payload=>{if(JSON.parse(payload).type==='sync')syncs++;send(payload);};
      RiverSession.reconnect();
      window.dispatchEvent(new Event('online'));
      socket.send=send;
      return syncs;
    });
    assert.equal(requested,2);
    checks.push('network recovery immediately sends a new sync even if an earlier request was still waiting');
    const deadline=room.deadline,initialCards=first.holeCards;
    const beforeReplacement=room.history.length;
    await guest.evaluate(()=>{
      ws.onmessage=()=>{};
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    await guest.waitForFunction(()=>ws!==window.__activeSocket&&wsConnected,null,{timeout:3200});
    assert.equal(room.deadline,deadline);
    assert.deepEqual((await current(guest)).players.find(player=>player.id===1).holeCards,initialCards);
    assert.ok(room.history.slice(beforeReplacement).every(event=>!event.text.includes('暂时断线')));
    checks.push('an unresponsive socket is replaced without broadcasting an offline seat or changing the turn');
    let stalledSocket;
    try{
      stallUpgrade=socket=>{stalledSocket=socket;socket.on('error',()=>{});};
      await guest.evaluate(()=>{window.__closedSocket=ws;ws.close();});
      await guest.waitForFunction(()=>ws!==window.__closedSocket&&ws.readyState===WebSocket.CONNECTING);
      await guest.waitForTimeout(400);
      assert.ok(stalledSocket,'the first reconnect reached the server and its upgrade is held');
      await guest.evaluate(()=>{
        window.__stalledBrowserSocket=ws;
        window.dispatchEvent(new Event('online'));
      });
      await guest.waitForFunction(()=>ws!==window.__stalledBrowserSocket&&wsConnected,null,{timeout:3200});
      assert.equal(room.deadline,deadline);
      assert.deepEqual((await current(guest)).players.find(player=>player.id===1).holeCards,initialCards);
      checks.push('network recovery replaces a held WebSocket handshake and restores the same turn');
    }finally{
      stallUpgrade=null;
      stalledSocket?.destroy();
    }
    // Simulate a tab missing a pushed snapshot while WebSocket heartbeats still arrive.
    await third.evaluate(()=>{
      const socket=window.__originalSocket=ws,receive=socket.onmessage,send=socket.send.bind(socket);
      let requesting=false;
      socket.send=payload=>{if(JSON.parse(payload).type==='sync')requesting=true;send(payload);};
      socket.onmessage=event=>{
        if(['snapshot','delta'].includes(JSON.parse(event.data).type)&&!requesting)return;
        receive(event);
        if(requesting){socket.send=send;socket.onmessage=receive;}
      };
    });
    const cdp=await host.context().newCDPSession(host);await cdp.send('Page.setWebLifecycleState',{state:'frozen'});
    const revision=room.game.revision;await act(guest,'call');assert.ok(room.game.revision>revision);checks.push('guest action progresses while host page is frozen');
    await cdp.send('Page.setWebLifecycleState',{state:'active'});await host.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await host.waitForFunction(rev=>g.revision===rev,room.game.revision);checks.push('background host restores latest snapshot');
    await third.waitForFunction(rev=>clientGameState?.revision===rev,room.game.revision,{timeout:8500});
    assert.equal(await third.evaluate(()=>ws===window.__originalSocket),true);
    checks.push('heartbeat version detects a missed action and restores the current turn on the same connection');
    await third.evaluate(()=>{
      const socket=ws,receive=socket.onmessage;
      let dropped=false;
      socket.onmessage=event=>{
        if(JSON.parse(event.data).type==='delta'&&!dropped){dropped=true;return;}
        socket.onmessage=receive;
        receive(event);
      };
    });
    roomManager.event(room,'chat','Lost delta history',{name:'test'});
    roomManager.publish(room);
    roomManager.event(room,'chat','Delta after the gap',{name:'test'});
    roomManager.publish(room);
    await third.locator('#chatBox').getByText('Lost delta history').waitFor({timeout:3500});
    await third.locator('#chatBox').getByText('Delta after the gap').waitFor({timeout:3500});
    assert.equal(await third.evaluate(()=>ws===window.__originalSocket),true);
    checks.push('out-of-sequence deltas request a full state and recover the missing journal events');
    assert.match(await third.locator('#actionAnnouncement').textContent(),/跟注 \d+/);assert.ok((await third.locator('.player-action').allTextContents()).some(t=>/跟注\s*\d+/.test(t)));checks.push('persistent per-player action and large announcement');
    const before=await current(guest),cards=before.players[1].holeCards;
    await guest.reload();await guest.waitForFunction(()=>clientGameState?.handNumber===1&&mySeatId===1);
    assert.deepEqual((await current(guest)).players[1].holeCards,cards);checks.push('reload resumes same seat and cards');
    await guest.context().setOffline(true);await guest.evaluate(()=>ws.close());await guest.waitForFunction(()=>!RiverSession.getDiagnostics().connected);
    await guest.context().setOffline(false);await guest.evaluate(()=>window.dispatchEvent(new Event('online')));
    await guest.waitForFunction(()=>RiverSession.getDiagnostics().connected&&mySeatId===1);assert.deepEqual((await current(guest)).players[1].holeCards,cards);checks.push('offline/online recovers without losing cards');
    async function checkOfflineTurn(){
      const turnRevision=room.game.revision;
      const actor=room.game.players[room.game.currentPlayerIndex],seatId=actor.id;
      const page=pages[seatId];
      const holeCards=actor.holeCards,deadline=room.deadline;
      await page.locator('#actionPanel button').first().waitFor();
      async function loseConnection(){
        await page.context().setOffline(true);
        roomManager.connections.get(code).get(seatId)?.terminate();
        await page.waitForFunction(()=>!wsConnected);
      }
      async function goOnline(){
        await page.context().setOffline(false);
        await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      }
      await loseConnection();
      await page.waitForTimeout(5500);
      assert.equal(room.game.revision,turnRevision);
      await goOnline();
      await page.waitForFunction(({seatId,turnRevision})=>wsConnected&&mySeatId===seatId&&
        (isHost?g:clientGameState)?.revision===turnRevision,{seatId,turnRevision},{timeout:4000});
      assert.equal(room.deadline,deadline);
      assert.deepEqual((await current(page)).players.find(p=>p.id===seatId).holeCards,holeCards);
      assert.ok(await page.locator('#actionPanel button').first().isEnabled());
      checks.push('the active player can still act after reconnecting from more than five seconds offline');
    }
    for(let hand=1;hand<=3;hand++){
      if(hand===3)await checkOfflineTurn();
      let steps=0;
      while(!['hand_over','tournament_over'].includes(room.game.phase)){
        assert.ok(++steps<80);const actor=room.game.players[room.game.currentPlayerIndex],page=pages[actor.id];
        await page.waitForFunction(rev=>(isHost?g:clientGameState)?.revision===rev&&!!document.querySelector('#actionPanel button'),room.game.revision);
        await act(page,await page.locator('.action-check').count()?'check':'call');
      }
      for(const page of pages)await page.locator('#resultScreen').waitFor({state:'visible'});
      if(hand===1){
        // Drop all acknowledgements/state for a loan, then let the pending-operation watchdog recover.
        await guest.evaluate(()=>{window.__originalReceiver=ws.onmessage;ws.onmessage=event=>{if(typeof event.data==='string'){const m=JSON.parse(event.data);if(['ack','snapshot','delta'].includes(m.type))return;}window.__originalReceiver(event);};});
        await guest.locator('#bankBtn').click();await guest.locator('#bankAmount').fill('500');await guest.locator('#bankBorrowBtn').click();
        await host.waitForFunction(()=>g.players[1].bankDebt===500);
        await guest.evaluate(()=>ws.onmessage=window.__originalReceiver);
        await guest.waitForFunction(()=>!RiverSession.getDiagnostics().pending&&clientGameState.players[1].bankDebt===500,null,{timeout:12000});
        assert.equal(room.game.players[1].bankDebt,500);await guest.getByRole('button',{name:'关闭银行'}).click();checks.push('lost loan acknowledgement recovers without double charging');
        for(let i=0;i<130;i++)roomManager.event(room,'chat','history check '+i,{name:'test'});roomManager.publish(room);
        await guest.waitForFunction(()=>RiverSession.getDiagnostics().eventId>=130);await guest.reload();await guest.locator('#resultScreen').waitFor({state:'visible'});
        await guest.waitForFunction(total=>RiverSession.getDiagnostics().eventId===total,room.history.length);
        assert.equal(await guest.locator('#chatBox .event-chat').filter({hasText:'history check 0'}).count(),0);
        await guest.locator('#loadEarlierBtn').click();
        await guest.locator('#chatBox').getByText('history check 0').waitFor();
        checks.push('reload restores recent history and older events are available on demand');
      }
      if(hand<3){
        if(hand===1){
          await guest.locator('#nextHandBtn').click();await idle(guest);
          await guest.context().setOffline(true);
          roomManager.connections.get(code).get(1).terminate();
          await guest.waitForFunction(()=>!wsConnected);
          for(const page of [host,third]){await idle(page);await page.locator('#nextHandBtn').click();await idle(page);}
          await host.locator('#nextHandStatus').filter({hasText:'回桌，再发下一手'}).waitFor();
          assert.equal(room.game.handNumber,1);
          await guest.context().setOffline(false);
          await guest.evaluate(()=>window.dispatchEvent(new Event('online')));
          await guest.waitForFunction(()=>wsConnected&&clientGameState?.handNumber===2);
          assert.equal((await current(guest)).players.find(player=>player.id===1).holeCards.length,2);
          checks.push('short disconnection between hands keeps confirmation and deals the returning seat in');
        }else for(const page of pages){await idle(page);await page.locator('#nextHandBtn').click();}
        await host.waitForFunction(n=>g.handNumber===n,hand+1);
      }
    }
    checks.push('three complete hands after freeze/reload/offline recovery');assert.deepEqual(errors,[]);
    const downloadPromise=guest.waitForEvent('download');await guest.locator('#exportHistoryBtn').click();const download=await downloadPromise;
    const exported=await fs.readFile(await download.path(),'utf8');assert.match(exported,/history check 0/);assert.match(exported,/第3手/);checks.push('complete public history exports successfully');
    await fs.mkdir(path.join(__dirname,'screenshots'),{recursive:true});await guest.screenshot({path:path.join(__dirname,'screenshots','recovery-journal-mobile.png'),fullPage:true});
    await fs.writeFile(path.join(__dirname,'recovery-report.json'),JSON.stringify({date:new Date().toISOString(),checks,result:'passed',limitation:'Chrome mobile viewport and lifecycle simulation; physical phone and public WAN not tested'},null,2));
    console.log('Recovery QA passed: '+checks.length+' checks; 3 complete hands.');
  }finally{await browser.close();for(const ws of wss.clients)ws.terminate();await new Promise(resolve=>wss.close(resolve));await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
