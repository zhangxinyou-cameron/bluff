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
    configureIdentity(tmp);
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
    const pair=p=>p.locator('#looksPair').textContent();
    const capture=(p,name)=>p.screenshot({path:path.join(shots,'looks-'+name+'.png')});
    const host=await open('001');
    await host.locator('.home-identity [data-looks]').click();
    assert.equal(await pair(host),'墨金 · 翡翠绿');
    for(const [width,height] of [[390,844],[320,568],[667,375],[1280,800]]){
      await host.setViewportSize({width,height});
      const fit=await host.locator('#looksDialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.scrollHeight<=d.clientHeight+1);
      assert.ok(fit,'dialog must fit '+width+'x'+height);
      await capture(host,'menu-'+width);
    }
    await host.getByRole('radio',{name:'竹影'}).check();
    await host.getByRole('radio',{name:'深海蓝'}).check();
    await host.locator('#looksDone').click();
    await host.reload();
    await host.locator('#homeProfile').waitFor();
    assert.equal(await pair(host),'竹影 · 深海蓝');
    await login(host,'002');
    assert.equal(await pair(host),'墨金 · 翡翠绿');
    await login(host,'001',false);
    assert.equal(await pair(host),'竹影 · 深海蓝');
    await host.setViewportSize({width:390,height:844});
    await host.locator('#createBtn').click();
    await host.locator('#waitTip').filter({hasText:'房间已创建'}).waitFor();
    await host.locator('#blindModeSel').selectOption('standard');
    await host.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
    const code=await host.locator('#displayRoomCode').textContent();
    await host.locator('#waitLooks').click();
    await host.getByRole('radio',{name:'红钻'}).check();
    await host.keyboard.press('Escape');
    const guest=await open('003');
    await guest.goto(base+'/#room='+code);
    await guest.reload();
    await guest.waitForFunction(()=>wsConnected&&mySeatId===1);
    await guest.locator('#readyBtn').click();
    await guest.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
    await host.locator('#startBtn').click();
    await host.locator('.action-call').waitFor();
    await host.locator('.is-3d').waitFor();
    await host.waitForTimeout(1750);
    await capture(host,'ruby-ocean');
    const room=roomManager.games.get(code),revision=room.game.revision;
    await host.locator('.top-bar [data-looks]').click();
    const results=await host.evaluate(async()=>{
      const wait=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      const hashes=new Set();
      window.sampleFrame=true;
      for(const back of document.querySelectorAll('#backChoices input')){
        back.click();
        for(const felt of document.querySelectorAll('#feltChoices input')){
          window.frameSignature=null;
          felt.click();
          await wait();
          if(window.frameSignature===null)throw Error('a theme change did not draw');
          hashes.add(window.frameSignature);
        }
      }
      window.sampleFrame=false;
      return {count:hashes.size,error:document.querySelector('#salonCanvas').getContext('webgl2').getError()};
    });
    assert.deepEqual(results,{count:30,error:0});
    assert.equal(room.game.revision,revision);
    assert.equal(await pair(guest),'墨金 · 翡翠绿');
    await host.getByRole('radio',{name:'弦月'}).check();
    await host.getByRole('radio',{name:'暮烟紫'}).check();
    await host.locator('#looksDone').click();
    await capture(host,'plum');
    await host.locator('#salonView').click();
    assert.equal(await host.locator('#salonView').textContent(),'俯视');
    await host.locator('#salonView').click();
    await host.locator('.salon-table:not(.is-3d)').waitFor();
    assert.ok(await host.locator('.hole-cards .card-back').first().evaluate(el=>
      getComputedStyle(el).backgroundImage===document.querySelector('#backChoices input:checked + i').style.backgroundImage));
    await capture(host,'flat');
    await host.locator('#salonView').click();
    await host.locator('.is-3d').waitFor();
    assert.equal(await pair(host),'弦月 · 暮烟紫');
    await guest.locator('.top-bar [data-looks]').click();
    await host.locator('.action-call').click();
    await guest.locator('#looksDialog').waitFor({state:'hidden'});
    await guest.locator('.action-check').waitFor();
    await host.locator('.top-bar [data-looks]').click();
    await host.locator('#looksReset').click();
    assert.equal(await pair(host),'墨金 · 翡翠绿');
    assert.deepEqual(errors,[]);
    console.log('Appearance passed: 30 distinct WebGL frames, 4 viewports, 2 clients, profile isolation, refresh, turn prompt, 2D and reset.');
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
