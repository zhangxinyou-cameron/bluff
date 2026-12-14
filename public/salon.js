/* The server still owns all game state. This module only consumes the visible
   view used for the accessible DOM. It never reads the unfiltered game. */
(function () {
  'use strict';
  if(typeof document==='undefined')return;
  const canvas=document.getElementById('salonCanvas');
  if(!canvas)return;
  const table=canvas.parentElement,button=document.getElementById('salonView');
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
  let mode='perspective';
  try{
    const saved=localStorage.getItem('river3d.camera');
    if(saved==='top'||saved==='flat')mode=saved;
  }catch{}
  let scene=null, unavailable=false, view=null, rows=null, layout=null;
  let frame=0, geometry='', stateKey='', deal=null;
  let flights=[], flips=new Map(), identities=new Map();
  const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
  const mix=(a,b,t)=>a+(b-a)*t;
  const smooth=t=>t*t*(3-2*t);
  const css=(el,name,value)=>el.style.setProperty('--'+name,Math.round(value*10)/10+'px');
  const visible=()=>view&&!document.hidden&&!canvas.hidden;
  const boards=()=>view.runoutBoards||[view.communityCards];
  const hasWings=()=>rows[0].length>=5||rows[0].length===3&&rows[1].length===1;
  function positionSeats(w,h) {
    const multi=boards().length>1;
    const wings=hasWings();
    const farCount=rows[0].length-(wings?2:0);
    const n=Math.max(farCount,rows[1].length);
    const small=w<540, tiny=h<355;
    const plaqueHeight=h<235?36:tiny?43:small?52:h<500?59:70;
    const gap=clamp(h*.016,4,13),mid=h*.493;
    const reserved=multi?2:1;
    const band=clamp(h*.052,15,30);
    const free=h-2*(plaqueHeight+gap+band+10);
    // On an eight-seat table the flanks share the same vertical strip
    // with both corner hands. Budget all three labels and pairs together.
    const flankLimit=wings&&farCount>1?(h-3*plaqueHeight-2*gap-24)/3.32:Infinity;
    const handH=Math.max(16,Math.min(84,w/(n*2.36),h*.144,free/(2+reserved*1.04),flankLimit));
    const wingH=Math.min(handH,w*.069/.722);
    const wingY=mid-(plaqueHeight+wingH+5)*.5;
    const handW=handH*.722;
    const boardH=Math.max(18,Math.min((free-handH*2)/reserved-3,h*(multi ? .125 : .176),
      w*(wings ? .127 : multi ? .172 : .183),107));
    const boardW=boardH*.734, pitch=boardW*1.105;
    const boardSpan=(boardH+4)*reserved-4;
    const potY=mid-boardSpan*.5-band*.57;
    const chipR=clamp(handW*.31,5,15);
    const seats=new Map();
    const positions=[[],[.5],[.273,.727],[.166,.5,.834],[.127,.376,.624,.873]];
    table.classList.toggle('salon-small',tiny||small&&n===4);
    table.classList.toggle('salon-short',h<235);
    table.classList.toggle('salon-tight',h<296);
    table.classList.toggle('salon-double',multi);
    table.classList.toggle('salon-mobile',small);
    table.classList.toggle('salon-full',n===4||wings);
    table.classList.toggle('salon-wings',wings);
    for(const [label,value] of Object.entries({
      'plate-h':plaqueHeight,'board-y':mid,'board-w':boardW,'board-h':boardH,
      'board-gap':pitch-boardW,'pot-y':potY,'news-y':mid+boardSpan*.5+band*.62,'band':band
    }))css(table,label,value);
    function place(p,x,y,width,cx,cy,height,dir,outer,wing=false){
      const node=table.querySelector('[data-seat="'+p.id+'"]');
      if(node) {
        css(node,'seat-x',x);css(node,'seat-y',y);css(node,'plate-w',width);
        css(node,'hand-y',cy-y);css(node,'inward',cx-x);
        css(node,'hand-h',height);css(node,'hand-w',height*.722);
        node.classList.toggle('salon-wing',wing);
      }
      seats.set(p.id,{p,x:cx,cy,dir,outer,width,wing,height});
    }
    rows.forEach((row,side)=>{
      const dir=side===0?1:-1;
      const count=side===0?farCount:row.length;
      const width=Math.min(w/count-(count>2?6:14),small?114:clamp(w*.182,119,166));
      row.forEach((p,index)=>{
        // Four seats form a diamond. Full tables use the same flanks
        // with three players across the far and near sides.
        const i=side===0&&wings?index-1:index;
        if(i<0||i>=count){
          const left=i<0;
          const plate=Math.min(width,w*.217);
          const edge=plate*.5+Math.max(3,w*.012);
          const inset=Math.max(w*.151,edge);
          place(p,left?edge:w-edge,wingY,plate,left?inset:w-inset,wingY+plaqueHeight+wingH*.55+4,wingH,dir,true,true);
          return;
        }
        const outer=count>=3&&(i===0||i===count-1);
        const x=w*positions[count][i];
        const bendRatio=wings ? (tiny?0:.024) : small ? .038 : .084;
        const bend=outer?clamp(mid-handH-plaqueHeight-gap-boardSpan*.5-9,0,h*bendRatio):0;
        const offset=gap+bend;
        const y=side===0?offset:h-offset-plaqueHeight;
        const arc=outer ? .196 : count===4 ? .411 : Math.min(x/w,1-x/w);
        const inset=Math.max(arc*w,Math.min(.16*w,.102*w+.8*handW)+handW*1.09);
        const cx=x===w/2?x:(x<w/2?inset:w-inset);
        const edge=Math.min(cx,w-cx)-handW*1.09;
        const depth=Math.max(offset+plaqueHeight,canvas.hidden?0:scene.margin(edge,side));
        const flankSpace=side===0?wingY:h-wingY-plaqueHeight-wingH*1.05-4;
        const limit=Math.min(mid-boardSpan*.5-handH*.56-(tiny?4:band*.85),
          wings&&outer?flankSpace-handH*.56-3:Infinity);
        const distance=Math.max(offset+plaqueHeight+handH*.56+2,Math.min(depth+handH*.59+(tiny?3:7),limit));
        const cy=side===0?distance:h-distance;
        place(p,x,y,width,cx,cy,handH,dir,outer);
      });
    });
    return {w,h,seats,handH,boardW,boardH,boardSpan,mid,pitch,potY,chipR,multi,band,wings};
  }
  function sync(force=false) {
    if(!view||document.hidden)return;
    try{
      const w=table.clientWidth,h=table.clientHeight;
      if(!w||!h)return;
      const wings=hasWings();
      const key=[w,h,mode,devicePixelRatio,wings].join('/');
      if(!canvas.hidden&&key!==geometry) {
        scene.resize(w,h,mode==='top',wings);
        geometry=key;force=true;
      }
      layout=positionSeats(w,h);
      if(force)request();
    }catch(error){if(canvas.hidden)throw error;fallback(error);}
  }
  function request(){
    if(!frame&&visible())frame=requestAnimationFrame(draw);
  }
  function track(now) {
    // Forget hidden faces immediately. Reconnects and duplicate paints never
    // replay an old deal or reveal a card ahead of the server's clock.
    const next=new Map();
    function visit(key,card){
      const id=card?card.rank+':'+card.suit:'back';
      if(id!==identities.get(key)){
        flips.delete(key);
        if(card&&identities.size&&!reduced.matches)flips.set(key,now);
      }
      next.set(key,id);
    }
    rows.flat().forEach(p=>{
      if(!p.isActive||p.folded&&!p.holeCards?.length)return;
      for(let i=0;i<2;i++)visit('p'+p.id+'-'+i,view.dealing?null:p.holeCards?.[i]);
    });
    boards().forEach((row,j)=>row.forEach((card,i)=>visit('b'+j+'-'+i,card)));
    identities=next;
  }
  function update(g,seatRows,presentation){
    const time=performance.now();
    if(view?.handNumber!==g.handNumber)clearMotion();
    view=g;rows=seatRows;
    table.classList.add('salon-table');
    if((!scene||canvas.hidden)&&!enable()){sync();return;}
    if(view.dealing&&presentation?.kind==='hole'&&deal?.id!==presentation.id) {
      const elapsed=window.RiverSession.getDiagnostics().serverNow-presentation.startedAt;
      const order=view.players.filter(p=>p.isActive).map(p=>p.id);
      const start=order.indexOf(view.players[view.dealerIndex]?.id)+1;
      deal={id:presentation.id,start:time-elapsed,duration:presentation.duration,
        ids:order.slice(start).concat(order.slice(0,start))};
    }else if(!view.dealing)deal=null;
    track(time);
    const next=JSON.stringify([g.handNumber,g.dealing,g.pot,g.dealerIndex,boards(),
      rows.flat().map(p=>[p.id,p.isActive,p.folded,p.currentBet,p.holeCards])]);
    sync(next!==stateKey);
    stateKey=next;
  }
  function draw(time){
    frame=0;
    if(!visible()||!layout)return;
    try{paint(time);}catch(error){fallback(error);}
  }
  function paint(time){
    const {w,h,seats,handH,boardW,boardH,boardSpan,mid,pitch,potY,chipR,multi,band,wings}=layout;
    scene.begin(window.RiverLooks.current);
    let moving=false;
    function roll(id){
      const t=flips.get(id);
      if(t===undefined)return 0;
      const phase=clamp((time-t)/320,0,1);
      if(phase===1||reduced.matches){flips.delete(id);return 0;}
      moving=true;
      return (1-smooth(phase))*Math.PI;
    }
    const deckX=w*.19,deckY=mid;
    const shoe=!wings&&!multi&&w>620&&h>390&&(w>h*1.52||w>940);
    if(shoe) {
      const cw=Math.min(handH*.657,w*.059);
      for(let i=0;i<4;i++)scene.card(deckX+i*.32,deckY,cw,cw*1.37,null,-.17+i*.022,1+i*cw*.075,0,cw*.073);
    }
    // A rack opposite the deck, only when the entire group clears the board.
    if(shoe){
      const x=w*.808,r=Math.min(w*.019,h*.033,(x-w*.5-2.5*pitch-10)/2.1);
      if(r>=8){
        scene.stack(x-r*.99,mid-r*.08,r,5,3);
        scene.stack(x+r*.98,mid+r*.1,r,3,4);
        scene.stack(x-r*.14,mid+r*1.37,r,2,2);
      }
    }
    const groups=boards();
    if(!multi&&!groups[0].length){
      scene.stamp(w*.5,mid,Math.min(w*.435,boardH*4.15));
    }else{
      groups.forEach((row,j)=>{
        const y=mid-boardSpan/2+boardH/2+j*(boardH+4);
        for(let i=0;i<5;i++){
          const x=w*.5+(i-2)*pitch;
          if(row[i])scene.card(x,y,boardW,boardH,row[i],0,1,roll('b'+j+'-'+i));
          else scene.slot(x,y,boardW,boardH);
        }
      });
    }
    const radius=Math.min(chipR,band*.41);
    const potX=w*.5-Math.min(59,w*.14)-radius*1.7;
    if(view.pot>0&&h>270){
      const count=clamp(Math.round(Math.log2(1+view.pot/Math.max(1,view.bigBlind||20))),1,7);
      if(w>480)scene.stack(potX-radius*1.75,potY+radius*.15,radius,Math.max(1,count-2),1);
      scene.stack(potX,potY+radius*.1,radius,count,0);
      scene.stack(potX-radius*.83,potY+radius*.55,radius*.93,2,2);
    }
    for(const {p,x,cy,dir,width,outer,wing,height} of seats.values()) {
      if(!p.isActive)continue;
      const handW=height*.722;
      const sign=x>w*.5?-1:1;
      const space=width/2-handW;
      let radius=Math.min(chipR,Math.max(4,space*.78));
      for(const neighbor of seats.values()){
        if(neighbor.p.id!==p.id&&Math.abs(cy-neighbor.cy)<height*.85){
          radius=Math.min(radius,(Math.abs(x-neighbor.x)-handW*2.12)/2.5);
        }
      }
      const sideX=handW*1.09+radius*1.2;
      const fromCenter=Math.abs(x-w*.5);
      const clearOfNeighbor=(fromCenter<1||fromCenter>sideX+radius*1.3)&&
        (!outer||w>handW*18);
      if(!wing&&radius>=4&&space>5&&(!p.folded||p.holeCards?.length)&&(!outer||w>660)&&clearOfNeighbor) {
        if(!outer&&p.id===view.players[view.dealerIndex]?.id)scene.stack(x-sideX*sign,cy,radius*1.08,1,-1);
        if(p.currentBet>0)scene.stack(x+sideX*sign,cy+radius*.37,radius,clamp(Math.ceil(p.currentBet/(view.bigBlind||20)),1,5),p.id%5);
      }
      if(p.folded&&!p.holeCards?.length)continue;
      for(let i=0;i<2;i++){
        const s=i*2-1,tx=x+s*handW*.459,ty=cy+dir*(i-.5)*1.4;
        let progress=1;
        if(deal&&!reduced.matches){
          const n=deal.ids.length;
          const idx=deal.ids.indexOf(p.id)+i*n;
          const phase=(time-deal.start)/Math.max(1,deal.duration);
          progress=clamp((phase-.74*idx/Math.max(1,n*2-1))/.25,0,1);
          if(progress<1)moving=true;
          if(progress<=0)continue;
        }
        const t=1-(1-progress)**3;
        const z=1+i*1.26+Math.sin(progress*Math.PI)*handH*.57;
        const card=view.dealing?null:p.holeCards?.[i];
        scene.card(mix(shoe?deckX:w*.5,tx,t),mix(deckY,ty,t)-Math.sin(t*Math.PI)*handH*.38,handW,height,card,
          s*.095+(1-t)*1.85,z,roll('p'+p.id+'-'+i),.76,p.folded);
      }
    }
    flights=flights.filter(flight=>{
      const origin=seats.get(flight.seatId);
      const t=clamp((time-flight.time)/flight.duration,0,1);
      if(!origin||t>=1||reduced.matches)return false;
      const stacks=flight.shoved?4:1;
      const r=chipR*.94;
      for(let i=0;i<stacks;i++){
        const a=smooth(clamp(t*1.25-i*.065,0,1));
        const x=mix(origin.x,potX,a)+(i-(stacks-1)*.5)*r*1.7;
        const y=mix(origin.cy,potY,a);
        scene.stack(x,y,r,flight.shoved?5:2,i,3+Math.sin(a*Math.PI)*r*2,1-smooth(clamp((t-.73)/.27,0,1)));
      }
      return true;
    });
    scene.finish();
    if(moving||flights.length)request();
  }

  function clearMotion(){
    cancelAnimationFrame(frame);frame=0;
    flights=[];flips.clear();identities.clear();deal=null;stateKey='';
  }
  function hide(){
    clearMotion();view=null;rows=null;layout=null;
    canvas.hidden=true;table.classList.remove('is-3d','salon-table');
  }
  function switchUI(on) {
    button.hidden=false;
    button.textContent=on?(mode==='top'?'俯视':'3D'):'2D';
    button.title=unavailable?'当前使用兼容模式，点击重试 3D':
      '切换至'+({perspective:'俯视',top:'2D',flat:'3D'})[mode]+'牌桌';
    button.setAttribute('aria-label','当前视角 '+button.textContent+'，'+button.title);
    table.classList.toggle('is-3d',on);
    canvas.hidden=!on;
  }
  function fallback(err) {
    if(err)console.warn('3D 牌桌不可用，已切换到 2D。',err);
    clearMotion();scene=null;geometry='';unavailable=true;
    switchUI(false);
    sync();
  }
  function enable(){
    if(mode==='flat'||unavailable){switchUI(false);return false;}
    try{
      if(!scene)scene=window.RiverScene(canvas);
      if(!scene){fallback();return false;}
      switchUI(true);
      return true;
    }catch(error){fallback(error);return false;}
  }
  button.addEventListener('click',()=>{
    mode=unavailable?'perspective':({perspective:'top',top:'flat',flat:'perspective'})[mode];
    unavailable=false;
    try{localStorage.setItem('river3d.camera',mode);}catch{}
    if(mode==='flat'){clearMotion();switchUI(false);sync();}
    else if(enable())sync(true);
  });
  canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();fallback();});
  canvas.addEventListener('webglcontextrestored',()=>{
    unavailable=false;
    if(view&&enable())sync(true);
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){cancelAnimationFrame(frame);frame=0;flights=[];flips.clear();}
    else sync(true);
  });
  if(window.ResizeObserver)new ResizeObserver(()=>sync()).observe(table);
  else window.addEventListener('resize',()=>sync(true));
  window.RiverSalon={
    update,hide,redraw:request,
    bet(event){
      if(visible()&&!reduced.matches) {
        flights.push({time:performance.now(),duration:event.shoved?830:510,seatId:event.seatId,shoved:event.shoved});
        request();
      }
    }
  };
})();
