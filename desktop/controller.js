const fs=require('node:fs');
const path=require('node:path');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {passwordRecord}=require('../access');
const {writeRecord}=require('../local-store');
const {startRoutes}=require('../routes');
const {Storage,read,day}=require('./storage');
const {root,tunnel,open,shortcuts}=require('./system');
const {version}=require('../package.json');

function controller(home){
  const store=new Storage(home);
  const logDir=path.join(home,'logs');
  fs.mkdirSync(logDir,{recursive:true});
  const logs=[];
  const log=message=>{
    const line=new Date().toLocaleTimeString('zh-CN')+'  '+String(message).trim().slice(0,800);
    logs.unshift(line);
    if(logs.length>60)logs.pop();
    try{fs.appendFileSync(path.join(logDir,day()+'.log'),line+'\n',{mode:0o600});}catch{}
  };
  const file=path.join(home,'settings.json');
  const config={port:3000,local:false,public:true,auto:true,leagues:true};
  if(fs.existsSync(file)){
    const old=read(file);
    for(const k of Object.keys(config))if(typeof old[k]===typeof config[k])config[k]=old[k];
    if(old.version!==version)store.backup('update');
  }
  const save=()=>writeRecord(home,'settings',{...config,version});
  save();
  const blank=()=>({port:0,players:0,rooms:0,ips:[],url:'',network:'未开启',started:0});
  let game,secret,stopTunnel,busy=false,state=blank(),qr='';
  function disconnect(){
    stopTunnel?.stop();
    stopTunnel=null;
    state.url=qr='';
    state.network='未开启';
  }
function connect(){
    if(stopTunnel){stopTunnel.refresh();return;}
    state.network='正在验证公网线路';
    stopTunnel=startRoutes({port:state.port,secret,exe:tunnel,log,update(info){
      if(!game?.connected)return;
      state.lines=info.lines;
      game.send({routes:info});
      const line=info.lines.find(l=>l.url&&l.url===info.url);
      state.network=line?'公网已连接 · '+line.name:'暂无可用线路，正在重试';
      if(state.url===info.url)return;
      state.url=info.url;qr='';
      if(!state.url){log(state.network);return;}
      const code=require('qrcode-generator')(0,'M');
      code.addData(state.url);code.make();qr=code.createSvgTag(5,20);
      log('邀请线路已切换至 '+line.name);
    }});
  }
  async function start(input){
    if(typeof input.password!=='string'||!input.password.trim()||input.password.length<8||input.password.length>128)
      throw Error('访问密码需要 8–128 个字符，不能全为空格');
    if(!Number.isInteger(input.port)||input.port<1024||input.port>65535)throw Error('端口应为 1024–65535');
    for(const f of ['server.js','public/index.html','desktop/game.js','skins']){
      if(!fs.existsSync(path.join(root,f)))throw Error('缺少 '+f+'，请重新解压发行包');
    }
    const record=await passwordRecord(input.password);
    for(const k of ['auto','public','local','leagues'])config[k]=!!input[k];
    config.port=input.port;
    if(config.local)config.public=false;
    save();
    store.backup('daily');
    const child=game=fork(path.join(__dirname,'game.js'),[],{windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],execArgv:[]});
    child.stderr.on('data',data=>log(data.toString().split('\n')[0]));
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{reject(Error('开服超时，请查看日志'));child.kill();},90000);
      child.on('error',err=>{log(err.message);reject(err);});
      child.once('close',()=>{
        clearTimeout(timeout);
        disconnect();
        game=null;
        state=blank();
        log('游戏服务已停止');
        reject(Error('游戏服务提前退出，请查看日志'));
      });
      child.on('message',msg=>{
        if(msg.error){reject(Error(msg.error));return;}
        if(msg.backup||msg.backupError){log(msg.backup||msg.backupError);return;}
        if(msg.port){
          secret=msg.secret;delete msg.secret;
          clearTimeout(timeout);
          state.started=Date.now();
          log('游戏服务已启动，端口 '+msg.port+(msg.port!==config.port?'（原端口不可用，已自动切换）':''));
          resolve();
        }
        Object.assign(state,msg);
      });
      child.send({record,home,port:config.port,leagues:config.leagues,local:config.local});
    });
    if(config.public)connect();
    if(config.local)state.network='仅本机访问';
    if(config.auto)open(gameUrl());
  }
  const gameUrl=()=>state.port?'http://127.0.0.1:'+state.port+'/':'';
  async function backup(kind){
    if(!game)return store.backup(kind);
    const child=game;
    return new Promise((resolve,reject)=>{
      const end=()=>{cleanup();reject(Error('备份中断'));};
      const receive=msg=>{
        if(!msg.backup&&!msg.backupError)return;
        cleanup();
        if(msg.backup)resolve(msg.backup);
        else reject(Error(msg.backupError));
      };
      function cleanup(){child.off('message',receive);child.off('close',end);}
      child.on('message',receive);
      child.once('close',end);
      child.send(kind);
    });
  }
  let lastDay=day();
  const daily=setInterval(async()=>{
    if(lastDay===day()||busy||state.players)return;
    busy=true;
    try{await backup('daily');lastDay=day();}catch(e){log(e.message);}finally{busy=false;}
  },60000);
  daily.unref();
  async function action(cmd,input={}){
    if(busy)throw Error('正在处理上一个操作');
    busy=true;
    try{
      if(cmd==='start'&&!game){await start(input);return '开服成功';}
      if(cmd==='stop'&&game&&input.confirm===true){
        disconnect();
        const closed=once(game,'close');
        game.send('stop');
        await closed;
        return '已停服';
      }
      if(cmd==='switch'&&stopTunnel){stopTunnel.select(input.name);return '已更新邀请线路，牌桌将在手间切换';}
      if(cmd==='reconnect'&&state.port&&!config.local){config.public=true;connect();return '正在检测线路';}
      if(cmd==='backup')return '已导出到 backups / '+await backup('export');
      if(cmd==='restore'&&!game&&input.confirm===true){
        const source=input.id&&store.list().includes(input.id)?path.join(store.backups,input.id):input.source;
        if(!source)throw Error('请先选择备份或填写导入路径');
        store.recover(source);
        log('数据已恢复，原数据已备份');
        return logs[0];
      }
      if(cmd==='folder'){open(home);return home;}
      if(cmd==='shortcuts'){shortcuts();return '已创建桌面快捷方式';}
      if(cmd==='quit'&&!game)return '已退出管理程序';
      throw Error('请先检查服务状态并确认操作');
    }catch(e){log(e.message);throw e;}
    finally{busy=false;}
  }
  log('控制面板已就绪');
  return {action,gameUrl,qr:()=>qr,dispose(){clearInterval(daily);disconnect();game?.kill();},
    status:()=>({...state,busy,home,config,logs,version,backups:store.list(),active:!!game})};
}
module.exports={controller};
