const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const {server,wss,access,roomManager}=require('../server');
const {passwordRecord}=require('../access');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// Verify the actual composite (including the rail), not just the transparent
// accessibility elements. A collapsed canvas or edge-on card must fail.
async function checkFaces(page,png) {
  const ratios=await page.evaluate(async encoded=>{
    const image=await createImageBitmap(new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/png'}));
    const sheet=document.createElement('canvas');
    sheet.width=image.width;sheet.height=image.height;
    const ctx=sheet.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);image.close();
    return [...document.querySelectorAll('.is-3d .card:not(.card-back,.card-empty)')].map(card=>{
      const {x,y,width:w,height:h}=card.getBoundingClientRect();
      const rgba=ctx.getImageData(x+.14*w,y+.14*h,w*.72,h*.72).data;
      let count=0;
      for(let i=0;i<rgba.length;i+=4)if(rgba[i]>203&&rgba[i+1]>194&&rgba[i+2]>174)count++;
      return Math.round(count*400/rgba.length);
    });
  },png.toString('base64'));
  assert.ok(ratios.length>=2&&ratios.every(value=>value>42),'visible ivory on each face (%) '+ratios);
}
(async()=>{
  const password='salon-test-only';
  access.configure(await passwordRecord(password));
  roomManager.configureTimings({deal:1900,street:780,ai:240000,turn:240000,action:20});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port+'/';
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const errors=[],dir=path.join(__dirname,'screenshots');
  await fs.mkdir(dir,{recursive:true});
  try{
    for(const n of [6,8,4,2,3,5,7]){
      const ctx=await browser.newContext({viewport:{width:1440,height:900}});
      await ctx.addInitScript(()=>{
        localStorage.setItem('river_audio',JSON.stringify({music:false,sfx:false}));
        localStorage.setItem('starstone_name','南风');
        window.draws=0;window.animationTimes=[];
        const proto=WebGL2RenderingContext.prototype, draw=proto.drawArrays;
        proto.drawArrays=function(...args){
          if(++window.draws%2===0&&!document.getElementById('dealingStage').hidden)window.animationTimes.push(performance.now());
          return draw.apply(this,args);
        };
      });
      const page=await ctx.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror',e=>{errors.push(e.message);console.error(e);});
      page.on('console',m=>{if(['warning','error'].includes(m.type()))console.log(m.text().slice(0,300));});
      page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(base))errors.push('unexpected external resource');});
      await page.goto(base);
      await page.getByLabel('访问密码').fill(password);
      await page.getByRole('button',{name:'验证并进入'}).click();
      await page.waitForFunction(()=>!!window.RiverSession);
      if(n===6)await page.screenshot({path:path.join(dir,'salon-home.png')});
      await page.locator('#createBtn').click();
      await page.locator('#waitTip').filter({hasText:'房间已创建'}).waitFor();
      const room=roomManager.games.get(await page.locator('#displayRoomCode').textContent());
      for(let i=1;i<n;i++){
        await page.locator('#seats>.seat').nth(i).click();
        await page.waitForFunction(()=>!RiverSession.getDiagnostics().pending);
      }
      await page.locator('#startBtn').click();
      await page.waitForFunction(()=>window.draws>0);
      async function capture(name,width,height){
        await page.setViewportSize({width,height});
        await page.waitForFunction(h=>parseInt(document.documentElement.style.getPropertyValue('--play-height'))===h,height);
        await page.evaluate(()=>document.querySelector('#playWorkspace').scrollIntoView({block:'start',behavior:'instant'}));
        await sleep(130);
        const dims=await page.evaluate(()=>{
          const canvas=document.getElementById('salonCanvas');
          const gl=canvas.getContext('webgl2');
          const overlap=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
          const seats=[...document.querySelectorAll('.player-card')].map(e=>e.getBoundingClientRect());
          const me=document.querySelector('.player-card.is-self').getBoundingClientRect();
          const table=canvas.getBoundingClientRect();
          const hands=[...document.querySelectorAll('.hole-cards')].map(e=>e.getBoundingClientRect());
          const board=document.querySelector('#communityCards').getBoundingClientRect();
          return {wide:document.documentElement.scrollWidth>innerWidth,gl:gl.getError(),
            avatars:[...document.querySelectorAll('.player-card .player-avatar')].filter(e=>e.getBoundingClientRect().width>0).length,
            centred:Math.abs(me.x+me.width*.5-table.x-table.width*.5)<1&&me.top>table.y+table.height*.5,
            drawn:window.draws,size:[canvas.width,canvas.height],
            overlap:seats.some((s,i)=>seats.slice(i+1).some(o=>overlap(s,o)))||
              hands.some((s,i)=>overlap(s,board)||hands.slice(i+1).some(o=>overlap(s,o))||
                seats.some(o=>overlap(s,o)))};
        });
        console.log(n,name,width,dims);
        assert.equal(dims.gl,0);
        const png=await page.screenshot({path:path.join(dir,'salon-'+n+'-'+name+'-'+width+'.png')});
        assert.equal(dims.centred,true);
        assert.equal(dims.avatars,n);
        assert.equal(dims.overlap,false);assert.equal(dims.wide,false);
        if(name!=='deal')await checkFaces(page,png);
      }
      if(n===6){await sleep(450);await capture('deal',1440,900);}
      await page.waitForFunction(()=>RiverSession.getDiagnostics().interactiveAt<=RiverSession.getDiagnostics().serverNow);
      await sleep(480);
      await capture('pre',1440,900);
      const times=await page.evaluate(()=>window.animationTimes);
      assert.ok(times.length>2,'a deal spans multiple WebGL frames');
      console.log('deal frames/s',Math.round((times.length-1)*1000/(times.at(-1)-times[0])));
      const before=await page.evaluate(()=>window.draws);
      await sleep(360);
      assert.equal(await page.evaluate(()=>window.draws),before,'idle table should not rerender');
      function act(raise=false){
        const g=room.game,p=g.players[g.currentPlayerIndex];
        const result=roomManager.act(room,p.id,raise?'raise':p.currentBet===g.currentBet?'check':'call',raise?140:undefined);
        assert.ok(result.ok,JSON.stringify(result));
        roomManager.publish(room);
      }
      for(let i=0;i<n&&room.game.phase==='pre_flop';i++){act(i===0);await sleep(55);}
      assert.equal(room.game.phase,'flop');
      await sleep(1250);
      for(let i=0;i<n&&room.game.players[room.game.currentPlayerIndex].id!==0;i++){act(i===0);await sleep(75);}
      await sleep(1850);
      await capture('flop',1440,900);
      await capture('flop',390,844);
      await capture('flop',320,568);
      await capture('flop',844,390);
      if(n===8||n===4){
        await capture('flop',667,375);
        await capture('flop',768,1024);
      }
      await page.locator('#salonView').click();
      await capture('top',1280,800);
      await page.locator('#salonView').click();
      await page.locator('#salonCanvas').waitFor({state:'hidden'});
      await page.setViewportSize({width:390,height:844});
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
      await page.evaluate(()=>document.querySelector('#playWorkspace').scrollIntoView({block:'start',behavior:'instant'}));
      assert.ok(await page.evaluate(()=>{
        const table=document.querySelector('.table').getBoundingClientRect();
        const me=document.querySelector('.is-self.player-card').getBoundingClientRect();
        const hand=document.querySelector('.is-self .hole-cards').getBoundingClientRect();
        return Math.abs(me.x+me.width/2-table.x-table.width/2)<1&&me.y>table.y+table.height/2&&
          Math.abs(hand.x+hand.width/2-table.x-table.width/2)<1&&hand.bottom<=me.top;
      }),'2D compatibility mode also centres the viewer');
      await page.screenshot({path:path.join(dir,'salon-'+n+'-flat-390.png')});
      await page.locator('#salonView').click();
      await page.locator('.is-3d').waitFor();
      if(n===6) {
        const supported=await page.evaluate(()=>{
          window.lose=document.querySelector('#salonCanvas').getContext('webgl2').getExtension('WEBGL_lose_context');
          window.lose?.loseContext();
          return !!window.lose;
        });
        if(supported){
          await page.locator('#salonCanvas').waitFor({state:'hidden'});
          await page.evaluate(()=>window.lose.restoreContext());
          await page.locator('.is-3d').waitFor();
        }
      }
      if(n===2){
        await page.addInitScript(()=>{
          const original=HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext=function(kind,...args){
            return kind==='webgl2'?null:original.call(this,kind,...args);
          };
        });
        await page.reload();
        await page.locator('#salonView').filter({hasText:'2D'}).waitFor();
        await page.locator('#actionPanel .action-call').waitFor();
        assert.equal(await page.locator('.hole-cards .card-back').first().evaluate(c=>getComputedStyle(c).opacity),'1');
      }
      await ctx.close();
    }
    assert.deepEqual(errors,[]);
    console.log('3D table passed');
  }finally{
    await browser.close();
    for(const ws of wss.clients)ws.terminate();
    await new Promise(r=>wss.close(r));await new Promise(r=>server.close(r));
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
