const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { crc32, inflate } = require('node:zlib');
const inflateAsync = require('node:util').promisify(inflate);
const { error } = require('./accounts');
const { coinRewardBB } = require('./league-coins');
const { readRecords, writeRecord } = require('./local-store');

const slots = ['back','felt','face','chip'];
const fields = {
  back: ['top','bottom','trim'], felt: ['edge','light','rail'],
  face: ['top','bottom','trim','black','red'],
  chip: ['red','blue','gold','black','green','spot','trim']
};
const defaults = { back:'spade', felt:'jade', face:'ivory', chip:'classic' };
const key = (kind,id) => kind+'/'+id;
const validId = id => typeof id==='string' && /^[a-z][a-z0-9-]{0,39}$/.test(id);
const color = value => typeof value==='string' && /^#[0-9a-f]{6}$/i.test(value);
const shape = d => typeof d==='string' && /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9., +\-]+$/.test(d);
const invalid = () => error(422,'皮肤包格式无效，请联系房主');
const empty = uid => ({uid,balance:0,rewards:{},owned:{},equipped:{}});

function fileInfo(file,max) {
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat)return;
  if(!stat.isFile()||stat.size>max||!stat.size)throw invalid();
  return stat;
}
function descriptor(root,kind,id) {
  if(!slots.includes(kind)||!validId(id)||id===defaults[kind])throw invalid();
  const dir=path.join(root,kind,id);
  for(const d of [path.dirname(dir),dir]){
    if(!fs.lstatSync(d,{throwIfNoEntry:false})?.isDirectory())throw invalid();
  }
  const file=path.join(dir,'skin.json');
  if(!fileInfo(file,4096))throw invalid();
  const raw=fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');
  const {name,price,colors,stamp=''}=JSON.parse(raw);
  if(typeof name!=='string'||!name.trim()||name.length>16||!Number.isSafeInteger(price)||(price!==0&&(price<2||price>999999))||
      !colors||!fields[kind].every(k=>color(colors[k]))||
      (stamp!==''&&(!shape(stamp)||stamp.length>320)))throw invalid();
  const item={id,kind,name:name.trim(),price,stamp};
  for(const k of fields[kind])item[k]=colors[k];
  if(kind==='back'&&color(colors.mid))item.mid=colors.mid;
  const vector=fileInfo(path.join(dir,'art.json'),65536);
  const image=fileInfo(path.join(dir,'art.png'),2097152);
  item.hasArt=!!(vector||image);
  const hash=createHash('sha256').update(raw);
  for(const f of [vector,image])hash.update(f?f.size+':'+f.mtimeMs:'-');
  item.version=hash.digest('hex').slice(0,20);
  return {item,dir,vector,image};
}

// Reject truncated or damaged optional images before an order is charged.
async function checkPng(png){
  if(png.length<33||png.readBigUInt64BE()!==0x89504e470d0a1a0an||png.toString('ascii',12,16)!=='IHDR'||
    !png.readUInt32BE(16)||!png.readUInt32BE(20)||png.readUInt32BE(16)>2048||png.readUInt32BE(20)>2048)throw invalid();
  const chunks=[];
  for(let pos=8;pos+12<=png.length;){
    const end=pos+8+png.readUInt32BE(pos);
    if(end+4>png.length||crc32(png.subarray(pos+4,end))!==png.readUInt32BE(end))throw invalid();
    const type=png.toString('ascii',pos+4,pos+8);
    if(type==='IDAT')chunks.push(png.subarray(pos+8,end));
    if(type==='acTL')throw invalid();
    if(type==='IEND'&&chunks.length){
      await inflateAsync(Buffer.concat(chunks),{maxOutputLength:34*1024*1024});
      return;
    }
    pos=end+4;
  }
  throw invalid();
}

