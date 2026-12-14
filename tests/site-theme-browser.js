const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');
const {server,wss,access,roomManager,configureIdentity}=require('../server');
const {passwordRecord}=require('../access');

async function main(){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'bluff-theme-'));
  const shots=path.join(__dirname,'screenshots');
  const errors=[],gate='appearance-test-only';
  let browser;
  try{
    await fs.mkdir(shots,{recursive:true});
    const drops=path.join(tmp,'skins');
    await fs.cp(path.join(__dirname,'..','skins'),drops,{recursive:true});
    configureIdentity(tmp,true,drops);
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
      const context=await browser.newContext({viewport:{width:390,height:844}});
      const page=await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror',err=>errors.push(err.message));
      await page.addInitScript(()=>localStorage.setItem('river_audio',JSON.stringify({music:false,sfx:false})));
      await page.goto(base);
      await page.getByLabel('访问密码').fill(gate);
      await page.getByRole('button',{name:'验证并进入'}).click();
      await page.waitForURL('**/account.html');
      assert.equal(await page.locator('[data-theme-picker]').isVisible(),true);
      if(number==='001')await pick(page,'burgundy');
      await login(page,number);

      return page;
    }
    async function pick(page,id){
      await page.getByRole('button',{name:'网页配色',exact:true}).click();
      await page.locator('.river-theme-dialog [data-theme="'+id+'"]').click();
      await page.waitForFunction(theme=>document.documentElement.dataset.siteTheme===theme,id);
    }
    const kind=page=>page.locator('html').getAttribute('data-site-theme');
    const colors=page=>page.evaluate(()=>['--bg','--surface','--ink'].map(x=>getComputedStyle(document.documentElement).getPropertyValue(x).trim()));
    async function capture(page,id){
      await page.bringToFront();
      await page.screenshot({path:path.join(shots,'theme-'+id+'.png'),timeout:20000});
    }
    const host=await open('001');
    assert.equal(await kind(host),'burgundy');
    const tabs=await host.context().newPage();
    await tabs.goto(base+'/club.html');
    assert.equal(await kind(tabs),'burgundy');
    const palettes=new Set();
    for(const [id,expected] of [['jade','#0c201e'],['noir','#111216'],['burgundy','#1b1013']]){
      await pick(host,id);
      await tabs.waitForFunction(theme=>document.documentElement.dataset.siteTheme===theme,id);
      assert.equal((await colors(host))[0],expected);
      palettes.add((await colors(host)).join('/'));
      await capture(host,id);
    }
    assert.equal(palettes.size,3);
    await host.reload();assert.equal(await kind(host),'burgundy');
    await tabs.goto(base+'/hands.html');assert.equal(await kind(tabs),'burgundy');
    await pick(tabs,'noir');
    await host.waitForFunction(()=>document.documentElement.dataset.siteTheme==='noir');
    await tabs.goto(base+'/club.html?profile');assert.equal(await kind(tabs),'noir');
    await capture(tabs,'club-noir');
    await tabs.close();
    for(const [width,height] of [[320,568],[390,844],[667,375],[1280,800]]){
      await host.setViewportSize({width,height});
      await host.getByRole('button',{name:'网页配色',exact:true}).click();
      await host.getByRole('dialog',{name:'网页配色'}).waitFor();
      assert.equal(await host.locator('.river-theme-dialog [data-theme=noir]').getAttribute('aria-pressed'),'true');
      assert.ok(await host.evaluate(()=>{
        const dialog=document.querySelector('.river-theme-dialog');
        const {left,right,top,bottom}=dialog.getBoundingClientRect();
        return left>=0&&right<=innerWidth&&top>=0&&bottom<=innerHeight&&document.documentElement.scrollWidth<=innerWidth;
      }));
      await capture(host,'picker-'+width);
      await host.keyboard.press('Escape');
    }
    const before=await host.evaluate(()=>RiverAccount.request('/api/shop'));
    await host.locator('.home-identity [data-looks]').click();
    await host.locator('#shopPreview:enabled').waitFor();
    await capture(host,'shop-noir');
    await host.keyboard.press('Escape');
    await host.setViewportSize({width:390,height:844});
    await host.locator('#createBtn').click();
    await host.locator('#waitTip').filter({hasText:'房间已创建'}).waitFor();
    await host.locator('#blindModeSel').selectOption('standard');
    await host.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
    const code=await host.locator('#displayRoomCode').textContent();
    const guest=await open('002');
    assert.equal(await kind(guest),'jade');
    await guest.goto(base+'/#room='+code);await guest.reload();
    await guest.waitForFunction(()=>wsConnected&&mySeatId===1);
    await guest.locator('#readyBtn').click();
    await guest.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
    await host.locator('#startBtn').click();
    await host.locator('.action-call').waitFor();
    await host.locator('.is-3d').waitFor();
    const room=roomManager.games.get(code),revision=room.game.revision;
    await pick(host,'burgundy');
    assert.equal(room.game.revision,revision);
    assert.equal(await kind(guest),'jade');
    assert.deepEqual(await host.evaluate(()=>RiverAccount.request('/api/shop')),before);
    await host.setViewportSize({width:1280,height:800});
    await host.locator('.action-call').scrollIntoViewIfNeeded();
    await capture(host,'table-burgundy');
    await host.locator('.action-call').click();
    await guest.locator('.action-check').waitFor();
    assert.deepEqual(errors,[]);
    console.log('Theme browser passed: login, persistence, cross-tab, responsive, shop, two-player live game.');
  }finally{
    await browser?.close();
    for(const ws of wss.clients)ws.terminate();
    wss.close();server.close();
    const resolved=await fs.realpath(tmp);
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
    assert.match(path.basename(resolved),/^bluff-theme-/);
    await fs.rm(resolved,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
