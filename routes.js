'use strict';
const {spawn,execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const WebSocket=require('ws');
const {startQuickTunnel}=require('./tunnel');
const hosts={
  Pinggy:['anonymous@free.pinggy.io','443','0',/https:\/\/[\w.-]+\.pinggy-free\.link\b/i],
  'localhost.run':['nokey@localhost.run','22','80',/https:\/\/[\w.-]+\.lhr\.life\b/i]
};
const win=process.platform==='win32';
function ssh(name,port,ready,failed){
  const [host,sshPort,remote,pattern]=hosts[name];
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'river-ssh-'));
  const clean=()=>{try{fs.rmSync(dir,{recursive:true,force:true});}catch{}};
  let child;
  try{
    execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-C','river','-f','key'],{cwd:dir,windowsHide:true,timeout:5000,stdio:'ignore'});
    child=spawn('ssh',['-F',win?'NUL':'/dev/null','-T','-p',sshPort,'-o','BatchMode=yes','-o','IdentityAgent=none',
      '-o','IdentitiesOnly=yes','-o','IdentityFile=key','-o','PreferredAuthentications=publickey',
      '-o','UserKnownHostsFile=hosts','-o','StrictHostKeyChecking=accept-new','-o','ServerAliveInterval=15',
      '-o','ServerAliveCountMax=3','-o','ConnectTimeout=20','-o','ExitOnForwardFailure=yes',
      '-R',remote+':127.0.0.1:'+port,host],{cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe']});
  }catch{clean();throw Error('请安装 OpenSSH 客户端');}
  let buf='',issued=false,stopped=false;
  const timer=setTimeout(()=>child.kill(),45000);
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
    if(issued||stopped)return;
    buf=(buf+chunk).slice(-8192);
    const url=buf.match(pattern)?.[0];
    if(url){clearTimeout(timer);issued=true;ready(url);}
  });
  child.on('error',()=>{});
  child.once('close',()=>{
    clean();clearTimeout(timer);
    if(!stopped)failed(issued?'线路中断':'SSH 未连接，请检查 OpenSSH 或网络');
  });
  return ()=>{stopped=true;clearTimeout(timer);child.kill();clean();};
}

// Verify the instance and the browser transport, not just a successful HTTP status.
async function probe(url,secret){
  const target=url+'/_river/check';
  const res=await fetch(target,{signal:AbortSignal.timeout(8000),redirect:'error'});
  if(!res.ok||await res.text()!==secret)throw Error('HTTPS 验证失败');
  return new Promise((resolve,reject)=>{
    const ws=new WebSocket(target.replace(/^http/,'ws'),['river',randomUUID()],{origin:url,handshakeTimeout:8000,maxPayload:256});
    const timer=setTimeout(()=>ws.terminate(),12000);
    let start;
    ws.on('open',()=>{start=Date.now();ws.send('ping');});
    ws.on('message',data=>{if(data.toString()===secret)resolve(Date.now()-start);ws.terminate();});
    ws.on('error',reject);
    ws.on('close',()=>{clearTimeout(timer);reject(Error('WS 未连接'));});
  });
}
function startRoutes({port,secret,exe,update,log=console.log,check=probe,launch}){
  const lines=['Cloudflare','Pinggy','localhost.run'].map(name=>({name,url:'',ms:null,status:'连接中',expires:0}));
  let active,closed=false,manual=false;
  const timers=new Set();
  function later(fn,ms){
    const timer=setTimeout(()=>{timers.delete(timer);if(!closed)fn();},ms);
    timers.add(timer);
  }
  const healthy=()=>lines.filter(l=>l.url&&l.ms!=null).sort((a,b)=>a.ms-b.ms);
  function report(){
    const good=healthy();
    if(active?.expires&&active.expires-Date.now()<300000)manual=false;
    if(!good.includes(active)){active=good[0];manual=false;}
    if(!manual&&good.length){
      const best=good.find(l=>!l.expires||l.expires-Date.now()>300000)||good[0];
      if(active!==best&&(active.expires&&active.expires-Date.now()<300000||
         Date.now()-active.since<20000&&best.ms+50<active.ms))active=best;
    }
    update({url:active?.url||'',lines:lines.map(({name,status,url,ms,expires})=>({name,status,url:ms==null?'':url,ms,expires}))});
  }
  async function verify(line){
    if(!line.url||line.testing||closed)return;
    const url=line.url;
    line.testing=true;
    try{
      const ms=await check(url,secret);
      if(closed||line.url!==url)return;
      line.ms=ms;line.failures=0;line.status='可用';
    }catch{
      if(closed||line.url!==url)return;
      if(++line.failures>=2){line.ms=null;line.status='公网探测失败';}
      else line.status='正在复核';
      later(()=>verify(line),line.failures===1?2000:18000);
    }finally{line.testing=false;if(!closed)report();}
  }
  function start(line){
    if(closed)return;
    line.stop?.();
    const generation=line.id=randomUUID();
    Object.assign(line,{ms:null,url:'',expires:0,status:'连接中',failures:0});
    function ready(url){
      if(closed||line.id!==generation)return;
      line.url=url;line.since=Date.now();line.status='验证中';
      if(line.name==='Pinggy')line.expires=line.since+3600000;
      verify(line);
    }
    function failed(reason){
      if(closed||line.id!==generation)return;
      line.url='';line.ms=null;line.status=reason;line.expires=0;log(line.name+' · '+reason);
      report();
      if(line.name!=='Cloudflare')later(()=>{if(line.id===generation)start(line);},60000);
    }
    try{
      if(launch)line.stop=launch(line.name,ready,failed);
      else if(line.name!=='Cloudflare')line.stop=ssh(line.name,port,ready,failed);
      else if(!exe||!fs.existsSync(exe))failed('未找到 cloudflared');
      else line.stop=startQuickTunnel(exe,port,{onReady:ready,log:msg=>{
        if(msg.includes('HTTP 429'))line.limited=true;
        if(/未能建立|中断|无法运行/.test(msg))failed(line.limited?'限流 429':'连接失败');
        if(msg.includes('已用完'))later(()=>{if(line.id===generation)start(line);},600000);
      }});
    }catch(e){failed(e.message);}
  }
  const refresh=()=>{for(const line of lines)verify(line);report();};
  const interval=setInterval(refresh,25000);
  for(const line of lines)start(line);
  report();
  return {refresh,select(name){
    const line=healthy().find(l=>l.name===name);
    if(!line)throw Error('该线路未通过连接检测');
    manual=true;active=line;report();
  },stop(){
    if(closed)return;
    closed=true;clearInterval(interval);for(const t of timers)clearTimeout(t);
    for(const line of lines)line.stop?.();
  }};
}
module.exports={startRoutes,probe};
