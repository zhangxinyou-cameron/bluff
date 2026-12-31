const $=id=>document.getElementById(id);
const [fragment,destination]=location.hash.slice(1).split('!');
if(fragment)sessionStorage.setItem('panel',fragment);
history.replaceState(null,'','/');
const token=sessionStorage.getItem('panel');
const notify=text=>$('notice').textContent=text;
let first=true,pending=false,lastUrl='',current;
async function api(cmd,body={}){
  const r=await fetch('/'+cmd,{method:'POST',headers:{Authorization:'Bearer '+token,
    'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(r.status===403)throw Error('请从本机启动器重新打开控制台');
  if(!r.ok)throw Error(await r.text());
  return cmd==='qr'?r.blob():r.json();
}
async function copy(text){
  try{await navigator.clipboard.writeText(text);notify('已复制，访问密码请单独告知朋友');}
  catch{prompt('复制以下信息',text);}
}
function local(){
  $('public').disabled=$('local').checked;
  if($('local').checked)$('public').checked=false;
}
function render(s){
  const running=!!s.port;
  $('setup').hidden=s.active;
  $('live').hidden=!running;
  $('status').textContent=s.busy?'处理中':running?'正在运行':'未启动';
  $('status').classList.toggle('on',running);
  $('quit').disabled=$('restoreBox').disabled=s.active;
  $('version').textContent='THE RIVER  /  v'+s.version;
  $('lines').textContent=s.logs.join('\n');
  $('home').textContent=s.home;
  if(first||current?.active&&!s.active){
    for(const [key,v] of Object.entries(s.config))$(key)[key==='port'?'value':'checked']=v;
    local();
    if(first&&destination==='game'&&running)location.replace('http://127.0.0.1:'+s.port+'/');
  }
  if(current?.backups.join()!==s.backups.join()){
    const list=$('list'),old=list.value;
    list.replaceChildren(new Option('手动输入路径',''),...s.backups.map(id=>new Option(id,id)));
    list.value=s.backups.includes(old)?old:'';
    $('source').hidden=!!list.value;
  }
  if(current?.active&&!s.active&&!s.message)notify('游戏服务已停止，请检查运行日志');
  if(s.message)notify(s.message);
  first=false;
  const changed=current?.port!==s.port;
  current=s;
  if(!running){lastUrl='';return;}
  for(const id of ['rooms','players','network','url'])$(id).textContent=s[id];
  const seconds=Math.max(0,Math.floor((Date.now()-s.started)/1000));
  $('uptime').textContent=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(v=>String(v).padStart(2,'0')).join(':');
  $('game').href=$('play').href=$('game').textContent='http://127.0.0.1:'+s.port+'/';
  $('reconnect').disabled=s.config.local;
  $('reconnect').textContent=s.config.public||s.url?'重新测速':'开启公网邀请';
  $('routes').replaceChildren(...(s.lines||[]).map(line=>{
    const row=document.createElement('div'),btn=document.createElement('button');
    row.className='row';
    const active=!!line.url&&s.url===line.url;
    const mins=Math.max(0,Math.ceil((line.expires-Date.now())/60000));
    const time=line.expires?' · 约 '+mins+' 分钟'+(mins<=5?' 即将到期':''):'';
    row.append(line.name+' · '+(line.ms==null?line.status:line.ms+' ms')+time);
    btn.textContent=active?'邀请线路':'切换';
    btn.disabled=active||!line.url;
    btn.onclick=()=>run('switch',{name:line.name});
    row.append(btn);return row;
  }));
  $('copy').hidden=$('invite').hidden=!s.url;
  if(changed){
    $('lan').replaceChildren(...s.ips.map(ip=>{
      const row=document.createElement('div'),btn=document.createElement('button');
      const addr='http://'+ip+':'+s.port;
      row.className='row';
      btn.textContent='复制';
      btn.onclick=()=>copy(addr);
      row.append('局域网　'+addr,btn);
      return row;
    }));
  }
  if(lastUrl!==s.url||!s.url){
    lastUrl=s.url;
    $('qr').hidden=true;
    if($('qr').src)URL.revokeObjectURL($('qr').src);
    if(s.url)api('qr').then(blob=>{
      if(current.url!==s.url)return;
      $('qr').src=URL.createObjectURL(blob);
      $('qr').hidden=false;
    }).catch(()=>notify('二维码获取失败，请复制地址'));
  }
}
let timer;
async function run(cmd,body){
  if(pending)return;
  pending=true;
  clearTimeout(timer);
  if(cmd!=='status')notify('正在处理…');
  try{
    render(await api(cmd,body));
    if(cmd==='quit'){document.querySelector('main').textContent='管理程序已退出，可以关闭本页。';return;}
  }catch(e){
    if(e instanceof TypeError){$('status').textContent='连接中断';notify('请重新打开启动器');}
    else notify(e.message);
  }finally{pending=false;}
  timer=setTimeout(()=>run('status'),2000);
}
$('start').onsubmit=e=>{
  e.preventDefault();
  if(pending)return;
  const form={password:$('password').value,port:Number($('port').value)};
  $('password').value='';
  $('password').type='password';
  $('show').textContent='显示';
  for(const k of ['local','leagues','public','auto'])form[k]=$(k).checked;
  run('start',form);
};
$('show').onclick=()=>{
  const hide=$('password').type==='text';
  $('password').type=hide?'password':'text';
  $('show').textContent=hide?'显示':'隐藏';
};
$('local').onchange=local;
$('copy').onclick=()=>copy(current.url);
$('invite').onclick=()=>copy('♠ THE RIVER · 私人牌桌\n邀请你加入本场牌局\n'+current.url+'\n请向房主索取本次访问密码');
$('list').onchange=()=>$('source').hidden=!!$('list').value;
$('restore').onclick=()=>{
  if(confirm('请确认原服务器已经关闭。导入将备份并替换当前数据，是否继续？'))
    run('restore',{id:$('list').value,source:$('source').value.trim(),confirm:true});
};
$('stop').onclick=()=>{
  if(confirm('当前有 '+current.players+' 个在线连接。停服会中断未结束的牌局，确认停止？'))run('stop',{confirm:true});
};
$('reconnect').onclick=()=>{
  run('reconnect');
};
for(const id of ['folder','backup','shortcuts','quit'])$(id).onclick=()=>run(id);
const tabs=[...document.querySelectorAll('nav button[data-panel]')];
for(const tab of tabs)tab.onclick=()=>{
  const show=$(tab.dataset.panel).hidden;
  for(const btn of tabs){
    const selected=tab===btn&&show;
    $(btn.dataset.panel).hidden=!selected;
    btn.setAttribute('aria-pressed',selected);
  }
  if(show)$(tab.dataset.panel).scrollIntoView({block:'nearest'});
};
run('status');