// Decode only the selected design. No raw SVG, HTML, code or user-supplied URLs.
async function artwork({item,dir,vector,image}) {
  const result={...item};
  if(vector){
    const raw=await fs.promises.readFile(path.join(dir,'art.json'),'utf8');
    const layers=JSON.parse(raw.replace(/^\uFEFF/,''));
    if(!Array.isArray(layers)||layers.length>128)throw invalid();
    result.layers=layers.map(({d,fill,stroke,width=1})=>{
      if(!shape(d)||d.length>8192||!(fill||stroke)||(fill!==undefined&&!color(fill))||
        (stroke!==undefined&&!color(stroke))||!Number.isFinite(width)||width<0.1||width>50)throw invalid();
      return {d,fill,stroke,width};
    });
  }
  if(image){
    const png=await fs.promises.readFile(path.join(dir,'art.png'));
    await checkPng(png);
    result.png=png.toString('base64');
  }
  return result;
}

// Rasterise only validated paths. The client adds its own gradients, borders
// and ranks. Neither the original vector paths nor source PNG are published.
async function thumbnail(desc){
  const sharp=require('sharp');
  const {kind,layers,png}=await artwork(desc);
  const [width,height,view]=kind==='felt'?[512,244,'1024 488']:
    kind==='chip'?[96,96,'192 192']:[108,158,'144 210'];
  const base=png
    ?sharp(Buffer.from(png,'base64'),{limitInputPixels:2048*2048}).resize(width,height,{fit:'fill'})
    :sharp({create:{width,height,channels:4,background:'#00000000'}});
  if(layers?.length){
    const paths=layers.map(({d,fill,stroke,width})=>
      `<path d="${d}" fill="${fill||'none'}" stroke="${stroke||'none'}" stroke-width="${width}"/>`).join('');
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${view}" preserveAspectRatio="none">${paths}</svg>`;
    base.composite([{input:Buffer.from(svg)}]);
  }
  return base.webp({quality:88}).toBuffer();
}

