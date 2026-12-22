const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function main(){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'Bluff 浏览器 '));
  const lock=path.join(home,'panel.json');
  const pkg=process.env.BLUFF_PACKAGE;
  const exe=pkg?path.resolve(pkg,process.platform==='win32'?'Bluff.exe':'Bluff'):process.execPath;
  const child=spawn(exe,pkg?['--headless']:[path.resolve(__dirname,'../desktop/main.js'),'--headless'],
    {env:{...process.env,BLUFF_HOME:home},stdio:'ignore',windowsHide:true});
  let pid,browser;
  const errors=[];
  try{
    for(let i=0;i<100&&!fs.existsSync(lock);i++)await wait(100);
    const owner=JSON.parse(fs.readFileSync(lock));pid=owner.pid;
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
    const page=await browser.newPage({viewport:{width:1120,height:890}});
    page.on('pageerror',err=>errors.push(err.message));
    page.on('dialog',d=>d.accept());
    await page.goto(owner.url);
    await page.locator('#password').waitFor();
    const shots=path.join(__dirname,'screenshots');
    fs.mkdirSync(shots,{recursive:true});
    await page.screenshot({path:path.join(shots,'launcher.png'),fullPage:true});
    await page.uncheck('#auto');
    await page.locator('summary').click();
    await page.check('#local');
    await page.fill('#password','only-for-ui-test');
    await page.click('#start .gold');
    await page.locator('#live').waitFor({timeout:12000});
    const game=await page.locator('#game').getAttribute('href');
    const player=await browser.newPage();
    await player.goto(game);
    await player.getByLabel('访问密码').fill('only-for-ui-test');
    await player.getByRole('button',{name:'验证并进入'}).click();
    await player.waitForURL('**/account.html');
    await player.click('#accountToggle');
    for(const [name,value] of Object.entries({number:'12345678',password:'7',confirmation:'7'})){
      await player.fill('#accountForm [name='+name+']',value);
    }
    await player.click('#accountSubmit');
    await player.click('#createBtn');
    await player.locator('#waitTip').filter({hasText:'房间已创建'}).waitFor();
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('rooms').textContent==='1');
    await page.screenshot({path:path.join(shots,'launcher-live.png'),fullPage:true});
    await page.setViewportSize({width:360,height:780});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.click('[data-panel=data]');
    await page.click('#backup');
    await page.locator('#notice').filter({hasText:'已导出'}).waitFor();
    await page.click('#stop');
    await page.locator('#setup').waitFor();
    await page.selectOption('#list',{index:1});
    await page.click('#restore');
    await page.locator('#notice').filter({hasText:'已恢复'}).waitFor();
    await page.click('#quit');
    await page.getByText('管理程序已退出',{exact:false}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS dashboard, game access, account, room, refresh, mobile, export, stop, restore, quit');
  }finally{
    await browser?.close();
    if(pid&&fs.existsSync(lock)){try{process.kill(pid);}catch{}}
    if(!pkg&&child.exitCode===null)child.kill();
    fs.rmSync(home,{force:true,recursive:true,maxRetries:5});
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
