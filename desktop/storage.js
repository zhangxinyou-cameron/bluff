const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {writeRecord}=require('../local-store');
const groups=['accounts','leagues','matches','shop','settings','team-flags','hand-collections'];
const mkdir=dir=>fs.mkdirSync(dir,{recursive:true,mode:0o700});
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const exists=fs.existsSync;
const day=()=>new Date().toLocaleDateString('sv-SE');

function copyTree(source,target,validate=false) {
  const hashes={};
  function walk(dir,rel=''){
    if(!fs.lstatSync(dir).isDirectory())throw Error('数据目录不允许使用链接');
    mkdir(path.join(target,rel));
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const name=entry.name;
      if(name.endsWith('.tmp'))continue;
      const key=rel?rel+'/'+name:name;
      const file=path.join(dir,name);
      if(entry.isDirectory()){walk(file,key);continue;}
      if(!entry.isFile())throw Error('不支持链接或特殊文件');
      const bytes=fs.readFileSync(file);
      if(validate&&name.endsWith('.json')&&!key.startsWith('custom-skins/')){
        try{
          const obj=JSON.parse(bytes);
          if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error();
          if(/^(data\/)?accounts\//.test(key)&&(!obj.uid||!obj.credentials?.hash||name!==obj.uid+'.json'))throw Error();
          if(/^(data\/)?leagues\//.test(key)&&(!obj.code||name!==obj.code+'.json'))throw Error();
        }catch{throw Error('无效数据文件 '+key);}
      }
      fs.writeFileSync(path.join(target,key),bytes,{mode:0o600,flag:'wx'});
      hashes[key]=createHash('sha256').update(bytes).digest('hex');
    }
  }
  walk(source);
  return hashes;
}

class Storage{
  constructor(home){
    this.home=home;
    this.library=path.join(home,'library');
    this.backups=path.join(home,'backups');
    this.previous=path.join(home,'previous');
    mkdir(this.backups);
    if(!exists(this.library)&&exists(this.previous))fs.renameSync(this.previous,this.library);
    for(const name of ['data','custom-skins'])mkdir(path.join(this.library,name));
  }
  list(){
    return fs.readdirSync(this.backups,{withFileTypes:true}).filter(d=>d.isDirectory()&&
      /^(daily|export|restore|update)-[\dT.Z-]+$/.test(d.name)&&exists(path.join(this.backups,d.name,'manifest.json')))
      .map(d=>d.name).sort((a,b)=>b.slice(b.indexOf('-')).localeCompare(a.slice(a.indexOf('-'))));
  }
  backup(kind='export'){
    const id=kind+'-'+(kind==='daily'?day():new Date().toISOString().replaceAll(':','-'));
    const dest=path.join(this.backups,id);
    if(kind==='daily'&&exists(dest))return id;
    const temp=fs.mkdtempSync(path.join(this.backups,'.pending-'));
    try{
      const hashes=copyTree(this.library,path.join(temp,'library'));
      writeRecord(temp,'manifest',{format:1,hashes});
      fs.renameSync(temp,dest);
    }finally{fs.rmSync(temp,{recursive:true,force:true});}
    if(kind==='daily')for(const old of this.list().filter(n=>n.startsWith('daily-')).slice(7)){
      fs.rmSync(path.join(this.backups,old),{recursive:true});
    }
    return id;
  }
  recover(source){
    if(!path.isAbsolute(source)||!fs.lstatSync(source).isDirectory())throw Error('请选择备份目录或旧版 data 的绝对路径');
    if(exists(this.previous))throw Error('请先核对 previous 中的上次恢复数据');
    const relative=path.relative(fs.realpathSync(source),fs.realpathSync(this.home));
    if(!relative||(!relative.startsWith('..')&&!path.isAbsolute(relative)))throw Error('请选择具体的备份或 data 文件夹');
    const temp=fs.mkdtempSync(path.join(this.home,'.import-'));
    try{
      if(exists(path.join(source,'manifest.json'))){
        const manifest=read(path.join(source,'manifest.json'));
        const hashes=copyTree(path.join(source,'library'),temp,true);
        if(manifest.format!==1||!require('node:util').isDeepStrictEqual(hashes,manifest.hashes)||
          !exists(path.join(temp,'data'))||!exists(path.join(temp,'custom-skins')))throw Error('备份内容不完整或校验失败');
      }else{
        if(!exists(path.join(source,'accounts')))throw Error('请选择包含 accounts 的旧版 data 文件夹');
        for(const group of groups){
          const dir=path.join(source,group);
          if(exists(dir))copyTree(dir,path.join(temp,'data',group),true);
        }
        copyTree(path.join(this.library,'custom-skins'),path.join(temp,'custom-skins'));
      }
      this.backup('restore');
      fs.renameSync(this.library,this.previous);
      try{fs.renameSync(temp,this.library);}
      catch(e){fs.renameSync(this.previous,this.library);throw e;}
      fs.rmSync(this.previous,{recursive:true});
    }finally{fs.rmSync(temp,{recursive:true,force:true});}
  }
}
module.exports={Storage,read,day};