class SkinShop {
  constructor(root,accounts,skinRoot=path.join(__dirname,'skins')){
    this.accounts=accounts;
    this.directory=path.join(root,'shop');
    this.skinRoot=skinRoot;
    this.previews=new Map();
    this.rendering=new Map();
    this.wallets=new Map(readRecords(this.directory).map(w=>[w.uid,w]));
  }
  get roots(){return Array.isArray(this.skinRoot)?this.skinRoot:[this.skinRoot];}
  wallet(uid){return this.wallets.get(uid)??empty(uid);}
  commit(w){
    if(!Number.isSafeInteger(w.balance))throw invalid();
    writeRecord(this.directory,w.uid,w);
    this.wallets.set(w.uid,w);
  }
  // A completed report is the durable receipt. Replay after a partial write
  // never pays a second time. Voids offset future earnings if already spent.
  reconcile(match){
    const rate=coinRewardBB(match.coinVersion);
    if(match.status!=='completed'||!match.leagueCode||rate===undefined)return;
    for(const row of match.players){
      if(!row.hands||!this.accounts.byUid.has(row.uid))continue;
      const w=this.wallet(row.uid);
      const coins=match.voidReason?0:Math.max(0,Math.floor(row.bb/rate));
      const previous=w.rewards[match.id]??0;
      if(previous===coins)continue;
      this.commit({...w,balance:w.balance+coins-previous,rewards:{...w.rewards,[match.id]:coins}});
    }
  }
  receipt(uid,id){
    const w=this.wallet(uid);
    return {earned:w.rewards[id]??0,balance:w.balance};
  }
  find(kind,id){
    for(const root of this.roots){
      try{return descriptor(root,kind,id);}catch{}
    }
    throw error(404,'皮肤已下架或格式有误，请刷新商店');
  }
  state(uid){
    const w=this.wallet(uid);
    return {balance:w.balance,owned:Object.keys(w.owned),equipped:{...defaults,...w.equipped}};
  }
  async scan(){
    const items=[];
    let skipped=0;
    const seen=new Set();
    for(const root of this.roots)for(const kind of slots){
      const folder=path.join(root,kind);
      if(!fs.lstatSync(folder,{throwIfNoEntry:false})?.isDirectory())continue;
      for(const dir of await fs.promises.readdir(folder,{withFileTypes:true})){
        if(!dir.isDirectory()||dir.name.startsWith('.'))continue;
        const id=key(kind,dir.name);
        if(seen.has(id))continue;
        try{items.push(descriptor(root,kind,dir.name).item);seen.add(id);}
        catch{skipped++;}
        if((items.length+skipped)%8===0)await new Promise(resolve=>setImmediate(resolve));
      }
    }
    return {items,skipped};
  }
  async catalog(uid,refresh=false){
    // Coalesce simultaneous opens. No art files are read during the scan.
    if(!this.scanning&&(refresh||!this.list||Date.now()>=this.nextScan)){
      this.scanning=this.scan().then(list=>{
        this.list=list;
        this.nextScan=Date.now()+3000;
      }).finally(()=>{this.scanning=null;});
    }
    await this.scanning;
    return {...this.state(uid),...this.list};
  }
  async preview(kind,id,version){
    const desc=this.find(kind,id);
    if(version!==desc.item.version)throw error(409,'皮肤已更新，请刷新商店');
    if(!desc.item.hasArt)throw error(404,'此款仅使用基础配色');
    const k=key(kind,id)+'/'+version;
    if(this.previews.has(k))return this.previews.get(k);
    if(this.rendering.has(k))return this.rendering.get(k);
    if(this.rendering.size>=8)throw error(503,'预览繁忙，请稍后再试');
    const job=thumbnail(desc).catch(()=>{throw invalid();}).then(image=>{
      if(this.find(kind,id).item.version!==version)throw error(409,'皮肤已更新，请刷新商店');
      if(this.previews.size>=24)this.previews.delete(this.previews.keys().next().value);
      this.previews.set(k,image);
      return image;
    }).finally(()=>this.rendering.delete(k));
    this.rendering.set(k,job);
    return job;
  }
  async asset(uid,kind,id,version){
    const desc=this.find(kind,id);
    if(desc.item.price!==0&&!Object.hasOwn(this.wallet(uid).owned,key(kind,id)))throw error(403,'请先购买皮肤');
    if(version!==desc.item.version)throw error(409,'皮肤已更新，请刷新商店');
    try{return await artwork(desc);}catch{throw invalid();}
  }
  async change(uid,{action,kind,id,version,price}){
    if(action==='reset'){
      this.commit({...this.wallet(uid),equipped:{}});
      return this.state(uid);
    }
    if(!slots.includes(kind)||!validId(id)||!['buy','equip'].includes(action))throw error(400,'请选择正确的商品和操作');
    const builtin=id===defaults[kind];
    const k=key(kind,id);
    const desc=builtin?null:this.find(kind,id);
    const free=builtin||desc.item.price===0;
    if(action==='buy'){
      if(free)throw error(409,'此款免费，可直接装备');
      if(Object.hasOwn(this.wallet(uid).owned,k))throw error(409,'已经拥有该皮肤');
      if(desc.item.version!==version||desc.item.price!==price)throw error(409,'商品有变化，请刷新后重新确认');
      if(this.wallet(uid).balance<price)throw error(409,'联赛币不足');
      try{await artwork(desc);}catch{throw invalid();}
      if(this.find(kind,id).item.version!==version)throw error(409,'商品已更新，请重新确认');
    }else if(!builtin){
      if(!free&&!Object.hasOwn(this.wallet(uid).owned,k))throw error(403,'请先购买皮肤');
      if(desc.item.version!==version)throw error(409,'皮肤已更新，请刷新商店');
    }
    // Re-read after all async validation. The check and durable write below
    // run in the same event-loop turn, also for concurrent tabs.
    const w=this.wallet(uid);
    let next={...w,equipped:{...w.equipped,[kind]:id}};
    if(action==='buy'){
      if(Object.hasOwn(w.owned,k)||w.balance<price)throw error(409,'余额或库存已变动，请刷新商店');
      next={...next,balance:w.balance-price,owned:{...w.owned,[k]:price}};
    }
    this.commit(next);
    return this.state(uid);
  }
  boot(uid){
    const {balance,equipped}=this.state(uid),selected=[];
    for(const kind of slots){
      const id=equipped[kind];
      if(id===defaults[kind])continue;
      try{const {version}=this.find(kind,id).item;selected.push({kind,id,version});}catch{}
    }
    return {balance,selected};
  }
}
module.exports={SkinShop,descriptor,artwork};
