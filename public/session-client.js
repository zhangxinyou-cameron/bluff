/* Transport, recovery and presentation; the Node server owns all game mutations. */
(() => {
  'use strict';
  const node=id=>document.getElementById(id);
  const leagueMatchId=new URLSearchParams(location.search).get('leagueMatch');
  let leagueEntryPending=leagueMatchId!==null,leagueEntrySlowTimer=null;
  let identity=null;
  let entry=null,lastSnapshot=null,lastVersion=-1,clockOffset=0,lastReceived=0,lastPing=0,retry=0,reconnectTimer=null,watchdog=null,renderTimer=null;
  const PING_INTERVAL=3000, SYNC_TIMEOUT=3500, RESUME_TIMEOUT=1200, LIVENESS_TIMEOUT=10000;
  let connectionProbe=null,replacement=null,expectedVersion=-1,lastDeadlineProbe=0;
  let intentional=false,stopped=false,sequence=0,eventId=0,paintKey='',animationKey='',pending=null;
  const storageKey='river_room_resume_v2';
  const newHistory=()=>Object.fromEntries(['all','game','chat'].map(key=>[key,{items:[],limit:100,loading:false}]));
  let historyViews=newHistory();
  const registryKey='river_saved_seats_v3';
  const readRegistry=()=>{try{return JSON.parse(localStorage.getItem(registryKey)||'{}');}catch(_){return{};}};
  const clientId=(()=>{try{let id=localStorage.getItem('river_client_id');if(!id){id=typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2);localStorage.setItem('river_client_id',id);}return id;}catch(_){return '';}})();
  let rendering=false,renderErrors=0,betNoticeTimer=null,renderVersion=0;
  let lastBankPrompt=null,autoBankHand=null,decisionTarget=null;
  const decisionDialogs={fold:'foldDialog',allin:'allinDialog'};
  let warningUntil=0,historyPaintKey='',historyContext='';
  const eventClock=new Intl.DateTimeFormat('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
  let favorites=null;
  const now=()=>lastSnapshot?.networkHold?.at??(Date.now()+clockOffset);
  // Keep the result screen locked until a server snapshot carries the settled runout.
  const presentationRemaining=data=>Math.max(data.presentation?.timeline?1:0,(data.interactiveAt||0)-now());
  const safeRead=()=>{try{return JSON.parse(sessionStorage.getItem(storageKey)||'null');}catch(_){return null;}};
  function save(){try{if(entry){const saved={...entry,commandSeq:sequence};sessionStorage.setItem(storageKey,JSON.stringify(saved));if(entry.resumeToken){const registry=readRegistry();registry[entry.roomCode]={...saved,updatedAt:Date.now()};for(const [code,value]of Object.entries(registry))if(Date.now()-value.updatedAt>86400000)delete registry[code];localStorage.setItem(registryKey,JSON.stringify(registry));}}else sessionStorage.removeItem(storageKey);}catch(_){}}
  function status(text,kind='recovering'){
    const banner=node('connectionBanner');banner.hidden=false;banner.dataset.state=kind;node('connectionText').textContent=text;
    node('reconnectBtn').textContent=kind==='expired'?'重新登录 / 载入':'重新同步';
    if(!leagueEntryPending||kind==='ok')return;
    node('leagueEntryStatus').textContent=text;
    if(kind==='error'||kind==='expired'){
      node('leagueEntryTitle').textContent='暂时无法进入比赛房';
      node('leagueEntryRetry').hidden=false;
    }
  }
let lines=[],preferred='',moving=null,activeOrigin=location.origin,routeName='',latency=null;
  const movePage=node('movePage');
  movePage.onclick=()=>{if(wsConnected&&!pending&&confirm('切换网页地址将自动恢复本桌，建议在两手之间操作。继续？'))raw({type:'pageTicket'});};
  function showLatency(){
    node('routeLatency').textContent=latency==null?'':(routeName?routeName+' · ':'')+latency+' ms';
    movePage.hidden=activeOrigin===location.origin;
  }
  function routePacket(data){
    if(data.type==='routes'){
      lines=data.items;preferred=data.primary;routeName=data.active;
      window.riverInvite=preferred;
      showLatency();considerMove();
      return true;
    }
    if(data.type==='pageTicket'){
      if(data.target!==activeOrigin)return true;
      const form=document.createElement('form'),field=document.createElement('input');
      form.method='POST';form.action=data.target+'/_river/page';
      field.type='hidden';field.name='ticket';field.value=data.key;
      form.append(field);document.body.append(form);form.submit();return true;
    }
    return false;
  }
  function considerMove(){
    if(!entry||!wsConnected||moving||document.hidden||!preferred||preferred===activeOrigin)return;
    const current=lines.find(l=>l.url===activeOrigin);
    const between=!lastSnapshot?.game||['hand_over','tournament_over'].includes(lastSnapshot.game.phase);
    if(!current||(!pending&&between)||(current.expires&&current.expires-now()<90000))move(false);
  }
  function move(emergency){
    if(moving)return true;
    if(stopped||!entry||document.hidden)return false;
    const next=lines.find(l=>l.url===preferred&&l.url!==activeOrigin)||
      (emergency&&(lines.find(l=>l.url!==activeOrigin)||lines.find(l=>l.url!==location.origin)));
    if(!next)return false;
    lines=lines.filter(l=>l!==next);
    const old=ws,room=entry.roomCode;
    const candidate=moving=new WebSocket(next.url.replace(/^http/,'ws')+'/_river/move',['river',next.key]);
    const timer=setTimeout(()=>candidate.close(),9000);
    candidate.onclose=()=>{
      clearTimeout(timer);
      if(moving!==candidate)return;
      moving=null;
      if(old===ws&&!stopped&&entry?.roomCode===room&&!wsConnected)connect();
    };
    candidate.onmessage=e=>{
      if(moving!==candidate||ws!==old||stopped||entry?.roomCode!==room||document.hidden){candidate.close();return;}
      let data;try{data=JSON.parse(e.data);}catch{}
      if(data?.type!=='verified'||data.proof!==next.proof){candidate.close();return;}
      clearTimeout(timer);moving=null;
      activeOrigin=next.url;
      activateSocket(candidate,old);
    };
    return true;
  }
  function raw(data){if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify(data));}
  function sync(){if(ws?.readyState===WebSocket.OPEN)raw({type:'sync',afterEvent:eventId});else connect();}
  function clearProbe(){
    if(!connectionProbe)return;
    clearTimeout(connectionProbe.timer);
    connectionProbe=null;
  }
  function cancelReplacement(){
    if(!replacement)return;
    const candidate=replacement;
    replacement=null;
    clearTimeout(candidate.timer);
    candidate.socket.close();
  }
  function verifyConnection({fast=false}={}){
    if(!entry||stopped||document.hidden)return;
    const socket=ws;
    if(socket?.readyState!==WebSocket.OPEN){connect();return;}
    if(expectedVersion>lastVersion)requireFreshState('收到新回合，正在同步最新牌局…');
    if(connectionProbe||replacement)return;
    const probe={timer:null,attempts:0,nonce:Date.now(),answered:false};
    connectionProbe=probe;
    function requestState(){
      sync();
      probe.attempts++;
      probe.timer=setTimeout(()=>{
        if(connectionProbe!==probe||socket!==ws||stopped||document.hidden)return;
        if(probe.attempts<2&&(!fast||probe.answered)){requestState();return;}
        clearProbe();
        requireFreshState('牌桌同步超时，正在尝试恢复连接…');
        connect(true);
      },fast&&probe.attempts===1?RESUME_TIMEOUT:SYNC_TIMEOUT);
    }
    requestState();
    lastPing=probe.nonce;
    raw({type:'ping',nonce:probe.nonce});
  }
  function resumeConnection(networkChanged=false){
    if(!entry||stopped||document.hidden)return;
    if(ws?.readyState===WebSocket.CONNECTING){
      if(networkChanged||Date.now()-lastReceived>=SYNC_TIMEOUT)connect(true);
      return;
    }
    if(networkChanged)cancelReplacement();
    clearProbe();
    verifyConnection({fast:!!entry.resumeToken});
  }
  function requireFreshState(message){
    if(!wsConnected)return;
    wsConnected=false;
    status(message);
    paint(true);
  }
  function command(type,data={}){
    if(lastSnapshot?.networkHold)return false;
    if(!wsConnected||!entry||ws?.readyState!==WebSocket.OPEN){status('正在核对最新牌局，暂时不能操作');verifyConnection();return;}
    if(pending){status('上一操作正在确认，请稍候');return;}
    const requestId=data.requestId||`${mySeatId}-${Date.now()}-${++bankRequestSequence}`;
    const payload={...data,type,requestId,commandSeq:++sequence};save();
    pending={...payload,at:Date.now()};
    if(type==='bank')bankPending=true;
    if(type==='action'||type==='raise')actionPending=true;
    raw(payload);paint(true);return true;
  }
  function addEvents(items=[],live=false,serverTime){
    // eventId tracks live delivery only. Do not splice two windows across a long reconnect gap.
    if(items.length&&items[0].id>eventId+1)historyViews=newHistory();
    for(const event of items){
      if(event.id<=eventId)continue;
      eventId=event.id;
      historyViews.all.items.push(event);
      historyViews[['chat','phrase'].includes(event.kind)?'chat':'game'].items.push(event);
      if(live&&(event.kind==='phrase'||event.kind==='gift'))window.RiverTable?.event(event,serverTime);
    }
    for(const view of Object.values(historyViews)){
      if(!view.loading&&view.items.length>view.limit)view.items.splice(0,view.items.length-view.limit);
    }
    renderHistory();
  }
  async function requestHistory(room,query){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),30000);
    try{
      const params=new URLSearchParams({room,...query});
      const response=await fetch('/api/room-history?'+params,{signal:controller.signal,cache:'no-store'});
      if(!response.ok)throw new Error('History unavailable');
      if(!query.export)return (await response.json()).events;
      const blob=await response.blob();
      if(!blob.size||blob.size!==Number(response.headers.get('X-History-Bytes')))throw new Error('Incomplete history');
      return blob;
    }finally{clearTimeout(timer);}
  }
  async function loadEarlier(){
    const filter=node('historyFilter').value,view=historyViews[filter];
    if(view.loading)return;
    const before=view.items[0]?.id??eventId+1;
    view.loading=true;
    renderHistory();
    try{
      const earlier=await requestHistory(roomCode,{filter,before});
      if(view!==historyViews[filter])return;
      view.items.unshift(...earlier);
      view.limit=Math.max(view.limit,view.items.length);
      if(node('historyFilter').value===filter)renderHistory(true);
    }catch(_){
      if(view===historyViews[filter])window.RiverTable.toast('加载更早记录失败，请重试',false);
    }finally{
      view.loading=false;
      if(view===historyViews[filter])renderHistory();
    }
  }
  async function exportHistory(){
    const button=node('exportHistoryBtn'),room=roomCode;
    if(button.disabled)return;
    button.disabled=true;
    button.textContent='导出中';
    try{
      const blob=await requestHistory(room,{export:1});
      if(room!==entry?.roomCode||stopped)return;
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;
      link.download=`牌局-${room}-记录.txt`;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(_){
      if(room===entry?.roomCode)window.RiverTable.toast('未能取得完整记录，请确认牌桌已连接后重试',false);
    }finally{
      button.disabled=false;
      button.textContent='导出';
    }
  }
  function favoriteButtons(){
    if(!identity?.profile||!roomCode)return;
    const buttons=document.querySelectorAll('[data-favorite-hand]');
    if(!buttons.length)return;
    if(favorites?.room!==roomCode){
      const room=roomCode;
      favorites={room,saved:new Set(),saving:new Set(),message:''};
      const current=favorites;
      window.RiverAccount.request('/api/hand-collections?room='+encodeURIComponent(room)).then(({ids})=>{
        for(const id of ids)current.saved.add(id);
        if(favorites===current)favoriteButtons();
      }).catch(()=>{});
    }
    for(const button of buttons){
      const id=button.dataset.favoriteHand;
      const saved=favorites.saved.has(id),saving=favorites.saving.has(id);
      button.disabled=saved||saving;
      button.textContent=saved?'★ 已收藏':saving?'正在收藏…':'☆ 收藏这手';
    }
    for(const status of document.querySelectorAll('[data-favorite-status]')){
      const hand=status.parentElement.dataset.resultFavorite;
      status.textContent=!hand||hand===favorites.noticeHand?favorites.message:'';
      status.hidden=!status.textContent;
    }
  }
  function resultFavorite(){
    if(!identity?.profile)return;
    const state=lastSnapshot?.game;
    const winner=document.querySelector('.result-card .winners');
    if(!winner)return;
    let row=winner.parentElement.querySelector('.result-favorite');
    const settled=['hand_over','tournament_over'].includes(state?.phase)&&presentationRemaining(lastSnapshot)<=0;
    const handId=settled&&lastSnapshot.currentHandId;
    if(!handId){row?.remove();return;}
    if(!row){
      row=document.createElement('div');
      row.className='result-favorite';
      row.innerHTML='<button class="sound-button favorite-button" type="button">☆ 收藏这手</button><span class="favorite-status" data-favorite-status role="status" hidden></span>';
      winner.after(row);
    }
    row.dataset.resultFavorite=handId;
    row.firstElementChild.dataset.favoriteHand=handId;
    favoriteButtons();
  }
  function renderHistory(prepended=false){
    const box=node('chatBox'),filter=node('historyFilter').value||'all';
    const {items,loading}=historyViews[filter],button=node('loadEarlierBtn');
    const first=filter==='all'?1:lastSnapshot?.historyStarts?.[filter];
    const hidden=!first||first>=(items[0]?.id??eventId+1);
    if(button.hidden!==hidden)button.hidden=hidden;
    if(button.disabled!==loading){
      button.disabled=loading;
      button.textContent=loading?'加载中…':'更早记录';
    }
    const count=`本场 ${eventId} 条记录`;
    if(node('historyCount').textContent!==count)node('historyCount').textContent=count;
    // Ordinary action pacing never changes record visibility. Keep the older rows intact.
    const blocked=filter!=='chat'&&(lastSnapshot?.presentation||lastSnapshot?.currentHandId)&&presentationRemaining(lastSnapshot)>0;
    const presenting=blocked&&lastSnapshot.presentation;
    const context=`${roomCode}-${filter}-${blocked?lastSnapshot.game?.handNumber:'shown'}`;
    const key=`${context}-${items.length}-${items.at(-1)?.id}`;
    if(key===historyPaintKey)return;
    historyPaintKey=key;
    const filtered=presenting?items.filter(event=>!(event.hand===lastSnapshot.game?.handNumber&&!event.runout&&['street','payout','result'].includes(event.kind))):items;
    const oldHeight=box.scrollHeight,nearBottom=oldHeight-box.scrollTop-box.clientHeight<70;
    const row=event=>{
      const time=eventClock.format(event.time);
      const favorite=identity?.profile&&event.kind==='result'&&event.handId&&
        !(event.hand===lastSnapshot?.game?.handNumber&&blocked)
        ?` <button class="sound-button favorite-button" data-favorite-hand="${escapeHtml(event.handId)}" type="button">☆ 收藏这手</button>`:'';
      return `<div data-event="${event.id}" class="history-event event-${escapeHtml(event.kind)}"><span class="history-meta">${time} · ${event.hand?'第 '+event.hand+' 手':'等待室'}</span><span>${['chat','phrase'].includes(event.kind)?`<b>${escapeHtml(event.name)}：</b>`:''}${escapeHtml(event.text)}${favorite}</span></div>`;
    };
    // Preserve existing rows and scroll anchors on live updates, even after browsing many pages.
    const lastId=Number(box.lastElementChild?.dataset.event);
    if(historyContext===context&&!presenting&&lastId>=filtered[0]?.id){
      if(prepended){
        const start=Number(box.firstElementChild.dataset.event);
        box.insertAdjacentHTML('afterbegin',filtered.filter(item=>item.id<start).map(row).join(''));
      }else{
        while(box.firstElementChild&&Number(box.firstElementChild.dataset.event)<filtered[0].id)box.firstElementChild.remove();
        const added=filtered.findLastIndex(item=>item.id<=lastId)+1;
        box.insertAdjacentHTML('beforeend',filtered.slice(added).map(row).join(''));
      }
    }else box.innerHTML=filtered.map(row).join('');
    historyContext=context;
    if(prepended)box.scrollTop=Math.max(0,box.scrollHeight-oldHeight-box.clientHeight*.8);
    else if(box.clientHeight===0)window.requestAnimationFrame?.(()=>{box.scrollTop=box.scrollHeight;});
    else if(nearBottom)box.scrollTop=box.scrollHeight;
    node('chatQuick').innerHTML='';
    favoriteButtons();
    resultFavorite();
  }
  function snapshot(data,historyOnly=false){
    if(data.roomCode!==entry?.roomCode||!Number.isSafeInteger(data.version)||
       data.version<Math.max(lastVersion,expectedVersion))return;
    if(leagueEntryPending&&(
      data.roomCode!==entry?.roomCode||data.league?.id!==leagueMatchId||
      !data.settings||!Array.isArray(data.seats)||(!data.game&&!data.waiting)
    )){
      stopped=true;
      clearTimeout(connectionTimer);
      status('比赛房状态未能同步，请重试或返回联赛。','error');
      ws.close();
      return;
    }
    clearProbe();
    cancelReplacement();
    const previous=lastSnapshot?.game,wasConnected=wsConnected,previousPending=pending;
    const liveActions=wsConnected&&lastSnapshot?.roomCode===data.roomCode&&previous&&previous.handNumber===data.game?.handNumber&&!document.hidden
      ?(data.events||[]).filter(event=>event.kind==='action'&&event.hand===previous.handNumber&&event.id>eventId&&data.serverTime-event.time<2000)
      :[];
    if(data.game&&(data.game.handNumber!==previous?.handNumber||!PokerEngine.betting(data.game)||data.game.players[data.game.currentPlayerIndex]?.id!==data.seatId))raiseMode=false;
    lastVersion=data.version;lastSnapshot=data;clockOffset=data.serverTime-Date.now();wsConnected=true;retry=0;
    clearTimeout(connectionTimer);
    isHost=data.isHost;mySeatId=data.seatId;roomCode=data.roomCode;sequence=Math.max(sequence,data.commandSeq||0);save();
    settings=data.settings;maxPlayers=data.maxPlayers;aiSlots=data.aiSlots;seats=data.seats;lobbyLeague=data.league||null;
    g=isHost?data.game:null;clientGameState=data.game;
    window.RiverTable?.update(data,identity?.profile?.uid);
    addEvents(data.events,wasConnected,data.serverTime);
    if(pending&&(!wasConnected||(pending.acknowledged&&(data.commandSeq||0)>=pending.commandSeq)||Date.now()-pending.at>6000)){
      const received=(data.commandSeq||0)>=pending.commandSeq;
      pending=null;bankPending=false;actionPending=false;
      if(!received){warningUntil=Date.now()+3500;status('上次操作未到达服务器，请根据当前状态重新操作','warning');}
    }
    if(!data.paused&&Date.now()>warningUntil)status('连接正常 · 服务器托管牌局，后台返回可自动恢复','ok');
    if(!historyOnly||!wasConnected||previousPending!==pending){
      renderVersion++;
      paint(true);
    }
    if(data.game)window.RiverAudio?.scheduleMusic();
    if(!wsConnected)return;
    const bet=liveActions.filter(event=>event.betLevel>=2).at(-1);
    if(bet)updateBetNotice(bet);
    for(const event of liveActions){
      if(event.shoved)pushChips(event.seatId);
      if(event.amount>0)window.RiverSalon?.bet(event);
    }
  }
  function applyDelta(packet){
    if(!Number.isSafeInteger(packet.version)||packet.version<=lastVersion)return;
    if(!lastSnapshot||packet.baseVersion!==lastVersion){
      expectedVersion=Math.max(expectedVersion,packet.version);
      verifyConnection();
      return;
    }
    const state={...lastSnapshot,...packet.changes,version:packet.version};
    if(packet.gameChanges||packet.seats){
      state.game={...state.game,...packet.gameChanges};
      if(packet.seats){
        state.game.players=state.game.players.slice();
        for(const [index,changes] of packet.seats)state.game.players[index]={...state.game.players[index],...changes};
      }
    }
    const historyOnly=!packet.gameChanges&&(!packet.seats||packet.seats.every(([,changes])=>
      Object.keys(changes).every(key=>key==='commandSeq')))&&Object.keys(packet.changes)
      .every(key=>['serverTime','commandSeq','events','hasMore','lastEventId','historyStarts'].includes(key));
    snapshot(state,historyOnly);
  }
  function paint(force=false){
    if(rendering)return;rendering=true;
    try{
      draw(force);
      renderErrors=0;
      if(leagueEntryPending&&wsConnected&&lastSnapshot&&!stopped){
        leagueEntryPending=false;
        clearTimeout(connectionTimer);
        clearTimeout(leagueEntrySlowTimer);
        document.documentElement.classList.remove('entering-league');
      }
    }catch(error){
      console.error('Display recovery:',error.message);renderErrors++;wsConnected=false;
      if(renderErrors>=3){stopped=true;closeDecision();status('界面异常未能自动恢复，请重新载入；服务器仍保留席位','expired');}
      else{status('界面异常，正在读取完整状态');verifyConnection();}
    }finally{rendering=false;}
  }
  function updateBetNotice(event){
    const notice=node('betNotice');
    const level=event?.betLevel??Number(event?.label?.match(/^(\d+)-BET/)?.[1]);
    const elapsed=now()-(event?.time??0);
    if(!(level>=2)||elapsed>=2000)return;
    const key=`${lastSnapshot.roomCode}-${event.id}`;
    if(notice.dataset.event===key)return;
    clearTimeout(betNoticeTimer);
    notice.dataset.event=key;
    notice.textContent=`${level}-BET`;
    notice.hidden=false;
    const duration=2000-Math.max(0,elapsed);
    notice.getAnimations?.().forEach(animation=>animation.cancel());
    if(!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches){
      notice.animate?.([{opacity:1},{opacity:1,offset:.6},{opacity:0}],{duration,fill:'both'});
    }
    betNoticeTimer=setTimeout(()=>{notice.hidden=true;},duration);
  }
  function pushChips(seatId){
    if(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches||typeof Element.prototype.animate!=='function')return;
    const layer=node('chipFlightLayer');
    const seat=layer.parentElement.querySelector(`[data-seat="${seatId}"]`);
    const target=node('potDisplay').querySelector('.river-chip-stack');
    if(!seat?.getClientRects().length||!target?.getClientRects().length)return;
    const area=layer.getBoundingClientRect(),from=seat.getBoundingClientRect(),to=target.getBoundingClientRect();
    const endX=to.left+to.width/2-area.left,endY=to.top+to.height/2-area.top;
    const startX=from.left+from.width/2-area.left;
    const startY=(from.top+from.height/2<to.top?from.bottom+6:from.top-6)-area.top;
    const flight=document.createElement('span');
    flight.className='river-chip-stack chip-flight';
    flight.style.left=`${startX}px`;flight.style.top=`${startY}px`;
    for(const chip of target.children)flight.append(chip.cloneNode());
    layer.append(flight);
    const dx=endX-startX,dy=endY-startY;
    const at=(fraction,scale)=>`translate(-50%, -50%) translate(${dx*fraction}px,${dy*fraction}px) scale(${scale})`;
    const animation=flight.animate([
      {transform:at(0,.8),opacity:0},
      {transform:at(.12,1),opacity:1,offset:.16},
      {transform:at(.93,1),opacity:1,offset:.62},
      {transform:at(1,.72),opacity:0}
    ],{duration:750,easing:'ease-out',fill:'both'});
    animation.onfinish=animation.oncancel=()=>flight.remove();
  }
  function updateBankPrompt(state, locked){
    const dialog=node('bankDialog');
    if(autoBankHand!==null&&(state?.phase!=='hand_over'||state.handNumber!==autoBankHand||state.endRequested)){
      autoBankHand=null;
      dialog.close();
    }
    if(locked||document.hidden||lastBankPrompt===state?.handNumber)return;
    const player=state?.players.find(p=>p.id===mySeatId);
    if(!bankBuyInOffer(state,player))return;
    if(!dialog.open&&document.querySelector('dialog[open]'))return;
    lastBankPrompt=state.handNumber;
    if(!dialog.open){autoBankHand=state.handNumber;openBank(true);}
  }
  function closeBank(){
    autoBankHand=null;
    const dialog=node('bankDialog');
    if(dialog.open)dialog.close();
  }
  function canConfirmDecision(target){
    const state=lastSnapshot?.game;
    return !!target&&!stopped&&wsConnected&&!pending&&!lastSnapshot?.paused&&PokerEngine.betting(state||{})&&
      presentationRemaining(lastSnapshot)===0&&now()<lastSnapshot.turnDeadline&&
      state.handNumber===target.handNumber&&state.revision===target.revision&&
      mySeatId===target.seatId&&state.players[state.currentPlayerIndex]?.id===target.seatId;
  }
  function closeDecision(){
    const target=decisionTarget;
    decisionTarget=null;
    if(!target)return;
    const dialog=node(decisionDialogs[target.action]);
    if(dialog.open)dialog.close();
  }
  function confirmDecision(action){
    const target=decisionTarget;
    if(target?.action!==action||!node(decisionDialogs[action]).open)return;
    const allowed=canConfirmDecision(target);
    closeDecision();
    if(!allowed)return;
    const {handNumber,revision,amount}=target;
    if(amount!==undefined){
      raiseMode=false;
      command('raise',{amount,handNumber,revision});
    }else command('action',{action,handNumber,revision});
  }
  function askDecision(action,amount){
    const state=lastSnapshot?.game;
    const target={action,amount,handNumber:state?.handNumber,revision:state?.revision,seatId:mySeatId};
    if(!canConfirmDecision(target)||decisionTarget||document.querySelector('dialog[open]'))return;
    const player=state.players[state.currentPlayerIndex];
    if(action==='fold'){
      node('foldHint').textContent=state.currentBet===player.currentBet?'当前可以免费过牌。确认弃牌将退出本手。':'确认后将退出本手，不再争夺底池。';
    }else{
      const available=PokerEngine.available(state,player);
      node('allinAmount').textContent=chipAmount(available);
      node('allinReserve').textContent=state.allInBB==null?'':
        `本轮至 ${chipAmount(player.currentBet+available)}，本手累计 ${chipAmount(player.totalBet+available)}，保留 ${chipAmount(player.chips-available)} 筹码。`;
    }
    decisionTarget=target;
    node(decisionDialogs[action]).showModal();
  }
  function draw(force=false){
    if(stopped)return;
    const data=lastSnapshot;if(!data)return;
    const state=data.game,remaining=presentationRemaining(data);
    if(decisionTarget&&!canConfirmDecision(decisionTarget))closeDecision();
    const progress=data.presentation?Math.max(0,Math.min(1,(now()-data.presentation.startedAt)/Math.max(1,data.presentation.duration))):1;
    const key=`${renderVersion}-${wsConnected}-${!!pending}-${remaining>0}-${Math.floor(progress*8)}`;
    if(!force&&paintKey===key){updateClock();return;}paintKey=key;
    node('activityPanel').hidden=false;node('connectionBanner').hidden=false;
    window.RiverTable?.layout(data,remaining);
    if(!state){
      updateBankPrompt(null,true);
      waitingRoom=data.waiting||null;
      node('leagueWaitHeader').hidden=!lobbyLeague;
      node('leagueReadyState').hidden=!waitingRoom;
      if(lobbyLeague){
        node('waitScreen').dataset.league='true';
        node('leagueWaitName').textContent=lobbyLeague.name;
        node('backToLeague').href='/club.html?league='+encodeURIComponent(lobbyLeague.code);
      }else delete node('waitScreen').dataset.league;
      showWaitScreen();
      for(const [id,value]of[['bigBlindSel',settings.bigBlind],['initChipsSel',settings.initChips],['minPlayersSel',settings.minPlayers],['allowBuyInSel',settings.allowBuyIn?'yes':'no']])node(id).value=String(value);
      node('minPlayersSel').disabled=settings.allowBuyIn;
      node('showWinRateSel').value=settings.showWinRate===false?'no':'yes';node('showWinRateSel').disabled=!isHost;
      node('runoutDelaySel').value=String(settings.runoutDelayMs??3000);node('runoutDelaySel').disabled=!isHost;
      for(const id of ['allInBB','loanPerHandLimit','loanTotalLimit','buyInThreshold']){
        const input=node(id);
        if(document.activeElement!==input)input.value=settings[id]==null?(id==='buyInThreshold'?'不限':'无限'):String(settings[id]);
        input.disabled=!isHost||(id!=='allInBB'&&!settings.allowBuyIn);
      }
      const me=seats[mySeatId];
      setConnectionStatus(isHost?'房间已创建，等待玩家加入...':me?.ready?'已准备，等待房主开始游戏':'已连接房间，请点击准备');
      node('dealingStage').hidden=true;return;
    }
    const locked=!wsConnected||data.paused||remaining>0||!!pending;
    actionPending=locked;bankPending=pending?.type==='bank';
    let view=state;
    if(remaining>0&&['hand_over','tournament_over'].includes(state.phase))view={...state,phase:'showdown'};
    const presentation=data.presentation;
    if(presentation?.timeline&&remaining>0){
      view={...state,phase:'showdown'};node('dealingStage').hidden=true;
    }else if(presentation&&remaining>0){
      const elapsed=now()-presentation.startedAt,from=presentation.fromCards||0,total=state.communityCards.length-from;
      const shown=presentation.kind==='hole'?0:Math.max(0,Math.min(total,Math.floor((elapsed-200)/Math.max(1,presentation.duration*.72/Math.max(1,total)))+1));
      view={...view,communityCards:state.communityCards.slice(0,from+shown),dealing:presentation.kind==='hole'};
      if(['hand_over','tournament_over'].includes(state.phase))view.phase=view.communityCards.length>=5?'river':view.communityCards.length===4?'turn':view.communityCards.length>=3?'flop':'pre_flop';
      const stage=node('dealingStage');stage.hidden=false;
      if(animationKey!==presentation.id){
        animationKey=presentation.id;
        const title=presentation.kind==='hole'?'洗牌 · 两轮发牌':presentation.kind==='runout'?'依次发完公共牌':'公共牌揭晓';
        stage.innerHTML=`<div class="deal-title">${title}</div><div class="deal-deck">♠</div>${Array.from({length:presentation.kind==='hole'?state.players.filter(p=>p.isActive).length*2:3},(_,i)=>`<span class="flying-card" style="--dx:${(i%4-1.5)*55}px;--dy:${i%2?-80:80}px;animation-delay:${i*80-elapsed}ms">♠</span>`).join('')}<span id="dealRemaining"></span><div class="deal-track"><i id="dealProgress"></i></div>`;
      }
      node('dealRemaining').textContent=`请稍候 ${(remaining/1000).toFixed(1)} 秒`;
      node('dealProgress').style.width=`${Math.round(progress*100)}%`;
    }else{node('dealingStage').hidden=true;animationKey='';}
    if((state.phase==='tournament_over'||state.phase==='hand_over')&&remaining<=0){
      if(state.phase==='tournament_over'){
        renderFinalRanking(state);
        const result=document.querySelector('.result-card');
        if(data.reportId){
          if(data.leagueCoins){
            const note=document.createElement('p');
            note.className='shop-award';
            note.textContent='本场联赛币 +'+data.leagueCoins.earned+'  ·  余额 '+data.leagueCoins.balance;
            result.append(note);
            window.RiverLooks?.balance(data.leagueCoins.balance);
          }
          const link=document.createElement('a');link.href='/club.html?report='+encodeURIComponent(data.reportId);link.className='final-report-link';link.textContent='查看六维赛报';result.append(link);
        }else if(data.reportPending){const note=document.createElement('p');note.textContent='赛报暂未保存，服务器正在重试';result.append(note);}
      }else{
        showResultScreen(state,data.reconnectingPlayers);
        node('nextHandBankBtn').disabled=locked;
      }
      resultFavorite();
      renderHistory();
      node('nextHandBtn')&&(node('nextHandBtn').disabled=!!pending||!wsConnected||(state.nextHandReady||[]).includes(mySeatId));
    }else{showGameScreen();renderGame(view,remaining>0?presentation:null);}
    const blindRule=state.blindRule||(state.variant==='short'?'ante':'standard'),blindLabel=blindRule==='ante'?'全员底注＋庄家盲注':blindRule==='position'?'下家1倍 / 下下家半倍':'标准大小盲';
    node('rulesBadge').textContent=`${state.variant==='short'?'短牌':'标准德扑'} · ${blindLabel}${state.allInBB==null?'':' · '+state.allInBB+' BB 封顶'}`;
    node('actionPanel').dataset.rules=node('rulesBadge').textContent;
    node('rulesBadge').title=(state.variant==='short'?'36张6—A，同花大于葫芦，A6789最小顺子；':'52张标准德州扑克；')+(blindRule==='position'?`庄家左手第一位 ${state.bigBlind}、第二位 ${Math.floor(state.bigBlind/2)}，其他人不付底注`:blindRule==='ante'?`全员底注 ${state.bigBlind}，庄家另付一份盲注`:`小盲 ${Math.floor(state.bigBlind/2)} / 大盲 ${state.bigBlind}`);
    // A busy chat can push the last action out of the recent history window.
    let last;
    for(const player of state.players){
      const action=player.lastAction;
      if(action?.hand===state.handNumber&&action.phase===state.phase&&action.id>(last?.id??0))last={...action,name:player.name};
    }
    const summary=last&&compactAction(last);
    node('actionAnnouncementText').textContent=summary?`${last.name} ${last.automatic?'超时自动 ':''}${summary.name}${summary.amount===null?'':' '+summary.amount}`:`第 ${state.handNumber} 手 · ${PHASE_NAMES[state.phase]||'本轮'} · 等待行动`;
    node('actionAnnouncement').dataset.action=last?.action||'deal';
    if(presentation?.timeline&&remaining>0){const count=state.communityCards.length,board=state.runoutBoards?.length||1,showingHands=now()-presentation.startedAt<presentation.timeline.showHandsMs;node('phaseText').textContent=showingHands?'亮牌展示':'梭哈跑马';node('actionAnnouncementText').textContent=showingHands?'争池玩家手牌已亮 · 先看牌再跑马':`${presentation.timeline.boardCount>1?'第 '+board+' 组 · ':''}${count>=5?'河牌已开 · 停留看牌':count===4?'转牌已开':count===3?'翻牌已开':'等待翻牌'} · 慢慢揭晓`;}
    if(data.networkHold)status('正在切换公网线路，已暂停计时');
    else if(data.paused)status('异常检测已暂停牌局以保护筹码，请联系房主检查','error');
    window.RiverTable?.render(data,locked);
    updateBankPrompt(state,locked);
    if(node('bankDialog').open){renderBank(state);if(locked&&state.phase==='hand_over'){node('bankBorrowBtn').disabled=true;node('bankRepayBtn').disabled=true;if(remaining>0)node('bankStatus').textContent='结算过场中，稍后可借还款。';}}
    updateClock();
  }
  function updateClock(){
    const hold=lastSnapshot?.networkHold,notice=node('routePause');
    notice.hidden=!hold;
    if(hold){
      const seconds=Math.ceil((hold.resumeAt-Date.now()-clockOffset)/1000);
      notice.textContent=hold.resumeAt?'线路保护 · '+Math.max(0,seconds)+' 秒后恢复':'正在切换线路 · 牌局已暂停 · 等待 '+hold.waiting+' 人回桌';
      return;
    }
    const state=lastSnapshot?.game;if(!state)return;
    window.RiverTable?.clock(lastSnapshot,now(),!!pending||!wsConnected);
    const remaining=presentationRemaining(lastSnapshot);
    if(remaining>0&&lastSnapshot.presentation?.timeline){
      const p=lastSnapshot.presentation,elapsed=now()-p.startedAt,next=p.timeline.steps.find(step=>step.at>elapsed);
      node('actionHint').textContent=elapsed>=p.timeline.duration?'正在公布分池':
        elapsed<p.timeline.showHandsMs?`争池手牌已亮 · ${((p.timeline.showHandsMs-elapsed)/1000).toFixed(1)} 秒后开牌`:
        next?`${((next.at-elapsed)/1000).toFixed(1)} 秒后揭晓下一阶段`:`停留看牌 · ${(remaining/1000).toFixed(1)} 秒后结算`;
      return;
    }
    if(remaining>0){node('actionHint').textContent=`${lastSnapshot.presentation?'正在发牌':'正在确认上一操作'} · ${(remaining/1000).toFixed(1)} 秒后继续`;return;}
    if(!wsConnected){node('actionHint').textContent='正在同步最新牌局，暂时不能操作';return;}
    if(pending){node('actionHint').textContent='操作已发送，正在确认；请勿重复点击';return;}
    if(PokerEngine.betting(state)){
      const actor=state.players[state.currentPlayerIndex],seconds=Math.max(0,Math.ceil((lastSnapshot.turnDeadline-now())/1000));
      node('actionHint').textContent=`${actor?.id===mySeatId?'轮到你':`等待 ${actor?.name||'其他玩家'}`} · ${seconds} 秒 · 超时自动过牌或弃牌`;
    }
  }
  function receive(event){
    if(event.data instanceof ArrayBuffer)return;
    let data;try{data=JSON.parse(event.data);}catch(_){recover('收到异常数据，正在重新同步');return;}
    lastReceived=Date.now();
    try{
      if(routePacket(data))return;
      if(data.type==='joined'){
        entry={roomCode:data.roomCode,resumeToken:data.resumeToken,isHost:data.isHost};
        roomCode=data.roomCode;isHost=data.isHost;mySeatId=data.seatId;sequence=Math.max(sequence,data.commandSeq||0);save();
        if(leagueEntryPending)status('已连接，正在同步座位和比赛规则…');
        return;
      }
      if(data.type==='snapshot'){snapshot(data);return;}
      if(data.type==='delta'){applyDelta(data);return;}
      if(data.type==='pong'){
        if(Number.isFinite(data.nonce)){latency=Math.max(0,lastReceived-data.nonce);showLatency();}
        if(connectionProbe&&data.nonce===connectionProbe.nonce)connectionProbe.answered=true;
        const elapsed=lastReceived-data.nonce;
        if(Number.isSafeInteger(data.nonce)&&elapsed>=0&&elapsed<=SYNC_TIMEOUT){
          clockOffset=data.serverTime-data.nonce-elapsed/2;
        }
        if(Number.isSafeInteger(data.version)&&data.version>lastVersion){
          expectedVersion=Math.max(expectedVersion,data.version);
          verifyConnection();
        }
        return;
      }
      if(data.type==='ack'){
        const matching=!!pending&&pending.requestId===data.requestId;
        window.RiverTable?.feedback(data,matching?pending:null);
        if(matching){
          if(data.ok&&(lastSnapshot?.commandSeq||0)<pending.commandSeq){pending.acknowledged=true;verifyConnection();}
          else{pending=null;bankPending=false;actionPending=false;}
        }
        sequence=Math.max(sequence,data.commandSeq||0,lastSnapshot?.commandSeq||0);save();
        if(data.command==='bank'){bankNotice=data.message||(data.ok?'银行操作成功，下一手请重新确认。':'银行操作未完成');}
        if(data.ok&&data.message){warningUntil=Date.now()+3500;status(data.message,'ok');}
        if(!data.ok){warningUntil=Date.now()+5000;status(data.message||'操作被拒绝，已同步状态','warning');bankNotice=data.message||bankNotice;}
        paint(true);return;
      }
      if(data.type==='error'||data.type==='roomClosed'||data.type==='kicked'){
        stopped=true;intentional=true;wsConnected=false;clearTimeout(reconnectTimer);clearProbe();cancelReplacement();window.RiverTable?.stop();
        clearTimeout(connectionTimer);
        closeBank();closeDecision();
        const code=entry?.roomCode||roomCode;
        if(data.fatal||data.type==='roomClosed'||data.type==='kicked'){
          try{const registry=readRegistry();delete registry[code];if(data.type==='kicked'&&data.rejoinToken)registry[code]={roomCode:code,isHost:false,rejoinToken:data.rejoinToken,updatedAt:Date.now()};localStorage.setItem(registryKey,JSON.stringify(registry));}catch(_){}
        }
        if(leagueMatchId!==null){
          leagueEntryPending=true;
          document.documentElement.classList.add('entering-league');
        }
        status(data.message,'error');setConnectionStatus(data.message,true);document.querySelector('.subtitle').textContent=data.message;
        if(data.fatal||data.type==='roomClosed'||data.type==='kicked'){entry=null;save();}
        if(data.type==='kicked'&&!leagueEntryPending){
          // Removing the link prevents reload from submitting an automatic join.
          history.replaceState(null,'',location.pathname+location.search);g=null;clientGameState=null;pending=null;actionPending=false;bankPending=false;mySeatId=-1;seats=[];
          node('homeScreen').style.display='';node('waitScreen').style.display='none';node('gameScreen').style.display='none';node('resultScreen').style.display='none';node('sessionToolbar').hidden=true;node('activityPanel').hidden=true;node('positionGuide').hidden=true;
          node('roomCodeInput').value=code;node('roomCodeInput').style.display='';node('confirmJoinBtn').style.display='';node('confirmJoinBtn').textContent='重新加入房间';
          node('joinBtn').setAttribute('aria-expanded','true');
          node('reconnectBtn').textContent='重新加入房间';
        }
        ws.close();return;
      }
    }catch(error){console.error(error);recover('界面出现异常，正在重新读取服务器状态');}
  }
  function recover(message){requireFreshState(message);verifyConnection();}
  function connect(replace=false){
    if(stopped||!entry)return;
    if(moving)return;
    if((replace||ws?.readyState===WebSocket.CLOSED)&&move(true))return;
    if(ws&&!replace&&[WebSocket.OPEN,WebSocket.CONNECTING].includes(ws.readyState))return;
    const openSocket=()=>new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host);
    if(replace&&ws?.readyState===WebSocket.OPEN){
      if(replacement)return;
      const previous=ws,socket=openSocket();
      const candidate={socket,timer:setTimeout(()=>socket.close(),6000)};
      replacement=candidate;
      socket.onclose=()=>{if(replacement===candidate){clearTimeout(candidate.timer);replacement=null;}};
      socket.onopen=()=>{
        if(replacement!==candidate||ws!==previous||stopped||document.hidden){socket.close();return;}
        clearTimeout(candidate.timer);
        replacement=null;activeOrigin=location.origin;
        activateSocket(socket,previous);
      };
      return;
    }
    activeOrigin=location.origin;activateSocket(openSocket());
  }
  function activateSocket(socket,previous=null){
    clearTimeout(reconnectTimer);
    reconnectTimer=null;
    clearProbe();
    cancelReplacement();
    if(ws&&ws!==previous){ws.onclose=null;ws.close();}
    function closePrevious(){
      if(!previous)return;
      previous.close();
      previous=null;
    }
    const recovering=!!lastSnapshot||retry>0;
    intentional=false;wsConnected=false;closeDecision();
    ws=socket;socket.binaryType='arraybuffer';
    lastReceived=lastPing=Date.now();
    status(recovering?'正在重连并核对牌局…':'正在连接服务器…');
    if(recovering)paint(true);
    socket.onopen=()=>{if(ws!==socket)return;raw({type:'joinRoom',snapshotFormat:2,recentHistory:true,roomCode:entry.roomCode,leagueMatchId:leagueMatchId??undefined,name:myName,avatar:window.RiverAvatars?.read(),seatId:entry.isHost?0:-1,resumeToken:entry.resumeToken,rejoinToken:entry.rejoinToken,clientId,afterEvent:eventId});};
    socket.onmessage=event=>{
      if(ws!==socket)return;
      receive(event);
      if(wsConnected||stopped)closePrevious();
    };
    socket.onclose=event=>{
      closePrevious();
      if(ws!==socket)return;wsConnected=false;
      clearProbe();
      cancelReplacement();
      clearTimeout(connectionTimer);
      if(intentional||stopped)return;
      if(event.code===4001){stopped=true;closeDecision();status('该席位已在另一页面恢复，请关闭本页','error');return;}
      if(event.code===4004){stopped=true;closeDecision();status('登录已过期，请重新登录后恢复席位','expired');return;}
      status('连接中断，席位已保留，正在自动重连…');paint(true);
      reconnectTimer=setTimeout(()=>{
        reconnectTimer=null;
        connect();
      },Math.min(8000,600*2**Math.min(retry++,4)));
      if(retry===3&&lines.length===0&&typeof fetch==='function')fetch('/api/session').then(result=>{
        if(result.status===401&&ws===socket&&!wsConnected){stopped=true;status('登录已过期，请重新登录后恢复席位','expired');}
      }).catch(()=>{});
    };
    clearTimeout(connectionTimer);connectionTimer=setTimeout(()=>{if(ws===socket&&!wsConnected){socket.close();}},12000);
    if(socket.readyState===WebSocket.OPEN)socket.onopen();
  }
  async function begin(code,host,freshJoin=false){
    if(identity?.profile){
      const name=node('nameInput').value.trim();
      if(name&&name!==identity.profile.name){
        try{identity=await window.RiverAccount.request('/api/me',{name});myName=identity.profile.name;}
        catch(error){status(error.message,'error');return;}
      }
    }
    lines=[];preferred=routeName=window.riverInvite='';moving?.close();moving=null;latency=null;
    intentional=true;clearProbe();cancelReplacement();if(ws){ws.onclose=null;ws.close();ws=null;}
    window.RiverSalon?.hide();
    g=null;clientGameState=null;lastSnapshot=null;lastVersion=expectedVersion=-1;lastDeadlineProbe=0;historyViews=newHistory();historyPaintKey=historyContext='';eventId=0;pending=null;sequence=0;stopped=false;retry=0;
    lastBankPrompt=null;closeBank();closeDecision();
    const saved=safeRead(),known=readRegistry()[code];
    const resume=saved?.roomCode===code?saved:known;
    entry=freshJoin||!resume?{roomCode:code,isHost:host}:resume;sequence=entry.commandSeq||0;
    lobbyLeague=waitingRoom=null;delete node('waitScreen').dataset.league;
    node('leagueWaitHeader').hidden=node('leagueReadyState').hidden=true;
    roomCode=code;isHost=host;mySeatId=host?0:-1;seats=[];wsConnected=false;showWaitScreen();setConnectionStatus('正在连接房间…');connect();
  }
  function leave({reload=true,permanent=false}={}){intentional=true;stopped=true;save();raw({type:'leaveRoom',permanent});clearTimeout(reconnectTimer);clearProbe();cancelReplacement();if(permanent&&entry){try{const registry=readRegistry();delete registry[entry.roomCode];localStorage.setItem(registryKey,JSON.stringify(registry));}catch(_){}}entry=null;save();window.RiverTable?.stop();closeBank();closeDecision();ws?.close();if(reload)location.href=location.pathname;}
  createRoom=()=>begin(String(Math.floor(100000+Math.random()*900000)),true);
  joinRoom=()=>{const code=node('roomCodeInput').value.trim();if(!/^\d{6}$/.test(code)){alert('请输入6位数字房间号');return;}begin(code,false,!!identity?.profile);};
  connectWS=()=>{if(!entry)entry={roomCode:roomCode||'100000',isHost};connect();};
  startGameHost=()=>command('startGame');
  scheduleAI=()=>{};syncAfterAction=()=>{};broadcast=()=>{};broadcastSeatsAll=()=>{};sendToPlayer=()=>{};
  playerAction=action=>{
    const state=lastSnapshot?.game;
    if(!state)return;
    const {handNumber,revision}=state;
    if(action==='fold'||action==='allin')return askDecision(action);
    return command('action',{action,handNumber,revision});
  };
  confirmRaise=()=>{
    const state=lastSnapshot?.game;
    if(!state)return;
    const player=state.players[state.currentPlayerIndex];
    if(player?.id===mySeatId&&raiseValue===player.currentBet+PokerEngine.available(state,player))return askDecision('allin',raiseValue);
    raiseMode=false;
    command('raise',{amount:raiseValue,handNumber:state.handNumber,revision:state.revision});
  };
  nextHand=()=>{const state=lastSnapshot?.game;if(state)command('handReady',{handNumber:state.handNumber});};
  toggleShowFolded=()=>{if(lastSnapshot?.game)command('showFolded',{handNumber:lastSnapshot.game.handNumber});};
  finishSession=()=>{if(isHost)command('endSession');};
  submitBank=kind=>{
    const state=lastSnapshot?.game,p=state?.players.find(p=>p.id===mySeatId);if(!p)return;
    command('bank',{kind,amount:Number(node('bankAmount').value),handNumber:state.handNumber,bankVersion:p.bankVersion});
  };
  broadcastSettings=()=>{if(isHost)command('roomSettings',{settings,aiSlots});};
  sendChat=()=>{const text=node('chatInput').value.trim();if(!text)return;command('chat',{text});node('chatInput').value='';};
  sendQuickChat=index=>{const phrase=lastSnapshot?.packs?.phrases[index];if(phrase)command('phrase',{phraseId:phrase.id});};
  renderChat=renderHistory;backToHome=()=>leave();node('leaveBtn').onclick=()=>leave({permanent:true});
  node('readyBtn').onclick=()=>command('ready',{rulesRevision:waitingRoom?.rulesRevision});
  for(const action of Object.keys(decisionDialogs)){
    node(action+'Cancel').onclick=closeDecision;
    node(action+'Confirm').onclick=()=>confirmDecision(action);
  }
  node('historyFilter').onchange=()=>{
    renderHistory();
    const box=node('chatBox');
    box.scrollTop=box.scrollHeight;
  };
  node('loadEarlierBtn').onclick=loadEarlier;
  document.addEventListener('click',async event=>{
    const button=event.target.closest('[data-favorite-hand]');
    if(!button||!favorites)return;
    const id=button.dataset.favoriteHand,current=favorites;
    if(current.saved.has(id)||current.saving.has(id))return;
    current.saving.add(id);
    current.noticeHand=id;
    current.message='';
    favoriteButtons();
    try{
      await window.RiverAccount.request('/api/hand-collections',{action:'save',id,room:current.room});
      current.saved.add(id);
      current.message='已保存到「我的手牌」';
    }catch(error){current.message=error.message;}
    finally{
      current.saving.delete(id);
      if(favorites===current){
        favoriteButtons();
        if(!button.closest('.result-favorite'))window.RiverTable.toast(current.message,current.saved.has(id));
      }
    }
  });
  node('exportHistoryBtn').onclick=exportHistory;
  node('reconnectBtn').onclick=()=>{if(stopped){const saved=readRegistry()[roomCode];if(saved?.rejoinToken){begin(roomCode,false);return;}location.reload();return;}resumeConnection();};
  node('leagueEntryRetry').onclick=()=>location.reload();
  document.addEventListener('close',event=>{
    if(event.target===node('bankDialog')&&!event.target.open)autoBankHand=null;
    if(decisionTarget&&event.target.id===decisionDialogs[decisionTarget.action]&&!event.target.open)decisionTarget=null;
    if(event.target.tagName==='DIALOG')paint(true);
  },true);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){clearProbe();cancelReplacement();}
    else resumeConnection();
  });
  window.addEventListener('online',()=>resumeConnection(true));
  window.addEventListener('pageshow',event=>{if(event.persisted)resumeConnection();});
  window.addEventListener('error',()=>{if(entry&&!stopped)recover('检测到界面异常，正在自动同步');});
  window.addEventListener('unhandledrejection',()=>{if(entry&&!stopped)recover('检测到异步异常，正在自动同步');});
  watchdog=setInterval(()=>{
    if(!entry||stopped||document.hidden)return;
    if(ws?.readyState===WebSocket.OPEN){
      const time=Date.now();
      considerMove();
      if(time-lastReceived>LIVENESS_TIMEOUT){requireFreshState('暂未收到服务器响应，正在同步…');verifyConnection({fast:!!entry.resumeToken});return;}
      if(!wsConnected&&lastSnapshot){verifyConnection();return;}
      if(time-lastPing>PING_INTERVAL){lastPing=time;raw({type:'ping',nonce:lastPing});}
      if(pending&&time-pending.at>6000){status('操作响应较慢，正在核对处理结果，避免重复执行');verifyConnection();}
      if(lastSnapshot?.game&&!lastSnapshot.paused&&PokerEngine.betting(lastSnapshot.game)&&
         now()>lastSnapshot.turnDeadline+1000&&time-lastDeadlineProbe>SYNC_TIMEOUT){
        lastDeadlineProbe=time;
        verifyConnection();
      }
    }else if(!reconnectTimer)connect();
  },1000);
  renderTimer=setInterval(()=>{if(!document.hidden)paint();},80);
  const previousLoad=window.onload;
  window.onload=null;
  function setIdentity(value){
    identity=value;
    if(!identity.profile)return;
    const {uid,name,avatar}=identity.profile;
    window.RiverLooks?.useProfile(uid);
    try{
      const previousUid=localStorage.getItem('river_profile_uid');
      if(previousUid&&previousUid!==uid){
        sessionStorage.removeItem(storageKey);
        localStorage.removeItem(registryKey);
      }
      localStorage.setItem('river_profile_uid',uid);
      localStorage.setItem('starstone_name',name);
      window.RiverAvatars.save(avatar);
    }catch(_){}
    myName=name;
    node('nameInput').value=name;
    node('homeAccountLinks').hidden=false;
    node('homeLeagues').hidden=!identity.leagues;
  }
  async function enterLeagueMatch(){
    leagueEntrySlowTimer=setTimeout(()=>{node('leagueEntryRetry').hidden=false;},4000);
    const preload=window.RiverMatchEntry;
    const controller=preload?.controller||new AbortController();
    const deadline=preload?null:setTimeout(()=>controller.abort(),12000);
    try{
      const {request,readResponse}=window.RiverAccount;
      let table;
      if(preload){
        const {response,error}=await preload.response;
        if(error)throw error;
        table=await readResponse(response);
      }else table=await request('/api/league?match='+encodeURIComponent(leagueMatchId),undefined,{signal:controller.signal});
      if(table.league?.id!==leagueMatchId||!table.profile||!/^\d{6}$/.test(table.code)){
        status('未能取得比赛房信息，请重试或返回联赛。','error');
        return;
      }
      setIdentity(table);
      node('leagueEntryName').textContent=table.league.name;
      node('leagueEntryCode').textContent=table.code;
      node('leagueEntryBack').href='/club.html?league='+encodeURIComponent(table.league.code);
      entry={roomCode:table.code,isHost:table.host};
      connect();
    }catch(error){
      if(error.status===401){location.reload();return;}
      const message=controller.signal.aborted?'查询比赛房超时，请重试。':error.status?error.message:'网络连接失败，请重试。';
      status(message,'error');
    }finally{
      clearTimeout(deadline);
    }
  }
  document.addEventListener('DOMContentLoaded',async()=>{
    if(leagueEntryPending){
      await enterLeagueMatch();
      return;
    }
    try{
      setIdentity(window.RiverBoot?.identity||await window.RiverAccount.request('/api/me'));
    }catch(error){
      if(error.status===401){location.reload();return;}
      status(error.message,'error');
    }
    const transfer=location.hash.match(/^#resume=(\d{6})$/);
    if(transfer&&identity?.profile){
      history.replaceState(null,'',location.pathname);
      entry={roomCode:transfer[1],isHost:false};roomCode=transfer[1];connect();return;
    }
    const saved=safeRead(),match=location.hash.match(/room=(\d{6})/);
    if(saved&&(!match||match[1]===saved.roomCode)){const name=localStorage.getItem('starstone_name');if(name)myName=name;node('nameInput').value=myName;entry=saved;sequence=saved.commandSeq||0;roomCode=saved.roomCode;isHost=saved.isHost;showWaitScreen();connect();}
    else if(previousLoad)previousLoad();
  });
  async function saveHomeAvatar(avatar){
    if(identity?.profile)identity=await window.RiverAccount.request('/api/me',{avatar});
    window.RiverAvatars.save(avatar);
  }
  window.RiverSession={sync,reconnect:()=>resumeConnection(),leave,clearResume:()=>{entry=null;save();},getDiagnostics:()=>({connected:wsConnected,retry,version:lastVersion,eventId,pending:pending?.type||null,interactiveAt:lastSnapshot?.interactiveAt,serverNow:now()}),command,saveHomeAvatar};
  // Mobile bfcache freezes timers; keep them registered so pageshow can resume them.
})();
