const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');
const {server,wss,access,roomManager,configureIdentity}=require('../server');
const {passwordRecord}=require('../access');

async function main(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'bluff-looks-'));
  const shots=path.join(__dirname,'screenshots');
  const errors=[],gate='appearance-test-only';
  let browser;
  try{
    await fs.mkdir(shots,{recursive:true});
    const drops=path.join(tmp,'skins');
    await fs.cp(path.join(__dirname,'..','skins'),drops,{recursive:true});
    const services=configureIdentity(tmp,true,drops);
    access.configure(await passwordRecord(gate));
    roomManager.configureTimings({deal:450,action:60,turn:240000});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    async function login(page,number,register=true){
      const res=await page.request.post(base+'/api/account/'+(register?'register':'login'),{data:{number,password:'7',confirmation:'7'}});
      assert.equal(res.status(),200);
      await page.goto(base);
      await page.locator('#homeProfile').waitFor();
    }
    async function open(number){
      const page=await browser.newPage({viewport:{width:390,height:844}});
      page.setDefaultTimeout(12000);
      page.on('pageerror',err=>errors.push(err.message));
      await page.addInitScript(()=>{
        localStorage.setItem('river_audio',JSON.stringify({music:false,sfx:false}));
        // Read a completed frame in this test without changing production context options.
        const proto=WebGL2RenderingContext.prototype,draw=proto.drawArrays;
        proto.drawArrays=function(...args){
          const result=draw.apply(this,args);
          if(window.sampleFrame&&this.canvas.id==='salonCanvas'){
            const w=this.drawingBufferWidth,h=this.drawingBufferHeight;
            const pixels=new Uint8Array(w*h*4);
            this.readPixels(0,0,w,h,this.RGBA,this.UNSIGNED_BYTE,pixels);
            let hash=1;
            for(let i=0;i<pixels.length;i+=52)hash=Math.imul(hash,31)+pixels[i]|0;
            window.frameSignature=hash;
          }
          return result;
        };
      });
      await page.goto(base);
      await page.getByLabel('访问密码').fill(gate);
      await page.getByRole('button',{name:'验证并进入'}).click();
      await page.waitForURL('**/account.html');
      await login(page,number);
      return page;
    }
    const capture=(p,name)=>p.screenshot({path:path.join(shots,'shop-'+name+'.png')});
    const host=await open('001');
    const requests=[];
    host.on('request',r=>{if(r.url().includes('/api/skin?'))requests.push(r.url());});
    const api=(url,data)=>host.evaluate(([url,data])=>RiverAccount.request(url,data),[url,data]);
    const shop=()=>host.locator('.home-identity [data-looks]').click();
    const selected=()=>host.evaluate(()=>Object.fromEntries(Object.entries(RiverLooks.current).map(([key,v])=>[key,v.id])));
    const tab=k=>host.locator('[data-category="'+k+'"]').click();
    async function select(id) {
      const item=host.locator('[data-skin="'+id+'"]');
      if(!await item.count()){
        while(await host.locator('#shopPrev:enabled').count())await host.locator('#shopPrev').click();
        while(!await item.count()&&await host.locator('#shopNext:enabled').count())await host.locator('#shopNext').click();
      }
      await item.click();
    }
    const button=host.locator('#shopAction');
    const idle=()=>host.waitForFunction(()=>!document.getElementById('looksReset').disabled);
    const buy=async id=>{
      await select(id);await button.click();await button.filter({hasText:'确认花费'}).click();
      await idle();await host.locator('#shopStatus').filter({hasText:'购买成功'}).waitFor();
    };
    const close=()=>host.keyboard.press('Escape');
    const origin={back:'spade',felt:'jade',face:'ivory',chip:'classic'};
    const account=(await api('/api/me')).profile.uid;
    // Old local flags can no longer grant ownership.
    await host.evaluate(uid=>localStorage.setItem('river.looks.v1.'+uid,JSON.stringify({back:'moon'})),account);
    await host.reload();await shop();await idle();await select('moon');
    assert.equal(await button.isDisabled(),true);
    const locked=(await api('/api/shop')).items.find(i=>i.id==='moon');
    const forbidden=await host.request.get(base+'/api/skin?'+new URLSearchParams({kind:'back',id:'moon',uid:account,version:locked.version}));
    assert.equal(forbidden.status(),403);
    const tampered=await host.request.post(base+'/api/shop',{data:{action:'buy',...locked,price:0,balance:500}});
    assert.equal(tampered.status(),409);
    assert.deepEqual(await selected(),origin);
    assert.equal(requests.length,0);
    await close();
    const openPreview=async()=>{
      await host.locator('#shopPreview').click();
      await host.locator('#tryTable').waitFor();
    };
    const leavePreview=async()=>{await host.locator('#looksReset').click();await host.locator('#shopPreview').waitFor();};
    const drawing=()=>host.locator('#tryTable').evaluate(c=>c.toDataURL());
    const fits=()=>host.locator('#looksDialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.scrollHeight<=d.clientHeight+1);
    const previews=[];
    host.on('request',r=>{if(r.url().includes('/api/skin-preview?'))previews.push(r.url());});
    await shop();await idle();await select('river');
    assert.equal(previews.length,0);
    await openPreview();
    const red=await drawing();
    assert.equal(previews.length,1);
    assert.equal(await button.isDisabled(),true,'a player without coins can still preview');
    await host.locator('#tryOriginal').click();
    assert.ok(await drawing()!==red);
    await host.locator('#trySample').click();
    assert.ok(await drawing()===red);
    assert.equal(previews.length,1);
    await host.locator('#tryNext').click();
    await host.locator('#tryTable').waitFor();
    assert.notEqual(await host.locator('#tryName').innerText(),'落日');
    await host.locator('#tryPrev').click();
    await host.locator('#tryTable').waitFor();
    assert.ok(await drawing()===red);
    assert.deepEqual(await selected(),origin);
    assert.equal((await api('/api/shop')).owned.length,0);
    assert.equal(requests.length,0);
    await close();
    await host.locator('#shopPreview').waitFor();
    await close();
    // A slow response for a previous selection must not paint over the new one.
    const slow='**/api/skin-preview?*id=bamboo&*';
    let release;
    const held=new Promise(resolve=>{release=resolve;});
    await host.route(slow,async route=>{await held;await route.continue().catch(()=>{});});
    await shop();await idle();await select('bamboo');
    const started=host.waitForRequest(slow);
    await host.locator('#shopPreview').click();await started;
    await host.locator('#tryNext').click();await host.locator('#tryTable').waitFor();
    const next=await drawing();
    release();await host.unroute(slow);
    await host.waitForTimeout(200);
    assert.ok(await drawing()===next);
    await leavePreview();
    await host.route(slow,route=>route.abort());
    await select('bamboo');await host.locator('#shopPreview').click();
    await host.locator('#tryMessage').filter({hasText:'加载失败'}).waitFor();
    assert.ok(await button.isDisabled());
    await host.unroute(slow);await leavePreview();await close();
    const receipt={id:'replay-fixture',status:'completed',leagueCode:'12345678',coinVersion:2,
      players:[{uid:account,hands:6,bb:150}]};
    services.shop.reconcile(receipt);
    services.shop.reconcile(receipt);
    assert.equal((await api('/api/shop')).balance,10);
    await shop();await idle();
    for(const [width,height] of [[390,844],[320,568],[667,375],[1280,800]]){
      await host.setViewportSize({width,height});
      await select('river');
      const fit=await host.locator('#looksDialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.scrollHeight<=d.clientHeight+1);
      await capture(host,'menu-'+width);
      assert.ok(fit,'shop must fit '+width+'x'+height);
      await openPreview();
      await capture(host,'preview-'+width);
      assert.ok(await fits(),'preview must fit '+width+'x'+height);
      await leavePreview();
    }
    await tab('face');await select('night');await openPreview();await capture(host,'preview-face');await leavePreview();
    await tab('felt');await select('slate');await openPreview();await capture(host,'preview-felt');await leavePreview();
    assert.equal((await api('/api/shop')).balance,10);
    assert.deepEqual(await selected(),origin);
    assert.equal(requests.length,0,'catalog and preview do not load paid art');
    await tab('back');await select('river');await openPreview();
    await button.click();await host.locator('#looksReset').filter({hasText:'取消'}).click();
    assert.equal((await api('/api/shop')).balance,10);
    await button.click();await button.filter({hasText:'确认花费'}).click();await idle();
    await host.locator('#shopStatus').filter({hasText:'购买成功'}).waitFor();
    await host.locator('#shopPreview').waitFor();
    await tab('felt');await buy('slate');
    await tab('face');await buy('night');
    await tab('chip');
    const designs=['classic',...(await api('/api/shop')).items.filter(item=>item.kind==='chip').map(item=>item.id)];
    const signatures=new Set();
    assert.ok(designs.length>6,'the expanded chip catalog should have multiple pages');
    await host.setViewportSize({width:390,height:844});
    for(const id of designs){
      await select(id);
      assert.ok(await fits());
      if(id==='orbit'){
        for(const [width,height] of [[320,568],[667,375],[390,844]]){
          await host.setViewportSize({width,height});
          assert.ok(await fits(),'chip shop must fit '+width);
          await capture(host,'chips-'+width);
        }
      }
      await openPreview();
      assert.ok(await fits());
      signatures.add(await drawing());
      await capture(host,'chip-'+id);
      await leavePreview();
    }
    assert.equal(signatures.size,designs.length);
    assert.equal(requests.length,3);
    assert.equal((await selected()).chip,'classic');
    assert.equal((await api('/api/shop')).balance,4);
    await buy('orbit');
    await capture(host,'equipped');
    assert.equal(requests.length,4,'one asset per equipped item');
    await host.locator('#shopRefresh').click();await idle();
    assert.equal(requests.length,4);
    await close();
    const paid={back:'river',felt:'slate',face:'night',chip:'orbit'};
    assert.deepEqual(await selected(),paid);
    assert.equal((await api('/api/shop')).balance,2);
    await host.reload();await host.waitForFunction(()=>RiverLooks.current.face.id==='night'&&RiverLooks.current.chip.id==='orbit'&&RiverLooks.current.back.id==='river'&&RiverLooks.current.felt.id==='slate');
    assert.deepEqual(await selected(),paid);
    await login(host,'002');
    assert.deepEqual(await selected(),origin);
    const other=await api('/api/shop');
    assert.equal(other.balance,0);assert.equal(other.owned.length,0);
    await login(host,'001',false);
    await host.waitForFunction(()=>RiverLooks.current.back.id==='river'&&RiverLooks.current.face.id==='night');
    await host.setViewportSize({width:390,height:844});
    await host.locator('#createBtn').click();
    await host.locator('#waitTip').filter({hasText:'房间已创建'}).waitFor();
    await host.locator('#blindModeSel').selectOption('standard');
    await host.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
    const code=await host.locator('#displayRoomCode').textContent();
    await host.locator('#waitLooks').click();await idle();await close();
    const guest=await open('003');
    await guest.goto(base+'/#room='+code);await guest.reload();
    await guest.waitForFunction(()=>wsConnected&&mySeatId===1);
    await guest.locator('#readyBtn').click();
    await guest.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
    await host.locator('#startBtn').click();
    await host.locator('.action-call').waitFor();
    await host.locator('.is-3d').waitFor();await host.waitForTimeout(1750);
    await capture(host,'table');
    const room=roomManager.games.get(code),revision=room.game.revision;
    await host.setViewportSize({width:1376,height:856});await host.waitForTimeout(640);
    await capture(host,'chip-desktop');
    const frames=[];
    for(const [kind,id] of [['chip','classic'],['chip','orbit'],['face','ivory'],['face','night'],['back','spade'],['felt','jade']]){
      await host.locator('.top-bar [data-looks]').click();await idle();
      await tab(kind);await select(id);
      await host.evaluate(()=>{window.sampleFrame=true;window.frameSignature=null;});
      await button.click();await idle();
      await host.waitForFunction(()=>window.frameSignature!==null);
      frames.push(await host.evaluate(()=>window.frameSignature));
      assert.equal((await selected())[kind],id);
      await close();
    }
    // Returning to the same chip/face combination should reproduce the exact frame.
    assert.equal(frames[1],frames[3]);
    assert.equal(new Set(frames).size,5);
    assert.equal(room.game.revision,revision);
    assert.equal(await guest.evaluate(()=>RiverLooks.current.chip.id),'classic');
    await host.setViewportSize({width:390,height:844});
    assert.equal(await guest.evaluate(()=>RiverLooks.current.face.id),'ivory');
    await host.locator('#salonView').click();
    assert.equal(await host.locator('#salonView').textContent(),'俯视');
    await host.locator('#salonView').click();
    await host.locator('.salon-table:not(.is-3d)').waitFor();
    assert.ok(await host.locator('.is-self .hole-cards .card').first().evaluate(e=>
      getComputedStyle(e).backgroundImage.includes('data:image/png')));
    const chipURL=()=>host.locator('.river-chip-stack i:last-child').first().evaluate(e=>getComputedStyle(e).backgroundImage);
    const orbitURL=await chipURL();
    assert.ok(orbitURL.includes('data:image/png'));
    await host.locator('.top-bar [data-looks]').click();await idle();await tab('chip');await select('classic');
    await button.click();await idle();await close();
    assert.ok(await chipURL()!==orbitURL);
    await capture(host,'flat');
    await host.locator('#salonView').click();await host.locator('.is-3d').waitFor();
    await guest.locator('.top-bar [data-looks]').click();
    await guest.locator('#shopPreview:enabled').click();
    await guest.locator('#tryTable').waitFor();
    await host.locator('.action-call').click();
    await guest.locator('#looksDialog').waitFor({state:'hidden'});
    await guest.locator('.action-check').waitFor();
    await host.locator('.top-bar [data-looks]').click();await idle();
    await host.locator('#looksReset').click();await idle();
    assert.deepEqual(await selected(),origin);
    assert.equal((await api('/api/shop')).balance,2);
    // Install a real skill example into a running server, then equip it.
    const skill=await fs.readFile(path.join(__dirname,'../skills/bluff-skins/SKILL.md'),'utf8');
    const examples=skill.replaceAll('\r','').split('```json\n').slice(1).map(s=>s.split('\n```')[0]);
    const dir=path.join(drops,'back','fixture-tidal-star');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir,'skin.json'),examples[0]);
    await fs.writeFile(path.join(dir,'art.json'),examples[3]);
    await tab('back');
    await host.locator('#shopRefresh').click();await idle();
    const before=requests.length;
    await select('fixture-tidal-star');await openPreview();await leavePreview();
    assert.equal(requests.length,before);
    await buy('fixture-tidal-star');
    assert.equal(requests.length,before+1);
    assert.equal((await selected()).back,'fixture-tidal-star');
    assert.equal((await api('/api/shop')).balance,0);
    await close();await capture(host,'skill-example');
    await host.locator('.top-bar [data-looks]').click();await idle();
    const prior=await api('/api/shop');
    const classics={"绯红":{"back":"ruby","felt":"claret","face":"rose","chip":"ember"},"青花":{"back":"tide","felt":"ocean","face":"porcelain","chip":"lotus"}};
    for(const [name,group] of Object.entries(classics)){
      for(const [category,id] of Object.entries(group)){
        await tab(category);await select(id);
        assert.match(await host.locator('#shopSubtitle').textContent(),/免费/);
        assert.equal(await button.textContent(),'立即装备');
        await openPreview();await button.click();await idle();
        assert.equal((await selected())[category],id);
      }
      assert.deepEqual(await selected(),group);
      await capture(host,name+'-free');
    }
    const saved=await api('/api/shop');
    assert.equal(saved.balance,0);
    assert.deepEqual(saved.owned,prior.owned);
    await close();

    assert.deepEqual(errors,[]);
    console.log('Shop passed: isolated accounts, lazy loading, purchases, 4 viewports, 2 clients, live GL updates, 2D, turn prompt and reset.');
  }finally{
    await browser?.close();
    for(const ws of wss.clients)ws.terminate();
    wss.close();server.close();
    const resolved=await fs.realpath(tmp);
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
    assert.match(path.basename(resolved),/^bluff-looks-/);
    await fs.rm(resolved,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
