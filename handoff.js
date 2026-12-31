const {randomBytes,createHash}=require('node:crypto');
const {WebSocketServer}=require('ws');
const token=()=>randomBytes(32).toString('base64url');
function network({server,wss,access,manager,accounts}){
  const health=new WebSocketServer({noServer:true,maxPayload:32});
  const secret=token(),tickets=new Map();
  let routes={url:'',lines:[]};
  const byHost=host=>routes.lines.find(l=>l.url&&new URL(l.url).host===host);
  const current=t=>{
    const login=accounts()?.sessions.get(t.ws.accountToken);
    const room=manager.games.get(t.code),person=room?.people.get(t.id);
    return t.until>Date.now()&&access.sessions.get(t.ws.accessKey)>Date.now()&&login?.expires>Date.now()&&
      login.gateKey===t.ws.accessKey&&login.uid===person?.uid&&person?.token===t.seatToken&&
      !person.retired&&!person.kicked&&!t.ws.superseded&&!t.ws.accountRevoked&&
      (!person.connected||manager.connections.get(t.code)?.get(t.id)===t.ws);
  };
  function send(ws,force=false){
    const room=manager.games.get(ws.roomCode),person=room?.people.get(ws.seatId);
    if(!person||!ws.uid||ws.readyState!==1||!ws.pageOrigin||!ws.routeName)return;
    if(!force&&ws.sentRoutes>Date.now()-20000)return;
    ws.sentRoutes=Date.now();
    const items=[];
    for(const line of routes.lines){
      if(!line.url)continue;
      const key=token(),proof=token();
      tickets.set(key,{ws,proof,target:line.url,code:room.code,id:ws.seatId,seatToken:person.token,until:Date.now()+180000});
      items.push({url:line.url,name:line.name,key,proof,expires:line.expires});
    }
    ws.send(JSON.stringify({type:'routes',items,primary:routes.url,active:ws.routeName}));
  }
  function consume(req,key,kind){
    const t=tickets.get(key);
    if(!t||!current(t)||t.ws.pageOrigin!==req.headers.origin||new URL(t.target).host!==req.headers.host||
       !byHost(req.headers.host)||!!t.page!==(kind==='page'))return;
    tickets.delete(key);
    return t;
  }
  const timer=setInterval(()=>{
    for(const [key,t] of tickets)if(t.until<=Date.now())tickets.delete(key);
    for(const ws of wss.clients)send(ws);
  },10000);
  timer.unref();
  server.once('close',()=>clearInterval(timer));
  function update(next){
    if(routes.url===next.url&&routes.lines.map(l=>l.url).join('|')===next.lines.map(l=>l.url).join('|'))return;
    const lost=routes.lines.filter(l=>l.url&&!next.lines.some(n=>n.url===l.url));
    routes=next;
    for(const l of lost)manager.protectRoute(l.url);
    for(const ws of wss.clients)send(ws,true);
  }
  function upgrade(req,socket,head){
    if(req.url==='/_river/check'){
      if(!req.headers.origin||!['https://'+req.headers.host,'http://'+req.headers.host].includes(req.headers.origin)){socket.destroy();return true;}
      health.handleUpgrade(req,socket,head,ws=>{
        const timeout=setTimeout(()=>ws.terminate(),6000);
        ws.on('error',()=>{});ws.once('close',()=>clearTimeout(timeout));
        ws.once('message',()=>{ws.send(secret);ws.close();});
      });
      return true;
    }
    if(req.url!=='/_river/move')return false;
    const key=req.headers['sec-websocket-protocol']?.match(/^river,\s*([a-zA-Z0-9_-]{43})$/)?.[1];
    const t=consume(req,key,'socket');
    if(!t){socket.destroy();return true;}
    wss.handleUpgrade(req,socket,head,ws=>{
      ws.transfer=t;
      ws.send(JSON.stringify({type:'verified',proof:t.proof}));
      wss.emit('connection',ws,req,{uid:t.ws.uid,token:t.ws.accountToken});
      const timer=setTimeout(()=>{if(!ws.roomCode)ws.terminate();},10000);
      timer.unref();
    });
    return true;
  }
  function joined(ws,req){
    const line=byHost(req.headers.host);
    if(line&&req.headers.origin){
      ws.routeName=line.name;ws.routeUrl=line.url;ws.pageOrigin=req.headers.origin;
      send(ws,true);
    }
  }
  function page(ws){
    if(!ws.routeUrl||!ws.roomCode||!ws.uid||ws.lastPage>Date.now()-5000)return;
    ws.lastPage=Date.now();
    const key=token();
    tickets.set(key,{ws,page:true,target:ws.routeUrl,code:ws.roomCode,id:ws.seatId,
      seatToken:manager.games.get(ws.roomCode)?.people.get(ws.seatId)?.token,until:Date.now()+15000});
    ws.send(JSON.stringify({type:'pageTicket',key,target:ws.routeUrl}));
  }
  async function http(req,res){
    if(req.url==='/_river/check'){
      res.writeHead(200,{'Cache-Control':'no-store','Content-Type':'text/plain'});res.end(secret);return true;
    }
    if(req.url!=='/_river/page'||req.method!=='POST')return false;
    let body='';
    for await(const chunk of req){body+=chunk;if(body.length>256)break;}
    const t=consume(req,new URLSearchParams(body).get('ticket'),'page');
    res.setHeader('Cache-Control','no-store');
    if(!t){res.writeHead(403);res.end('Expired');return true;}
    const a=accounts(),gate=token(),hash=createHash('sha256').update(gate).digest('hex');
    const expires=Math.min(access.sessions.get(t.ws.accessKey),a.sessions.get(t.ws.accountToken).expires);
    access.sessions.set(hash,expires);
    const account=a.issue({uid:t.ws.uid},hash);
    a.sessions.get(account).expires=expires;
    const flags='; Path=/; HttpOnly; SameSite=Lax; Secure';
    res.writeHead(303,{'Set-Cookie':['river_session='+gate+flags,'river_account='+account+flags],
      Location:'/#resume='+t.code});res.end();return true;
  }
  return {secret,upgrade,joined,send,update,http,page,current};
}
module.exports={network};
