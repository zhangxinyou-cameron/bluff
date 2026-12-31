const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn,execFileSync}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const {Storage}=require('../desktop/storage');
const {SkinShop}=require('../skin-shop');
const {writeRecord}=require('../local-store');

function fixture(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'Bluff 测试 '));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:4}));
  return base;
}

test('migration copies original data, verifies backups, retains rollback and independent skin files',t=>{
  const base=fixture(t),store=new Storage(path.join(base,'new'));
  const src=path.join(base,'old','data');
  const acc=path.join(src,'accounts');
  writeRecord(acc,'alice',{uid:'alice',credentials:{hash:'fixture'}});
  writeRecord(path.join(store.library,'custom-skins'),'example',{id:1});
  store.recover(src);
  const file=path.join(store.library,'data/accounts/alice.json');
  assert.ok(fs.existsSync(file)&&fs.existsSync(path.join(acc,'alice.json')));
  const backup=path.join(store.backups,store.backup());
  fs.unlinkSync(file);
  store.recover(backup);
  assert.ok(fs.existsSync(file));
  fs.writeFileSync(path.join(backup,'library/data/accounts/alice.json'),'{}');
  assert.throws(()=>store.recover(backup));
  assert.ok(fs.existsSync(file)&&fs.existsSync(path.join(store.library,'custom-skins/example.json')));
  assert.equal(store.backup('daily'),store.backup('daily'));
  assert.ok(store.list().some(id=>id.startsWith('restore-')));
});
test('custom skins supplement built-ins without duplicates',async t=>{
  const base=fixture(t),built=path.resolve(__dirname,'../skins');
  for(const id of ['ruby','new-ruby'])fs.cpSync(path.join(built,'back/ruby'),path.join(base,'back',id),{recursive:true});
  const shop=new SkinShop(base,{},[built,base]);
  const {items}=await shop.scan();
  assert.equal(items.filter(item=>item.id==='ruby'&&item.kind==='back').length,1);
  assert.equal(shop.find('back','new-ruby').item.id,'new-ruby');
});
test('launcher isolation, duplicate launch, occupied port, live export, restart and gate rotation',{timeout:50000},async t=>{
  const base=fixture(t),pkg=process.env.BLUFF_PACKAGE;
  const win=process.platform==='win32';
  const exe=pkg?path.resolve(pkg,win?'Bluff.exe':'Bluff'):process.execPath;
  const args=pkg?['--headless']:[path.resolve(__dirname,'../desktop/main.js'),'--headless'];
  const env={...process.env,BLUFF_HOME:base,BLUFF_SHORTCUT_DIR:base};
  if(pkg){delete env.NODE_PATH;env.PATH=win?process.env.SystemRoot+'\\System32':'/usr/bin:/bin';}
  const child=spawn(exe,args,{env,windowsHide:true,stdio:'ignore'});
  const lock=path.join(base,'panel.json');
  let pid;
  try{
    for(let i=0;i<120&&(!fs.existsSync(lock)||!fs.statSync(lock).size);i++)await wait(100);
    const owner=JSON.parse(fs.readFileSync(lock));pid=owner.pid;
    const {origin,hash}=new URL(owner.url);
    const api=(cmd,body={},from=origin)=>fetch(origin+'/'+cmd,{method:'POST',
      headers:{origin:from,authorization:'Bearer '+hash.slice(1),'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await fetch(origin+'/status')).status,403);
    assert.equal((await api('status',{},'http://other.invalid')).status,403);
    assert.equal((await api('status')).status,200);
    execFileSync(exe,args,{env,windowsHide:true,timeout:8000,stdio:'ignore'});
    assert.equal(JSON.parse(fs.readFileSync(lock)).pid,pid);
    if(pkg){
      const shortcut=await api('shortcuts');
      if(!shortcut.ok)assert.fail(await shortcut.text());
      assert.equal(fs.readdirSync(base).filter(name=>name.endsWith(win?'.lnk':'.desktop')).length,3);
    }
    const input={local:true,public:true,leagues:true,port:Number(new URL(origin).port),password:'test-gate-A'};
    assert.equal((await api('start',{...input,password:'short'})).status,400);
    const gate=(port,password)=>fetch('http://127.0.0.1:'+port+'/login',{method:'POST',body:new URLSearchParams({password}),redirect:'manual'});
    for(const password of ['test-gate-A','test-gate-B']){
      const res=await api('start',{...input,password});
      if(!res.ok)assert.fail(await res.text());
      const state=await res.json();
      assert.ok(state.port&&state.port!==input.port&&!state.url);
      assert.equal((await gate(state.port,password)).status,303);
      assert.equal((await gate(state.port,password==='test-gate-B'?'test-gate-A':'bad-pass')).status,401);
      assert.equal((await api('stop')).status,400);
      assert.equal((await api('restore',{confirm:true})).status,400);
      assert.equal((await api('backup')).status,200);
      assert.equal((await api('stop',{confirm:true})).status,200);
      assert.ok(!fs.readFileSync(path.join(base,'settings.json'),'utf8').includes(password));
    }
    assert.equal((await api('quit')).status,200);
    for(let i=0;i<60&&fs.existsSync(lock);i++)await wait(100);
    assert.ok(!fs.existsSync(lock));pid=null;
  }finally{
    if(pid&&fs.existsSync(lock)){try{process.kill(pid);}catch{}}
    if(!pkg&&child.exitCode===null)child.kill();
  }
});
