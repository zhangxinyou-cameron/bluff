const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {home,open}=require('./system');
const {controller}=require('./controller');

async function launch(){
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  if(process.argv.includes('--data')){open(home);return;}
  const lock=path.join(home,'panel.json');
  const token=randomBytes(32).toString('hex');
  const wantGame=process.argv.includes('--game');
  function show(url){
    if(process.argv.includes('--headless'))console.log(url);
    else open(url);
  }
  const panel=http.createServer({requestTimeout:10000},async(req,res)=>{
    function send(status,body='',type='text/plain; charset=utf-8'){
      res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; img-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'"});
      res.end(body);
    }
    if('http://'+req.headers.host!==origin)return send(403);
    try{
      const pages=new Map([['/',['panel.html','text/html; charset=utf-8']],['/panel.js',['panel.js','text/javascript']],
        ['/panel.css',['panel.css','text/css']],['/icon.png',['icon.png','image/png']]]);
      if(req.method==='GET'&&pages.has(req.url)){
        const [file,type]=pages.get(req.url);
        return send(200,fs.readFileSync(path.join(__dirname,file)),type);
      }
      if(req.method!=='POST'||req.headers.origin!==origin||req.headers.authorization!=='Bearer '+token||
        req.headers['content-type']!=='application/json')return send(403);
      let raw='';
      req.setEncoding('utf8');
      for await(const part of req){raw+=part;if(raw.length>8192)return send(413);}
      const input=JSON.parse(raw);
      const cmd=req.url.slice(1);
      if(cmd==='qr')return send(200,app.qr(),'image/svg+xml');
      const message=cmd==='status'?'':await app.action(cmd,input);
      send(200,JSON.stringify({...app.status(),message}),'application/json');
      if(cmd==='quit'){panel.close();panel.closeIdleConnections();}
    }catch(err){send(400,err instanceof SyntaxError?'数据格式错误，请检查备份':err.message);}
  });
  let origin,app;
  panel.listen(0,'127.0.0.1');
  await once(panel,'listening');
  origin='http://127.0.0.1:'+panel.address().port;
  const url=origin+'/#'+token;
  const owner=JSON.stringify({pid:process.pid,url,cli:process.argv.includes('--cli')});
  try{
    try{fs.writeFileSync(lock,owner,{flag:'wx',mode:0o600});}
    catch(e){
      if(e.code!=='EEXIST')throw e;
      let raw=fs.readFileSync(lock,'utf8');
      for(let i=0;!raw&&i<20;i++){
        await new Promise(resolve=>setTimeout(resolve,25));
        raw=fs.readFileSync(lock,'utf8');
      }
      const old=JSON.parse(raw);
      try{process.kill(old.pid,0);}
      catch(err){
        if(err.code!=='ESRCH')throw err;
        fs.unlinkSync(lock);
        panel.close();
        return launch();
      }
      if(!/^http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64}$/.test(old.url))throw Error('管理地址无效');
      if(old.cli)throw Error('终端服务正在使用数据目录，请先关闭终端服务');
      show(old.url+(wantGame?'!game':''));
      panel.close();
      return;
    }
    const cleanup=()=>{
      app?.dispose();
      if(fs.existsSync(lock)&&fs.readFileSync(lock,'utf8')===owner)fs.unlinkSync(lock);
    };
    process.once('exit',cleanup);
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>process.exit());
    if(process.argv.includes('--cli')){
      const store=new (require('./storage').Storage)(home);
      store.backup('daily');
      await require('../server').startServer(3000,path.join(store.library,'data'),
        [path.resolve(__dirname,'../skins'),path.join(store.library,'custom-skins')]);
      panel.close();
      return;
    }
    app=controller(home);
    show(url);
  }catch(err){panel.close();throw err;}
}
launch().catch(err=>{
  console.error(err.message);
  try{
    const file=path.join(home,'startup-error.txt');
    fs.writeFileSync(file,'启动失败，请检查目录权限和发行包完整性。\n'+err.message);
    open(file);
  }catch{}
  process.exitCode=1;
});
