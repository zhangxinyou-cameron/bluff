/* The server owns inventory and selections. Only equipped art is fetched.
   Thumbnails are lightweight palette samples from the shop manifest. */
(function(){
  'use strict';
  const el=id=>document.getElementById(id);
  const dialog=el('looksDialog');
  if(!dialog)return;
  const {base,surface}=window.RiverArt, current={...base};
  const request=(url,data)=>window.RiverAccount.request(url,data);
  const root=document.documentElement.style;
  const action=el('shopAction'),reset=el('looksReset'),status=el('shopStatus');
  const count=6,slots=Object.keys(base),pending=new Map();
  let uid,revision=0,session=0,kind='back',page=0,items=[],focus,confirming=false,busy=false;
  let state={balance:0,owned:[],equipped:{}};
  const owned=item=>!item.price||state.owned.includes(item.kind+'/'+item.id);
  const active=item=>item.id===current[item.kind].id;
  const all=()=>[base[kind],...items.filter(item=>item.kind===kind)];
  const style=(node,key,value)=>node.style.setProperty('--'+key,value);

  function balance(amount){
    state.balance=amount;
    for(const node of document.querySelectorAll('[data-coins]'))node.textContent=amount;
  }
  function paint(){
    const {back,felt,face}=current;
    if(back===base.back)root.removeProperty('--river-back');
    else root.setProperty('--river-back',back.url);
    root.setProperty('--cloth-light',felt.light);
    root.setProperty('--cloth-edge',felt.edge);
    root.setProperty('--rail',felt.rail);
    root.setProperty('--felt-art',felt.url||'none');
    root.setProperty('--paper',face.url||'linear-gradient(#fffefa,#f3efe4)');
    root.setProperty('--suit-black',face.black);
    root.setProperty('--suit-red',face.red);
    window.RiverSalon?.redraw();
  }
  async function load(ref){
    if(!ref||ref.id===base[ref.kind].id)return base[ref.kind];
    const {kind,id,version}=ref,old=current[kind];
    if(old.id===id&&old.version===version)return old;
    const url='/api/skin?'+new URLSearchParams({uid,kind,id,version});
    if(pending.has(url))return pending.get(url);
    const job=(async()=>{
      const item=await request(url);
      if(item.png){
        const image=new Image();
        image.src='data:image/png;base64,'+item.png;
        await image.decode();
        item.image=image;
      }
      if(kind!=='felt'||item.layers?.length||item.image){
        item.canvas=surface(item);
        item.url='url("'+item.canvas.toDataURL()+'")';
      }
      delete item.image;delete item.png;delete item.layers;
      return item;
    })().finally(()=>pending.delete(url));
    pending.set(url,job);
    return job;
  }
  async function equip(refs){
    const ticket=++revision;
    const result=await Promise.allSettled(slots.map(k=>load(refs.find(r=>r.kind===k)||base[k])));
    if(ticket!==revision)return;
    let changed=false;
    slots.forEach((k,i)=>{
      const skin=result[i].value||base[k];
      if(current[k]!==skin){changed=true;current[k]=skin;}
    });
    if(changed)paint();
    if(result.some(r=>r.status==='rejected'))throw Error('皮肤暂时无法加载，已使用基础款，请刷新商店重试');
  }
  function useProfile(next){
    if(uid===next)return;
    uid=next;session++;revision++;items=[];focus=null;
    Object.assign(current,base);paint();
    const boot=window.RiverBoot;
    if(next&&boot?.identity?.profile?.uid===next&&boot.shop){
      balance(boot.shop.balance);
      if(boot.shop.selected.length)equip(boot.shop.selected).catch(err=>console.warn(err.message));
    }else balance(0);
  }

  function sample(item,suit){
    const node=document.createElement('i');
    node.className='skin-sample '+item.kind;
    node.setAttribute('aria-hidden','true');
    if(item.kind==='felt'){
      style(node,'edge',item.edge);style(node,'lit',item.light);style(node,'band',item.rail);
    }else{
      node.style.borderColor=item.trim;
      node.style.background=item.url?item.url+' center / 100% 100%':'linear-gradient('+item.top+','+item.bottom+')';
      if(item.kind==='face'){
        node.textContent=suit==='red'?'A♥':'K♠';
        node.style.color=suit==='red'?item.red:item.black;
      }else if(!item.url){
        const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
        svg.setAttribute('viewBox','0 0 144 210');
        p.setAttribute('fill',item.trim);p.setAttribute('d',item.stamp||'M72 57L106 105L72 153L38 105Z');
        svg.append(p);node.append(svg);
      }
    }
    return node;
  }
  function preview(){
    const set={...current,[kind]:active(focus)?current[kind]:focus};
    const stage=el('shopStage');
    style(stage,'edge',set.felt.edge);style(stage,'lit',set.felt.light);style(stage,'band',set.felt.rail);
    style(stage,'art',set.felt.url||'none');
    el('shopFan').replaceChildren(sample(set.face,'black'),sample(set.back),kind==='back'?sample(set.back):sample(set.face,'red'));
    el('shopTitle').textContent=focus.name;
    el('shopSubtitle').textContent=active(focus)?'当前装备':owned(focus)?'已拥有 · 可装备':focus.price+' 枚联赛币';
  }
  function render(message=''){
    const list=all();
    page=Math.min(page,Math.floor((list.length-1)/count));
    const visible=list.slice(page*count,page*count+count);
    if(!visible.includes(focus))focus=visible.find(active)||visible[0];
    for(const tab of dialog.querySelectorAll('[data-category]'))tab.setAttribute('aria-pressed',tab.dataset.category===kind);
    el('shopGrid').replaceChildren(...visible.map(item=>{
      const b=document.createElement('button'),name=document.createElement('span'),note=document.createElement('small');
      b.dataset.skin=item.id;
      b.setAttribute('aria-pressed',item===focus);
      name.textContent=item.name;
      note.textContent=active(item)?'✓ 已装备':owned(item)?'已拥有':'♠ '+item.price+' 币';
      if(owned(item))note.className='owned';
      b.append(sample(active(item)?current[kind]:item,'red'),name,note);
      b.onclick=()=>{if(!busy){focus=item;confirming=false;render();el('shopGrid').querySelector('[aria-pressed=true]').focus({preventScroll:true});}};
      return b;
    }));
    el('shopPages').hidden=list.length<=count;
    el('shopPage').textContent=(page+1)+' / '+Math.ceil(list.length/count);
    el('shopPrev').disabled=!page;el('shopNext').disabled=(page+1)*count>=list.length;
    preview();
    const missing=!owned(focus)&&state.balance<focus.price;
    action.disabled=busy||active(focus)||missing||!uid;
    reset.disabled=busy||!uid;
    reset.textContent=confirming?'取消':'恢复默认';
    action.textContent=busy?'处理中…':active(focus)?'已装备':owned(focus)?'立即装备':missing?'联赛币不足':
      confirming?'确认花费 '+focus.price+' 枚':'购买并装备';
    status.textContent=message||(confirming?'购买「'+focus.name+'」后剩余 '+(state.balance-focus.price)+' 枚联赛币':
      missing?'还差 '+(focus.price-state.balance)+' 枚联赛币':'仅自己可见 · 按账号保存');
  }
  function switchTo(category){
    if(busy)return;
    confirming=false;kind=category;focus=all().find(active)||base[kind];
    page=Math.floor(all().indexOf(focus)/count);render();
  }
  function selected(){
    return slots.map(k=>items.find(i=>i.kind===k&&i.id===state.equipped[k])||base[k]);
  }
  async function refresh(force=false){
    if(busy)return;
    confirming=false;
    if(!uid){render('请先登录个人账号');return;}
    const ticket=session;
    busy=true;render('正在更新商品…');
    let message='';
    try{
      const data=await request(force?'/api/shop?refresh=1':'/api/shop');
      if(session!==ticket)return;
      state=data;items=data.items;balance(state.balance);
      await equip(selected());
      if(data.skipped)message='有 '+data.skipped+' 个皮肤包格式有误，已跳过';
      else if(selected().some(i=>i.id!==state.equipped[i.kind]))message='部分皮肤已下架，暂用基础款';
    }catch(err){message=err.message;}
    finally{
      busy=false;
      if(session===ticket){switchTo(kind);render(message);}
    }
  }
  async function change(type){
    if(busy||!uid)return;
    const ticket=session;
    busy=true;confirming=false;render();
    let message='';
    try{
      const {id,version,price}=focus;
      const data=await request('/api/shop',{action:type,kind,id,version,price});
      if(ticket!==session)return;
      state=data;balance(state.balance);
      await equip(selected());
      message=type==='buy'?'购买成功，已装备「'+focus.name+'」':type==='reset'?'已恢复默认外观':'已装备「'+focus.name+'」';
    }catch(err){message=err.message;}
    finally{busy=false;if(ticket===session){switchTo(kind);render(message);}}
  }
  action.onclick=()=>{
    if(owned(focus))change('equip');
    else if(confirming)change('buy');
    else{confirming=true;render();}
  };
  reset.onclick=()=>{if(confirming){confirming=false;render();}else change('reset');};
  el('shopRefresh').onclick=()=>refresh(true);
  for(const tab of dialog.querySelectorAll('[data-category]'))tab.onclick=()=>switchTo(tab.dataset.category);
  for(const [key,step] of [['shopPrev',-1],['shopNext',1]])el(key).onclick=()=>{
    if(!busy){page+=step;confirming=false;render();}
  };
  for(const b of document.querySelectorAll('[data-looks]'))b.onclick=()=>{
    dialog.showModal();dialog.scrollTop=0;
    refresh();
  };
  dialog.addEventListener('close',()=>{confirming=false;});
  window.RiverLooks={current,useProfile,balance};
  useProfile(window.RiverBoot?.identity?.profile?.uid||null);
})();
