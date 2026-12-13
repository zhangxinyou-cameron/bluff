/* Local display preferences. They never enter the room protocol. */
(function () {
  'use strict';
  const dialog=document.getElementById('looksDialog');
  if(!dialog)return;
  const {backs,felts,printBack}=window.RiverArt;
  const root=document.documentElement.style;
  const current={back:backs[0],felt:felts[0]};
  const prints=new Map();
  const hint=document.getElementById('looksHint'),savedHint=hint.textContent;
  let storageKey;

  // The default is already inline in the stylesheet. Encode other 2D prints
  // lazily, once per design, without transferring any images over the network.
  function image(back){
    if(!prints.has(back.id)){
      const card=document.createElement('canvas');
      card.width=144;card.height=210;
      printBack(card.getContext('2d'),back);
      prints.set(back.id,'url("'+card.toDataURL()+'")');
    }
    return prints.get(back.id);
  }
  function apply(back,felt){
    current.back=back;
    current.felt=felt;
    if(back===backs[0])root.removeProperty('--river-back');
    else root.setProperty('--river-back',image(back));
    root.setProperty('--cloth-light',felt.light);
    root.setProperty('--cloth-edge',felt.edge);
    root.setProperty('--rail',felt.rail);
    document.getElementById('looksPair').textContent=back.name+' · '+felt.name;
    for(const input of dialog.querySelectorAll('input')){
      input.checked=input.value===current[input.name].id;
    }
    window.RiverSalon?.redraw();
  }
  function choose(back,felt){
    apply(back,felt);
    try{
      localStorage.setItem(storageKey,JSON.stringify({back:back.id,felt:felt.id}));
      hint.textContent=savedHint;
    }catch{
      hint.textContent='浏览器无法保存偏好，当前页面仍可使用。';
    }
  }
  function useProfile(uid){
    const key='river.looks.v1.'+(uid||'guest');
    if(key===storageKey)return;
    storageKey=key;
    let saved;
    try{saved=JSON.parse(localStorage.getItem(key));}catch{}
    apply(backs.find(b=>b.id===saved?.back)||backs[0],felts.find(f=>f.id===saved?.felt)||felts[0]);
  }
  function choices(kind,items){
    const group=document.getElementById(kind+'Choices');
    for(const item of items){
      const label=document.createElement('label'),input=document.createElement('input');
      const sample=document.createElement('i'),caption=document.createElement('span');
      input.type='radio';input.name=kind;input.value=item.id;
      input.checked=item===current[kind];
      sample.setAttribute('aria-hidden','true');
      if(kind==='back')sample.style.backgroundImage=image(item);
      else{
        sample.style.setProperty('--cloth-edge',item.edge);
        sample.style.setProperty('--cloth-light',item.light);
      }
      caption.textContent=item.name;
      input.addEventListener('change',()=>{
        if(kind==='back')choose(item,current.felt);
        else choose(current.back,item);
      });
      label.append(input,sample,caption);
      group.append(label);
    }
  }
  for(const button of document.querySelectorAll('[data-looks]')){
    button.addEventListener('click',()=>{
      if(!dialog.querySelector('input')){
        choices('back',backs);
        choices('felt',felts);
      }
      dialog.showModal();
    });
  }
  document.getElementById('looksReset').addEventListener('click',()=>choose(backs[0],felts[0]));
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog)return;
    const box=dialog.getBoundingClientRect();
    if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)dialog.close();
  });
  window.RiverLooks={current,useProfile};
  useProfile(window.RiverBoot?.identity?.profile?.uid);
})();
