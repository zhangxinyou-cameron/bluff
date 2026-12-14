/* The list uses manifest samples, trials request downscaled overlays,
   and only equipped items fetch full art. The server owns inventory. */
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
  const all=()=>[base[kind],...items.filter(item=>item.kind===kind)
    .sort((a,b)=>Number(a.price!==0)-Number(b.price!==0))];
  const style=(node,key,value)=>node.style.setProperty('--'+key,value);

  function balance(amount){
    state.balance=amount;
    for(const node of document.querySelectorAll('[data-coins]'))node.textContent=amount;
  }
  let paintedChip;
  function paint(){
    const {back,felt,face,chip}=current;
    if(chip!==paintedChip){
      const set=window.RiverArt.chipSet(chip);
      const icon=document.createElement('canvas');
      icon.width=icon.height=48;
      const ctx=icon.getContext('2d');
      for(const [i,name] of [[0,'chip-disc'],[2,'chip-marker']]){
        ctx.drawImage(set.faces[i],0,0,48,48);
        root.setProperty('--'+name,'url("'+icon.toDataURL()+'")');
      }
      root.setProperty('--chip-edge',chip.red);
      root.setProperty('--chip-spot',chip.spot);
      paintedChip=chip;
    }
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
      if(kind==='face'||kind==='back'||item.layers?.length||item.image){
        item.canvas=surface(item);
        if(kind!=='chip')item.url='url("'+item.canvas.toDataURL()+'")';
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
    if(dialog.open)dialog.close();
    clearTrial();
    uid=next;session++;revision++;items=[];focus=null;
    state={balance:0,owned:[],equipped:{}};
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
    if(item.kind==='chip'){
      // Only the manifest stamp is needed on the shelf.
      style(node,'disc',item[suit||'red']);style(node,'spot',item.spot);style(node,'trim',item.trim);
      if(active(item)||item===base.chip){
        const disc=document.createElement('canvas');
        disc.width=disc.height=96;
        const index={red:0,blue:1,gold:2}[suit||'red'];
        disc.getContext('2d').drawImage(window.RiverArt.chipSet(item).faces[index],0,0,96,96);
        node.append(disc);
      }else{
        const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
        svg.setAttribute('viewBox','0 0 192 192');
        p.setAttribute('fill',item.spot);p.setAttribute('d',item.stamp||'M96 50L109 83L142 96L109 109L96 142L83 109L50 96L83 83Z');
        svg.append(p);node.append(svg);
      }
    }else if(item.kind==='felt'){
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
    const fan=el('shopFan');
    if(kind==='chip')fan.replaceChildren(...['blue','gold','red'].map(tone=>sample(set.chip,tone)));
    else fan.replaceChildren(sample(set.face,'black'),sample(set.back),kind==='back'?sample(set.back):sample(set.face,'red'));
    el('shopTitle').textContent=focus.name;
    el('shopSubtitle').textContent=active(focus)?'当前装备':focus.price===0?'免费 · 可装备':owned(focus)?'已拥有 · 可装备':focus.price+' 枚联赛币';
  }
  const panel=el('tryOn'),canvas=el('tryTable'),notice=el('tryMessage');
  const trigger=el('shopPreview'),original=el('tryOriginal'),sampleButton=el('trySample');
  const categories={back:'牌背',felt:'牌桌',face:'牌面',chip:'筹码'};
  let trial=null;
  function clearTrial(){
    if(!trial)return;
    clearTimeout(trial.timer);
    trial.image?.removeAttribute('src');
    trial=null;
    panel.hidden=true;
    dialog.classList.remove('trying');
    el('looksTitle').textContent='外观商店';
    canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
  }
  function presentTrial(){
    const {item,compare,message}=trial;
    const shown=compare?current[kind]:item;
    el('tryName').textContent=compare?current[kind].name:focus.name;
    el('tryPrice').textContent=compare?'当前装备':el('shopSubtitle').textContent;
    original.disabled=active(focus)||busy;
    sampleButton.disabled=busy;
    sampleButton.setAttribute('aria-pressed',!compare);
    original.setAttribute('aria-pressed',compare);
    el('tryPrev').disabled=el('tryNext').disabled=busy||all().length<2;
    canvas.hidden=!shown;
    notice.hidden=!!shown;
    notice.textContent=message;
    if(shown&&trial.drawn!==shown){
      window.RiverArt.drawPreview(canvas,{...current,[kind]:shown},kind);
      canvas.setAttribute('aria-label',shown.name+' · '+categories[kind]+'与其他已装备外观的搭配示例');
      trial.drawn=shown;
    }
    if(!shown||compare||busy)action.disabled=true;
    if(!confirming&&!busy){
      if(compare)action.textContent='正在对比';
      if(!shown)action.textContent=trial.image?'等待预览':'预览不可用';
      if(!shown||compare||owned(focus)||state.balance>=focus.price){
        status.textContent=compare?'当前使用的'+categories[kind]+' · '+current[kind].name:'示例牌局 · 试装不扣币，不改变装备';
      }
    }
  }
  function tryOn(item){
    clearTrial();
    confirming=false;
    focus=item;page=Math.floor(all().indexOf(item)/count);
    const show=trial={message:'正在加载预览…',compare:false};
    panel.hidden=false;dialog.classList.add('trying');
    el('looksTitle').textContent=categories[kind]+'预览';
    if(active(item))show.item=current[kind];
    else if(!item.hasArt)show.item=item;
    else{
      const img=show.image=new Image();
      const failed=()=>{
        if(show!==trial||!show.image)return;
        clearTimeout(show.timer);
        show.image=null;
        img.removeAttribute('src');
        show.message='预览加载失败，请返回商店刷新后重试';
        render();
      };
      img.onerror=failed;
      img.onload=()=>{
        if(show!==trial||!show.image)return;
        clearTimeout(show.timer);
        show.item={...item,canvas:surface({...item,image:img})};
        show.image=null;
        render();
      };
      show.timer=setTimeout(failed,10000);
      img.src='/api/skin-preview?'+new URLSearchParams({kind,id:item.id,version:item.version});
    }
    render();dialog.scrollTop=0;
  }
  function leaveTrial(){
    clearTrial();confirming=false;render();
    trigger.focus({preventScroll:true});
  }
  trigger.onclick=()=>{tryOn(focus);sampleButton.focus({preventScroll:true});};
  for(const [button,compare] of [[sampleButton,false],[original,true]])button.onclick=()=>{
    if(!trial||busy)return;
    confirming=false;trial.compare=compare;render();
  };
  for(const [id,step] of [['tryPrev',-1],['tryNext',1]])el(id).onclick=()=>{
    if(!trial||busy)return;
    const list=all();
    tryOn(list[(list.indexOf(focus)+step+list.length)%list.length]);
  };
  dialog.addEventListener('cancel',event=>{
    if(trial&&!busy){event.preventDefault();leaveTrial();}
  });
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
      note.textContent=active(item)?'✓ 已装备':item.price===0?'免费':owned(item)?'已拥有':'♠ '+item.price+' 币';
      if(owned(item))note.className='owned';
      b.append(sample(active(item)?current[kind]:item,kind==='face'?'red':null),name,note);
      b.onclick=()=>{if(!busy){focus=item;confirming=false;render();el('shopGrid').querySelector('[aria-pressed=true]').focus({preventScroll:true});}};
      return b;
    }));
    el('shopPages').hidden=list.length<=count;
    el('shopPage').textContent=(page+1)+' / '+Math.ceil(list.length/count);
    el('shopPrev').disabled=!page;el('shopNext').disabled=(page+1)*count>=list.length;
    preview();
    const missing=!owned(focus)&&state.balance<focus.price;
    action.disabled=busy||active(focus)||missing||!uid;
    trigger.disabled=busy||!uid;
    reset.disabled=busy||!uid;
    reset.textContent=confirming?'取消':trial?'返回商店':'恢复默认';
    action.textContent=busy?'处理中…':active(focus)?'已装备':owned(focus)?'立即装备':missing?'联赛币不足':
      confirming?'确认花费 '+focus.price+' 枚':'购买并装备';
    status.textContent=message||(confirming?'购买「'+focus.name+'」后剩余 '+(state.balance-focus.price)+' 枚联赛币':
      missing?'还差 '+(focus.price-state.balance)+' 枚联赛币':'仅自己可见 · 按账号保存');
    if(trial){presentTrial();if(message)status.textContent=message;}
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
      clearTrial();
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
  reset.onclick=()=>{
    if(confirming){confirming=false;render();}
    else if(trial)leaveTrial();
    else change('reset');
  };
  el('shopRefresh').onclick=()=>refresh(true);
  for(const tab of dialog.querySelectorAll('[data-category]'))tab.onclick=()=>switchTo(tab.dataset.category);
  for(const [key,step] of [['shopPrev',-1],['shopNext',1]])el(key).onclick=()=>{
    if(!busy){page+=step;confirming=false;render();}
  };
  for(const b of document.querySelectorAll('[data-looks]'))b.onclick=()=>{
    dialog.showModal();dialog.scrollTop=0;
    refresh();
  };
  dialog.addEventListener('close',()=>{confirming=false;clearTrial();});
  window.RiverLooks={current,useProfile,balance};
  useProfile(window.RiverBoot?.identity?.profile?.uid||null);
})();
