const path=require('node:path');
const {once}=require('node:events');
const {server,wss,rooms,access,configureIdentity,getLocalIPs,routes}=require('../server');
const {Storage}=require('./storage');
const {writeRecord}=require('../local-store');
process.on('disconnect',()=>process.exit());
process.once('message',async ({home,record,port,leagues,local})=>{
  try{
    require('sharp');
    const store=new Storage(home);
    const data=path.join(store.library,'data');
    configureIdentity(data,leagues,[path.resolve(__dirname,'../skins'),path.join(store.library,'custom-skins')]);
    writeRecord(path.join(data,'settings'),'server',{leagues});
    access.configure(record);
    for(;;){
      try{
        const ready=once(server,'listening');
        server.listen(port,local?'127.0.0.1':'0.0.0.0');
        await ready;
        break;
      }catch(err){
        if(!port||!['EADDRINUSE','EACCES'].includes(err.code))throw err;
        port=0;
      }
    }
    process.send({secret:routes.secret,port:server.address().port,ips:local?[]:getLocalIPs().map(item=>item.ip)});
    setInterval(()=>process.send({players:wss.clients.size,rooms:rooms.size}),1500);
    process.on('message',msg=>{
      if(msg?.routes){routes.update(msg.routes);return;}
      if(msg==='stop'){
        for(const ws of wss.clients)ws.terminate();
        server.close(()=>process.exit());
        server.closeAllConnections();
        setTimeout(()=>process.exit(),3000).unref();
      }
      if(msg==='daily' || msg==='export'){
        // Take a consistent snapshot between turns, never interleave account writes.
        try{process.send({backup:store.backup(msg)});}
        catch(e){process.send({backupError:e.message});}
      }
    });
  }catch(err){
    process.send({error:'开服失败，请检查数据和运行组件。'+(err instanceof SyntaxError?'数据格式异常，请从备份恢复':err.message)},()=>process.exit(1));
  }
});
