const crypto=require('node:crypto');
const E=require('./public/poker-engine');
const PokerAI=require('./poker-ai');
const Avatars=require('./public/avatars');
const RunoutTimeline=require('./public/runout-timeline');
const {snapshotDelta}=require('./snapshot-delta');
const {captureHand,setShownCards}=require('./hand-collections');
const DEFAULT_TIMING={deal:1800,street:1200,runout:3000,action:350,ai:1100,turn:60000,offlineTurn:30000,reconnectGrace:10000,reserve:1800000,vote:20000};
const PHASE={pre_flop:'翻牌前',flop:'翻牌',turn:'转牌',river:'河牌',hand_over:'结算'};
const ACTION={fold:'弃牌 FOLD',check:'过牌 CHECK',call:'跟注 CALL',raise:'加注 RAISE',allin:'梭哈 ALL IN'};
const STREET_NAME={3:'翻牌',4:'转牌',5:'河牌'};
const cardText=cards=>cards.map(c=>'♠♥♣♦'[c.suit]+({11:'J',12:'Q',13:'K',14:'A'}[c.rank]||c.rank)).join(' ');
const RULE_DEFAULTS={allInBB:null,buyInThreshold:null,loanPerHandLimit:null,loanTotalLimit:null,runoutDelayMs:3000};
const TABLE_LIMIT=8;
const HISTORY_PAGE=100;
const eventFilter=event=>event.kind==='chat'||event.kind==='phrase'?'chat':'game';
function historyForViewer(room,uid,event){
  if(!event.handId||room.collectableHands?.get(event.handId)?.viewers.has(uid))return event;
  const {handId,...publicEvent}=event;
  return publicEvent;
}
const send=(ws,data)=>{if(ws?.readyState===1)ws.send(JSON.stringify(data));};
const hash=token=>crypto.createHash('sha256').update(token).digest('hex');

class RoomManager {
  constructor(connections){
    this.connections=connections;this.games=new Map();this.timing={...DEFAULT_TIMING};
    this.timer=setInterval(()=>this.tick(),100);this.timer.unref();
  }
  configureTimings(values){Object.assign(this.timing,values);if(Object.hasOwn(values,'runout'))this.runoutTimingOverride=values.runout;}
  event(room,kind,text,extra={}){
    const event={id:room.history.length+1,kind,text,time:Date.now(),hand:room.game?.handNumber||0,phase:room.game?.phase||'waiting',...extra};
    (room.historyStarts??={})[eventFilter(event)]??=event.id;
    room.history.push(event);return event;
  }
  createRoom(code,leagueMatch){
    const room={code,leagueMatch,people:new Map(),settings:{bigBlind:20,initChips:2000,minPlayers:2,allowBuyIn:false,showWinRate:true,deckMode:'auto',blindMode:'auto'},maxPlayers:TABLE_LIMIT,aiSlots:{},game:null,history:[],version:0,blockedUntil:0,presentation:null,deadline:0,aiDue:0,paused:false,lastActivity:Date.now()};
    this.games.set(code,room);this.connections.set(code,new Map());
    return room;
  }
  openLeagueRoom(match){
    const {uid,name,avatar}=this.accounts.byUid.get(match.owner);
    const room=this.createRoom(match.code,match);
    const host=Object.assign(this.newPerson(0,name,avatar),{uid,connected:false,ready:false});
    room.people.set(0,host);
  }
  tableFull(room){
    const humans=[...room.people.values()].filter(person=>!person.retired||!room.game&&person.id===0).length;
    return humans+Object.keys(room.aiSlots).length>=TABLE_LIMIT;
  }
  addGameSeat(room,person){
    const g=room.game;
    if(!g||g.players.some(player=>player.id===person.id))return;
    const chips=room.settings.initChips;
    const player=E.createGame([{id:person.id,name:person.name,avatar:person.avatar,chips,isAI:false,connected:true}],g.bigBlind).players[0];
    Object.assign(player,{folded:true,isActive:false,allIn:false,acted:true,waitingForHand:true,hasPlayed:false});
    g.players.push(player);
    g.initialTotal+=chips;
  }
  join(ws,data){
    const code=data.roomCode;
    if(typeof code!=='string'||!/^\d{6}$/.test(code)){send(ws,{type:'error',message:'请输入6位数字房间号'});return;}
    let room=this.games.get(code),person,rejoined=false;
    const leagueMatch=room?.leagueMatch||this.leagues?.matchForCode(code);
    const targetMatch=data.leagueMatchId;
    if(targetMatch!==undefined&&(!leagueMatch||leagueMatch.id!==targetMatch||(room&&!room.leagueMatch))){
      send(ws,{type:'error',message:'比赛房已关闭或已变更，请返回联赛查看'});return;
    }
    const uid=ws.uid;
    const matchesIdentity=person=>!uid||person.uid===uid;
    if(leagueMatch&&(targetMatch!==undefined||room?.game?.phase!=='tournament_over')){
      try{
        this.leagues.admit(leagueMatch,uid);
        if(!room&&leagueMatch.owner!==uid)throw new Error('等待本场房主打开比赛房');
        if(!room&&data.seatId!==0)throw new Error('请从联赛页面打开比赛房');
      }catch(error){send(ws,{type:'error',message:error.message});return;}
    }
    const existing=uid&&room&&[...room.people.values()].find(person=>person.uid===uid);
    if(existing&&!data.resumeToken&&!data.rejoinToken){
      if(existing.kicked)data={...data,rejoinToken:existing.rejoinToken};
      else if(!existing.retired)data={...data,resumeToken:existing.token};
    }
    if(existing?.retired&&!existing.kicked){
      if(room.game?.phase==='tournament_over'||room.game?.endRequested){send(ws,{type:'error',fatal:true,message:'本场已结束，请等待新房间'});return;}
      if((existing.id!==0||room.game)&&this.tableFull(room)){send(ws,{type:'error',fatal:true,message:'房间已满，最多支持8人'});return;}
      person=existing;person.retired=false;rejoined=true;this.rotateToken(person);
    }else if(data.rejoinToken){
      person=room&&[...room.people.values()].find(p=>matchesIdentity(p)&&p.kicked&&p.rejoinTokenHash===hash(String(data.rejoinToken)));
      if(!person){send(ws,{type:'error',fatal:true,message:'重新入座凭证已失效，请重新加入房间'});return;}
      if(room.game?.phase==='tournament_over'||room.game?.endRequested){send(ws,{type:'error',fatal:true,message:'本场已结束，请等待新房间'});return;}
      if(this.tableFull(room)){send(ws,{type:'error',fatal:true,message:'房间已满，最多支持8人'});return;}
      rejoined=true;person.kicked=false;person.retired=false;this.rotateToken(person);
      delete person.rejoinToken;delete person.rejoinTokenHash;delete person.revokedTokenHash;
    }else if(data.resumeToken){
      const kicked=room&&[...room.people.values()].find(p=>matchesIdentity(p)&&p.kicked&&p.revokedTokenHash===hash(String(data.resumeToken)));
      if(kicked){send(ws,{type:'kicked',fatal:true,message:'你已被房主移出房间，可手动重新加入',rejoinToken:kicked.rejoinToken});return;}
      person=room&&[...room.people.values()].find(p=>matchesIdentity(p)&&p.tokenHash===hash(String(data.resumeToken))&&!p.retired&&(!p.offlineAt||Date.now()-p.offlineAt<this.timing.reserve));
      if(!person){send(ws,{type:'error',fatal:true,message:'房间不存在、已结束或席位保留已到期，请重新创建或加入房间'});return;}
      const old=this.connections.get(code)?.get(person.id);
      if(old&&old!==ws){old.superseded=true;old.close(4001,'Seat resumed elsewhere');}
    }else if(data.seatId===0){
      if(room){send(ws,{type:'error',message:'房间号已被使用，请重新创建房间'});return;}
      room=this.createRoom(code,leagueMatch);
      person=this.newPerson(0,data.name,data.avatar);room.people.set(0,person);
    }else{
      if(!room){send(ws,{type:'error',message:'房间不存在或房主已离线，请核对房间号'});return;}
      if(room.game?.phase==='tournament_over'||room.game?.endRequested){send(ws,{type:'error',fatal:true,message:'本场已结束，请等待新房间'});return;}
      if(this.tableFull(room)){send(ws,{type:'error',fatal:true,message:'房间已满，最多支持8人'});return;}
      let id=1;
      if(room.game)id=room.nextSeatId++;
      else while((room.people.has(id)&&!room.people.get(id).retired)||room.aiSlots[id])id++;
      person=this.newPerson(id,data.name,data.avatar);room.people.set(id,person);
    }
    if(uid){
      const profile=this.accounts.byUid.get(uid);
      Object.assign(person,{uid,name:profile.name,avatar:profile.avatar});
    }
    if(ws.roomCode&&ws.roomCode!==code){send(ws,{type:'error',message:'请先离开原房间'});return;}
    const resumed=!!data.resumeToken;
    const keepReady=!rejoined&&(!!room.networkHold||person.connected||this.isReconnecting(person));
    room.networkHold?.waiting.delete(person.id);
    person.connected=true;person.offlineAt=0;person.reconnectUntil=0;
    person.ready=person.id===0||keepReady&&person.ready;
    if(typeof data.clientId==='string'&&/^[a-zA-Z0-9-]{16,100}$/.test(data.clientId))person.clientId=data.clientId;
    ws.roomCode=code;ws.seatId=person.id;ws.playerName=person.name;ws.eventCursor=Number.isSafeInteger(data.afterEvent)?Math.max(0,data.afterEvent):0;
    ws.acceptsDelta=data.snapshotFormat===2;ws.sentSnapshot=null;
    ws.recentHistory=data.recentHistory===true;
    this.connections.get(code).set(person.id,ws);
    this.addGameSeat(room,person);
    const p=room.game?.players.find(p=>p.id===person.id);
    if(p){
      p.connected=true;
      if(rejoined){p.disconnected=false;p.waitingForHand=!p.isActive||p.folded;}
      if(!keepReady)room.game.nextHandReady=room.game.nextHandReady.filter(id=>id!==p.id);
    }
    send(ws,{type:'joined',seatId:person.id,isHost:person.id===0,resumeToken:person.token,commandSeq:person.commandSeq,roomCode:code,resumed});
    this.event(room,'system',`${person.name}${p?.waitingForHand?(room.game.phase==='hand_over'?' 已入座，可准备下一手':' 已入座观战，将参加下一手'):rejoined?' 已重新入座，当前手保持原状态':resumed?' 已恢复连接，状态已同步':' 加入牌桌'}`);
    if(room.game?.phase==='hand_over')this.tryStart(room);
    this.publish(room);
  }
  rotateToken(person){person.token=crypto.randomBytes(32).toString('base64url');person.tokenHash=hash(person.token);}
  newPerson(id,name,avatar){const person={id,name:String(name||'玩家').slice(0,32),avatar:Avatars.get(avatar).id,peekThreshold:null,connected:true,ready:id===0,commandSeq:0,receipts:new Map(),offlineAt:0,retired:false};this.rotateToken(person);return person;}
  finished(room){return E.sessionFinished(room.game,room.settings.minPlayers);}
  serialize(room,viewer,now=Date.now()){
    const g=room.game;if(!g)return null;
    const timeline=room.presentation?.timeline,frame=timeline&&now<room.blockedUntil?RunoutTimeline.frame(timeline,now-room.presentation.startedAt):null;
    const boards=g.runoutBoards||[g.communityCards],visible=frame?boards.map((board,i)=>board.slice(0,frame.counts[i])):boards;
    const reveal=['hand_over','showdown','tournament_over'].includes(g.phase);
    return{handNumber:g.handNumber,phase:g.phase,currentBet:g.currentBet,dealerIndex:g.dealerIndex,currentPlayerIndex:g.currentPlayerIndex,
      communityCards:frame?visible[frame.board]:g.communityCards,minRaise:g.minRaise,bigBlind:g.bigBlind,betLevel:g.betLevel,pot:frame?g.players.reduce((sum,p)=>sum+p.totalBet,0):g.pot,revision:g.revision,nextHandReady:g.nextHandReady,winners:frame?[]:g.winners,pots:frame?[]:g.pots,showWinRate:g.showWinRate!==false,
      allInBB:g.allInBB,allowBuyIn:g.allowBuyIn,allowHostEnd:g.allowHostEnd===true,buyInThreshold:g.buyInThreshold,loanPerHandLimit:g.loanPerHandLimit,loanTotalLimit:g.loanTotalLimit,endRequested:g.endRequested,bankLog:g.bankLog,bankSequence:g.bankSequence,variant:g.variant,blindRule:g.blindRule,blindSeats:g.blindSeats,actionOrder:g.actionOrder,runoutBoards:g.runoutBoards?(frame?visible.slice(0,frame.board+1):g.runoutBoards):null,showdownOccurred:g.showdownOccurred===true,
      players:g.players.map(p=>({id:p.id,name:p.name,avatar:p.avatar||'default',chips:frame&&Number.isSafeInteger(p.chipsBeforeHand)?p.chipsBeforeHand-p.totalBet:p.chips,currentBet:p.currentBet,totalBet:p.totalBet,folded:p.folded,allIn:p.allIn,isActive:p.isActive,
        handResult:frame?null:p.handResult,handResults:frame?null:p.handResults,acted:p.acted,canRaise:E.canRaise(g,p),disconnected:!!p.disconnected,connected:p.connected!==false,isAI:!!p.isAI,
        waitingForHand:!!p.waitingForHand,missedDeal:!!p.missedDeal,timedOutFold:!!p.timedOutFold,removeAfterHand:!!p.removeAfterHand,hasPlayed:p.hasPlayed,
        chipsBeforeHand:p.chipsBeforeHand,chipsAfterHand:frame?null:p.chipsAfterHand,initialChips:p.initialChips,bankDebt:p.bankDebt,totalBorrowed:p.totalBorrowed,totalRepaid:p.totalRepaid,bankVersion:p.bankVersion,borrowHandNumber:p.borrowHandNumber,borrowedThisHand:p.borrowedThisHand,
        eliminatedHand:frame&&p.eliminatedHand===g.handNumber?null:p.eliminatedHand,
        eliminationStack:frame&&p.eliminatedHand===g.handNumber?null:p.eliminationStack,showFolded:p.showFolded,lastAction:p.lastAction,
        commandSeq:room.people.get(p.id)?.commandSeq||0,peekThreshold:room.people.get(p.id)?.peekThreshold??null,position:g.positions?.[p.id]||null,
        privateReveal:!!g.privateReveals?.[p.id]?.includes(viewer),
        holeCards:p.id===viewer||(reveal&&((g.showdownOccurred===true&&!p.folded)||p.showFolded))||g.privateReveals?.[p.id]?.includes(viewer)?p.holeCards:[]}))};
  }
  snapshot(room,ws,allowDelta=false){
    if(ws.readyState!==1)return;
    const now=room.networkHold?.at??Date.now();
    this.revealRunoutHistory(room,now);
    const presentation=room.presentation?.timeline&&now>=room.blockedUntil?null:room.presentation;
    // A long absence only needs the current window. Scrolling never rewinds this cursor.
    const cursor=ws.eventCursor<=room.history.length?ws.eventCursor:0;
    const events=ws.recentHistory
      ?this.historyEvents(room,ws.uid,Math.max(cursor,room.history.length-HISTORY_PAGE),HISTORY_PAGE)
      :this.historyEvents(room,ws.uid,cursor);
    if(events.length)ws.eventCursor=events.at(-1).id;
    const hand=room.latestCollectableHand;
    const state={type:'snapshot',version:room.version,serverTime:Date.now(),roomCode:room.code,seatId:ws.seatId,isHost:ws.seatId===0,
      commandSeq:room.people.get(ws.seatId)?.commandSeq||0,settings:room.settings,maxPlayers:room.maxPlayers,aiSlots:room.aiSlots,
      seats:Array.from({length:room.game?TABLE_LIMIT:Math.max(...room.people.keys())+1},(_,id)=>{const p=room.people.get(id);return p&&!p.retired?{id:'player-'+id,name:p.name,avatar:p.avatar,isHost:id===0,ready:p.ready,connected:p.connected}:null;}),
      game:this.serialize(room,ws.seatId,now),presentation,interactiveAt:room.blockedUntil,turnDeadline:this.turnDeadline(room),paused:!!room.networkHold||room.paused,networkHold:room.networkHold?{at:room.networkHold.at,waiting:room.networkHold.waiting.size,resumeAt:room.networkHold.resumeAt}:null,
      league:room.leagueMatch?{id:room.leagueMatch.id,code:room.leagueMatch.leagueCode,name:room.leagueMatch.name}:null,
      waiting:room.game?null:this.waitingStatus(room),
      reconnectingPlayers:room.game?.phase==='hand_over'?this.waitingForReconnect(room,now).map(person=>person.name):[],
      reportId:room.reportId,reportPending:!!room.reportError,
      leagueCoins:room.reportId&&room.leagueMatch?this.stats?.shop?.receipt(ws.uid,room.reportId):undefined,
      historyStarts:ws.recentHistory?room.historyStarts:undefined,
      currentHandId:ws.recentHistory&&hand&&hand.data.number===room.game?.handNumber&&hand.viewers.has(ws.uid)?hand.data.id:null,
      events,hasMore:ws.eventCursor<room.history.length,lastEventId:room.history.length,...this.extraSnapshot(room,ws.seatId)};
    const full=JSON.stringify(state);
    if(!ws.acceptsDelta){ws.send(full);return;}
    const previous=ws.sentSnapshot;
    ws.sentSnapshot=JSON.parse(full);
    const delta=allowDelta&&previous?.version===state.version-1?snapshotDelta(previous,ws.sentSnapshot):null;
    const packet=delta&&JSON.stringify(delta);
    ws.send(packet&&packet.length<full.length?packet:full);
  }
  publish(room){if(!room.networkHold){this.revealRunoutHistory(room);this.removeRetiredBots(room);this.updateReport(room);}room.version++;room.lastActivity=Date.now();for(const ws of this.connections.get(room.code)?.values()||[])this.snapshot(room,ws,true);}
  updateReport(room){
    if(!room.statistics||room.reportId||room.game?.phase!=='tournament_over'||Date.now()<room.blockedUntil||Date.now()<(room.reportRetryAt||0))return;
    try{this.check(room);this.stats.settleHand(room);this.stats.finish(room);room.reportError=false;}
    catch(error){if(!room.reportError)console.error('赛报写入失败:',error.message);room.reportError=true;room.reportRetryAt=Date.now()+3000;}
  }
  updateProfile(uid,profile){
    for(const room of this.games.values()){
      const person=[...room.people.values()].find(player=>player.uid===uid);
      if(!person)continue;
      Object.assign(person,profile);
      const player=room.game?.players.find(row=>row.id===person.id);
      if(player)Object.assign(player,{name:profile.name,avatar:profile.avatar});
      this.publish(room);
    }
  }
  historyEvents(room,uid,cursor,limit=25){
    return room.history.slice(cursor,cursor+limit).map(event=>historyForViewer(room,uid,event));
  }
  earlierEvents(room,uid,before,filter){
    const events=[];
    for(let i=before-2;i>=0&&events.length<HISTORY_PAGE;i--){
      const event=room.history[i];
      if(filter==='all'||eventFilter(event)===filter)events.push(historyForViewer(room,uid,event));
    }
    return events.reverse();
  }
  history(room,ws,after){
    this.revealRunoutHistory(room);
    const events=this.historyEvents(room,ws.uid,Math.max(0,Number(after)||0));
    const end=events.at(-1)?.id??room.history.length;
    if(!ws.recentHistory&&events.length)ws.eventCursor=end;
    send(ws,{type:'history',events,hasMore:end<room.history.length,lastEventId:room.history.length});
  }
  ack(room,ws,data,result,published=false){
    send(ws,{type:'ack',requestId:data.requestId,commandSeq:data.commandSeq,command:data.type,...result});
    if(!published)this.snapshot(room,ws);
  }
  handle(ws,data){
    if(data.type==='joinRoom'){if(!ws.roomCode)this.join(ws,data);return;}
    const room=this.games.get(ws.roomCode);
    if(data.type==='ping'){send(ws,{type:'pong',nonce:data.nonce,serverTime:Date.now(),version:room?.version||0});return;}
    if(!room||this.connections.get(room.code)?.get(ws.seatId)!==ws)return;
    if(data.type==='sync'){ws.eventCursor=Math.max(0,Number.isSafeInteger(data.afterEvent)?data.afterEvent:0);this.snapshot(room,ws);return;}
    if(data.type==='history'){this.history(room,ws,data.afterEvent);return;}
    const person=room.people.get(ws.seatId);
    if(data.type==='leaveRoom'){this.leave(ws,data.permanent===true);return;}
    if(!Number.isSafeInteger(data.commandSeq)||data.commandSeq<=0||typeof data.requestId!=='string'||data.requestId.length>100){this.ack(room,ws,data,{ok:false,message:'请求无效，请同步状态后重试'});return;}
    const cached=person.receipts.get(data.requestId);
    if(cached){this.ack(room,ws,data,{...cached,duplicate:true,message:cached.ok?'该笔操作已处理，请核对最新状态。':cached.message});return;}
    if(data.commandSeq<=person.commandSeq){this.ack(room,ws,data,{ok:false,message:'账户或牌局已更新，请核对后重试'});return;}
    person.commandSeq=data.commandSeq;
    let result;
    try{result=this.command(room,person,data)||{ok:true};if(room.game)this.check(room);}
    catch(error){console.error('Room command failed:',error.message);room.paused=true;this.event(room,'system','系统检测到异常，已暂停操作以保护筹码，请同步或联系房主。');result={ok:false,message:'牌局异常，已暂停以保护筹码'};}
    person.receipts.set(data.requestId,result);if(person.receipts.size>64)person.receipts.delete(person.receipts.keys().next().value);
    this.publish(room);this.ack(room,ws,data,result,true);
  }
  command(room,person,data){
    const g=room.game,fail=message=>({ok:false,message});
    if(room.networkHold)return fail('切换线路中，牌局已暂停');
    if(room.paused)return fail('系统已暂停牌局，请联系房主检查');
    if(['state','result','gameStart','nextHand','finishSession'].includes(data.type))return fail('不能修改服务器牌局状态');
    const extra=this.extraCommand(room,person,data);if(extra!==undefined)return extra;
    if(data.type==='chat'){
      const text=String(data.text||'').trim().slice(0,300);if(!text)return fail('消息不能为空');
      this.event(room,'chat',text,{name:person.name,seatId:person.id});return{ok:true};
    }
    if(data.type==='roomSettings'){
      if(person.id!==0||g)return fail('只有房主可在开局前设置规则');
      const s=data.settings||{};
      if(s.runoutDelayMs!==undefined&&(!Number.isInteger(s.runoutDelayMs)||s.runoutDelayMs<0||s.runoutDelayMs>3000))return fail('跑马发牌间隔须在0至3000毫秒之间');
      if(s.showWinRate!==undefined&&typeof s.showWinRate!=='boolean')return fail('是否显示胜率设置无效');
      if(!E.validLoanLimit(s.loanPerHandLimit)||!E.validLoanLimit(s.loanTotalLimit))return fail('贷款限额须为0或正整数，无限额请选无限');
      if(!E.validCap(s.allInBB))return fail('梭哈上限须为 2 至 1000000 的整数 BB，或不限');
      if(!E.validLoanLimit(s.buyInThreshold))return fail('买入门槛须为0或正整数，也可设为不限');
      if(![10,20,50,100].includes(s.bigBlind)||![1000,2000,5000].includes(s.initChips)||![1,2,3].includes(s.minPlayers))return fail('房间设置无效');
      this.updateWaitingRules(room,{bigBlind:s.bigBlind,initChips:s.initChips,minPlayers:s.minPlayers,allowBuyIn:s.allowBuyIn===true,
        allInBB:s.allInBB??null,showWinRate:s.showWinRate!==false,buyInThreshold:s.buyInThreshold??null,loanPerHandLimit:s.loanPerHandLimit??null,loanTotalLimit:s.loanTotalLimit??null,
        deckMode:['auto','short','standard'].includes(s.deckMode)?s.deckMode:room.settings.deckMode,
        blindMode:['auto','ante','position','standard'].includes(s.blindMode)?s.blindMode:room.settings.blindMode,runoutDelayMs:s.runoutDelayMs??3000});
      room.aiSlots={};for(let i=1;i<TABLE_LIMIT;i++)if(data.aiSlots?.[i]&&!room.people.has(i))room.aiSlots[i]=true;
      return{ok:true};
    }
    if(data.type==='ready'){
      if(g)return fail('牌局已开始');
      if(data.rulesRevision!==undefined&&data.rulesRevision!==(room.rulesRevision||0))return fail('规则已更新，请确认当前设置后再准备');
      person.ready=true;return{ok:true};
    }
    if(data.type==='startGame'){
      if(person.id!==0||g)return fail('只有房主可以开局');
      if(this.waitingForReconnect(room).length)return fail('正在等断线玩家回桌，请稍候');
      const humans=[...room.people.values()].filter(p=>p.connected&&!p.retired);
      if(humans.some(p=>p.id!==0&&!p.ready))return fail('请等待所有玩家准备');
      const players=humans.map(p=>({id:p.id,name:p.name,avatar:p.avatar,chips:room.settings.initChips,isHost:p.id===0,isAI:false,connected:true}));
      const names=['Alpha','Beta','Gamma','Delta','Omega','Sigma','Echo'];
      for(const key of Object.keys(room.aiSlots))if(room.aiSlots[key])players.push({id:Number(key),name:names[Number(key)-1],avatar:'robot',chips:room.settings.initChips,isAI:true,connected:true});
      if(players.length<2||players.length>8)return fail('请至少安排两人，最多8人');
      if(this.stats&&humans.every(person=>person.uid))this.stats.open(room,humans);
      room.game=E.createGame(players,room.settings.bigBlind,{...room.settings,autoDeck:true,runTwiceEnabled:true});
      room.nextSeatId=Math.max(0,...room.people.keys(),...players.map(player=>player.id))+1;
      room.game.allowHostEnd=true;
      this.start(room);return{ok:true};
    }
    if(!g)return fail('牌局尚未开始');
    if(data.type==='endSession'){
      const result=E.requestSessionEnd(g,person.id);
      if(result.ok)this.event(room,'system',g.phase==='tournament_over'?'房主已结算整场，将按净筹码公布排名。':'房主申请结算整场，当前手正常打完后公布排名。');
      return result;
    }
    if(Date.now()<room.blockedUntil)return fail('发牌或操作过场中，请稍候');
    if(data.type==='handReady'){
      if(this.finished(room)&&person.id===0&&!g.allowBuyIn){g.phase='tournament_over';this.event(room,'system','房主公布最终排名');return{ok:true};}
      if(!E.confirmNextHand(g,person.id,data.handNumber))return fail('本手已经更新，请重新确认');
      this.event(room,'system',person.name+' 已确认下一手');this.tryStart(room);return{ok:true};
    }
    if(data.type==='bank'){
      const result=E.bankTransaction(g,person.id,data.kind,data.amount,data);
      if(result.ok&&!result.duplicate)this.event(room,'bank',`${person.name} ${data.kind==='borrow'?'贷款买入':'还款'} ${data.amount}`,{seatId:person.id});
      return result.ok?{...result,message:result.duplicate?'该笔操作已处理，请核对账户。':'银行操作成功，下一手请重新确认。'}:result;
    }
    if(data.type==='showFolded'){
      const p=g.players.find(p=>p.id===person.id),optional=p?.folded||g.showdownOccurred===false&&g.winners.includes(person.id);
      if(g.phase!=='hand_over'||data.handNumber!==g.handNumber||p?.holeCards.length!==2||!optional)return fail('当前不能亮牌');
      p.showFolded=!p.showFolded;
      setShownCards(room,p);
      return{ok:true};
    }
    if(data.type==='action'||data.type==='raise')return this.act(room,person.id,data.type==='raise'?'raise':data.action,data.amount,data);
    return fail('未知操作');
  }
  updateWaitingRules(room,settings){
    const changed=Object.keys(settings).some(key=>(room.settings[key]??RULE_DEFAULTS[key])!==(settings[key]??RULE_DEFAULTS[key]));
    room.settings=settings;
    if(!changed)return;
    room.rulesRevision=(room.rulesRevision||0)+1;
    for(const person of room.people.values())if(person.id!==0)person.ready=false;
    this.event(room,'system','房主更新了开局规则，请查看规则摘要并重新准备。');
  }
  isReconnecting(person,now=Date.now()){
    return !!person&&!person.connected&&!person.retired&&person.reconnectUntil>now;
  }
  waitingForReconnect(room,now=Date.now()){
    if(!room.game)return [...room.people.values()].filter(person=>this.isReconnecting(person,now));
    return room.game.players.filter(player=>player.chips>0&&!player.disconnected)
      .map(player=>room.people.get(player.id))
      .filter(person=>this.isReconnecting(person,now));
  }
  waitingStatus(room){
    const humans=[...room.people.values()].filter(person=>person.connected&&!person.retired);
    const awaiting=humans.filter(person=>person.id!==0&&!person.ready).map(person=>person.name);
    const total=humans.length+Object.keys(room.aiSlots).length;
    const blockers=[];
    if(!humans.some(person=>person.id===0))blockers.push('等待房主进入');
    if(total<2)blockers.push('至少需要 2 人入座');
    if(awaiting.length)blockers.push('等待 '+awaiting.join('、')+' 准备');
    const reconnecting=this.waitingForReconnect(room);
    if(reconnecting.length)blockers.push('等待 '+reconnecting.map(person=>person.name).join('、')+' 重新连接');
    return { canStart:!blockers.length, blockers, awaiting, ready:humans.length-awaiting.length,
      players:humans.length, rulesRevision:room.rulesRevision||0 };
  }
  start(room){
    if(!E.startHand(room.game))return false;
    const g=room.game;
    this.stats?.startHand(room,uid=>this.leagues?.teamId(room.leagueMatch?.leagueCode,uid));
    const blindText=g.blindRule==='ante'?`全员底注 ${g.bigBlind}，庄家再付一份盲注`:g.blindRule==='position'?`庄家左手第一位 ${g.bigBlind}，第二位 ${g.smallBlind}，其余人不付底注`:`标准大小盲 ${g.smallBlind}/${g.bigBlind}`;
    room.handHistoryStart=room.history.length;
    this.event(room,'hand',`第 ${g.handNumber} 手开始 · ${g.variant==='short'?'36张短牌：6—A，同花大于葫芦，A6789为最小顺子':'52张标准德扑'} · ${blindText}`);
    for(const p of g.players.filter(p=>p.isActive&&p.totalBet>0))this.event(room,'blind',`${p.name} 投入${g.blindRule==='ante'?'底注/庄家盲注':g.blindSeats?.full===p.id?'1倍盲注':'半倍盲注'} ${p.totalBet}`,{amount:p.totalBet});
    this.pace(room,'hole',0,this.timing.deal);
    if(g.phase==='runout_vote')this.prepareVote(room);
    else if(g.phase==='hand_over')this.recordSettlement(room);
    return true;
  }
  tryStart(room){
    this.removeRetiredBots(room);
    if(room.game?.phase==='hand_over'&&!room.networkHold&&!room.paused&&Date.now()>=room.blockedUntil&&!room.runoutHistory&&
      !this.finished(room)&&E.allConfirmed(room.game)&&!this.waitingForReconnect(room).length)this.start(room);
  }
  pace(room,kind,fromCards,duration){
    const timeline=kind==='runout'&&room.game.showdownOccurred?RunoutTimeline.build(fromCards,room.game.runoutBoards?.length||1,this.runoutTimingOverride??room.settings.runoutDelayMs??3000,this.runoutTimingOverride??5000):null;
    if(timeline)duration=timeline.duration;
    const now=Date.now();room.blockedUntil=now+Math.max(0,duration);
    room.presentation=kind?{id:`${room.game.handNumber}-${room.game.revision}-${kind}`,kind,fromCards,startedAt:now,until:room.blockedUntil,duration}:null;
    if(room.presentation&&timeline)room.presentation.timeline=timeline;
    room.aiDue=room.blockedUntil+this.timing.ai;room.deadline=room.blockedUntil+this.timing.turn;
  }
  turnDeadline(room){
    const game=room.game;
    if(!game||!E.betting(game))return room.deadline;
    const actor=room.people.get(game.players[game.currentPlayerIndex]?.id);
    if(!actor||actor.connected||!actor.offlineAt)return room.deadline;
    return Math.min(room.deadline,Math.max(room.blockedUntil,actor.offlineAt+this.timing.offlineTurn));
  }
  act(room,seatId,action,amount,expected,automatic=false){
    const g=room.game,p=g.players.find(p=>p.id===seatId);const before=p&&{chips:E.available(g,p),bet:p.currentBet,currentBet:g.currentBet,minRaise:g.minRaise,betLevel:g.betLevel||0,phase:g.phase,cards:g.communityCards.length};
    const decision=this.stats?.beforeAction(room,p,automatic,expected);
    const result=E.applyAction(g,seatId,action,amount,expected);if(!result.ok)return result;
    if(automatic&&action==='fold')p.timedOutFold=true;
    const paid=action==='call'?Math.min(before.chips,Math.max(0,before.currentBet-before.bet)):action==='allin'?before.chips:action==='raise'?amount-before.bet:0;
    const level=before.bet+paid-before.currentBet>=before.minRaise&&['raise','allin'].includes(action)?before.betLevel+1:0;
    let displayAmount=null;
    if(action==='raise') displayAmount=amount;
    if(action==='allin') displayAmount=before.chips+before.bet;
    if(action==='call') displayAmount=paid;
    const amountLabel=displayAmount===null?'':`${action==='call'?' ':' 至 '}${displayAmount}`;
    const capped=g.allInBB!=null&&paid>0&&paid===before.chips&&p.totalBet===g.allInBB*g.bigBlind;
    const label=`${level?`${level}-BET · `:''}${ACTION[action]}${amountLabel}${capped?" · 封顶梭哈":""}`;
    const event=this.event(room,'action',`${p.name} ${automatic?'超时自动 ':''}${label}`,{seatId,name:p.name,action,amount:Math.max(0,paid),displayAmount,betLevel:level,shoved:paid>0&&paid===before.chips,raised:before.bet+paid>before.currentBet,facedBet:before.currentBet>before.bet,label,street:before.phase,automatic});
    this.stats?.action(room,seatId,decision,event);
    // The closing action belongs in history, never in the new street's markers.
    if(g.phase===before.phase)p.lastAction={id:event.id,action:capped?"allin":action,label,displayAmount:capped?before.bet+paid:displayAmount,hand:g.handNumber,phase:before.phase,automatic};
    else for(const player of g.players)player.lastAction=null;
    const changed=g.communityCards.length>before.cards;
    const allinFinish=['hand_over','tournament_over'].includes(g.phase)&&g.showdownOccurred&&g.players.some(p=>p.allIn);
    this.pace(room,allinFinish?'runout':changed?(g.communityCards.length-before.cards>3?'runout':g.phase==='hand_over'?'runout':'street'):null,before.cards,changed?(g.phase==='hand_over'?this.timing.runout:this.timing.street):this.timing.action);
    if(changed&&!room.presentation?.timeline)this.event(room,'street',`${PHASE[g.phase]||'公共牌发完'} · ${cardText(g.communityCards)}`);
    if(g.phase==='runout_vote')this.prepareVote(room);
    else if(['hand_over','tournament_over'].includes(g.phase))this.recordSettlement(room);
    return result;
  }
  recordSettlement(room){
    const g=room.game;
    if(room.settlementHand===g.handNumber)return;
    room.settlementHand=g.handNumber;
    this.stats?.settleHand(room);
    this.payTips(room);
    const payouts=g.pots.flatMap((pot,index)=>pot.awards.map(award=>
      `${g.players.find(p=>p.id===award.seatId).name} 分得${index===0?'主池':`边池 ${index}`} ${award.amount}`));
    if(room.presentation?.timeline){
      const {startedAt,timeline}=room.presentation;
      room.runoutHistory={startedAt,timeline,boards:g.runoutBoards||[g.communityCards],payouts,next:0};
      this.revealRunoutHistory(room);
    }else this.recordPayouts(room,payouts);
  }
  revealRunoutHistory(room,now=Date.now()){
    if(room.networkHold)return;
    const pending=room.runoutHistory;
    if(!pending)return;
    const {timeline,boards}=pending,elapsed=now-pending.startedAt;
    while(pending.next<timeline.steps.length&&elapsed>=timeline.steps[pending.next].at){
      const {board,count}=timeline.steps[pending.next++];
      const prefix=boards.length>1?`第 ${board+1} 组 · `:'';
      const from=count===3?0:count-1;
      this.event(room,'street',`${prefix}${STREET_NAME[count]} · ${cardText(boards[board].slice(from,count))}`,{runout:true,board,count});
    }
    if(elapsed>=timeline.duration){
      room.runoutHistory=null;
      this.recordPayouts(room,pending.payouts);
    }
  }
  recordPayouts(room,payouts){
    for(const text of payouts)this.event(room,'payout',text);
    const g=room.game;
    const leagueName=this.leagues?.leagues.get(room.leagueMatch?.leagueCode)?.name;
    const extra=this.accounts?{handId:captureHand(room,leagueName)}:{};
    this.event(room,'result',`第 ${g.handNumber} 手结束${g.phase==='tournament_over'?'，整场结算':''}`,extra);
  }
  check(room){
    const g=room.game,total=g.players.reduce((sum,p)=>sum+p.chips-p.bankDebt,0)+g.pot;
    if(total!==g.initialTotal||!Number.isSafeInteger(total)||g.players.some(p=>!Number.isSafeInteger(p.chips)||p.chips<0||p.bankDebt<0))throw new Error('chip accounting invariant');
  }
  leave(ws,permanent=false){
    const room=this.games.get(ws.roomCode);if(!room||this.connections.get(room.code)?.get(ws.seatId)!==ws)return;
    this.connections.get(room.code).delete(ws.seatId);
    const person=room.people.get(ws.seatId);
    person.connected=false;person.offlineAt=Date.now();
    person.reconnectUntil=permanent?0:person.offlineAt+this.timing.reconnectGrace;
    if(permanent&&ws.seatId===0&&!person.uid){this.closeRoom(room.code,'房主已离开，房间已关闭');return;}
    const p=room.game?.players.find(p=>p.id===ws.seatId);
    if(p)p.connected=false;
    if(!permanent&&person.routeUrl&&room.game){
      const peers=[...room.people.values()].filter(other=>other.routeUrl===person.routeUrl&&!other.retired);
      if(!peers.some(other=>other.connected)&&peers.filter(other=>other.offlineAt>=person.offlineAt-5000).length>=2)
        this.protectRoute(person.routeUrl,room);
    }
    if(permanent){person.ready=false;person.retired=true;if(room.game)this.disconnectPlayer(room,person.id);else if(person.id!==0)room.people.delete(person.id);}
    this.event(room,'system',`${person.name} ${permanent?'已离桌':'暂时断线，席位保留30分钟，回来可恢复'}`);
    if(room.game?.phase==='hand_over')this.tryStart(room);
    this.publish(room);
  }
  disconnectPlayer(room,seatId){
    const game=room.game,before=game.phase,from=game.communityCards.length,actor=game.currentPlayerIndex;
    const player=game.players.find(player=>player.id===seatId);
    const wasFolded=player?.folded;
    E.disconnect(game,seatId);
    if(E.betting({phase:before})&&wasFolded===false&&player.folded){
      this.event(room,'departure',`${player.name} 离桌弃牌`,{street:before});
    }
    if(game.phase==='runout_vote'){
      this.prepareVote(room);
      if(game.runoutVote?.eligibleIds.includes(seatId))this.finishVote(room,false,'争池玩家离线，本手发一次牌');
    }else if(E.betting({phase:before})&&['hand_over','tournament_over'].includes(game.phase)){
      this.pace(room,game.showdownOccurred&&game.communityCards.length>from?'runout':null,from,this.timing.action);
      this.recordSettlement(room);
    }else if(E.betting(game)){
      if(game.communityCards.length>from){
        this.pace(room,'street',from,this.timing.street);
        this.event(room,'street',`${PHASE[game.phase]} · ${cardText(game.communityCards)}`);
      }else if(game.currentPlayerIndex!==actor){
        this.pace(room,null,from,Math.max(this.timing.action,room.blockedUntil-Date.now()));
      }
    }
  }
  removeRetiredBots(room,now=Date.now()){
    const g=room.game;
    if(!g||!['hand_over','tournament_over'].includes(g.phase)||now<room.blockedUntil||room.runoutHistory)return false;
    const removed=g.players.filter(p=>p.isAI&&p.removeAfterHand);
    if(!removed.length)return false;
    const ids=new Set(removed.map(p=>p.id)),names=new Map(removed.map(p=>[p.id,p.name]));
    const dealer=g.players[g.dealerIndex];
    const survivingBeforeDealer=g.players.slice(0,Math.max(0,g.dealerIndex)).filter(p=>!ids.has(p.id)).length;
    g.players=g.players.filter(p=>!ids.has(p.id));
    g.dealerIndex=ids.has(dealer?.id)?survivingBeforeDealer-1:g.players.indexOf(dealer);
    for(const p of removed)g.initialTotal-=p.chips-p.bankDebt;
    for(const pot of g.pots)for(const award of [...pot.awards,...(pot.boards||[]).flatMap(board=>board.awards)]){
      if(ids.has(award.seatId))award.name=names.get(award.seatId);
    }
    if(g.actionOrder)for(const key of ['preflop','postflop'])g.actionOrder[key]=g.actionOrder[key].filter(id=>!ids.has(id));
    g.bankLog=g.bankLog.filter(entry=>!ids.has(entry.seatId));
    g.revision++;
    return true;
  }
  closeRoom(code,message='房间已结束'){
    const room=this.games.get(code);if(!room)return;
    const match=this.stats?.matches.get(room.leagueMatch?.id);
    if(match&&['waiting','running'].includes(match.status))this.stats.save({...match,status:'interrupted',endedAt:Date.now()});
    this.games.delete(code);const clients=this.connections.get(code);this.connections.delete(code);
    for(const ws of clients?.values()||[]){send(ws,{type:'roomClosed',fatal:true,message});ws.close(1000,'Room closed');}
  }
  expireReconnectGrace(room,now){
    const expired=[...room.people.values()].filter(person=>person.reconnectUntil&&person.reconnectUntil<=now);
    if(!expired.length)return;
    const ids=new Set(expired.map(person=>person.id));
    for(const person of expired){person.reconnectUntil=0;person.ready=false;}
    const game=room.game;
    if(game){
      game.nextHandReady=game.nextHandReady.filter(id=>!ids.has(id));
      if(game.phase==='runout_vote'&&game.runoutVote.eligibleIds.some(id=>ids.has(id)&&!game.runoutVote.yesIds.includes(id))){
        this.finishVote(room,false,'等待争池玩家重连超时，本手发一次牌');
      }
      if(game.phase==='hand_over')this.tryStart(room);
    }
    this.publish(room);
  }
protectRoute(url,onlyRoom){
    const now=Date.now();
    for(const room of this.games.values()){
      if((onlyRoom&&room!==onlyRoom)||!room.game||room.game.phase==='tournament_over'||room.paused)continue;
      const affected=[...room.people.values()].filter(p=>p.routeUrl===url&&!p.retired&&
        (p.connected||p.offlineAt>now-25000));
      if(!affected.length)continue;
      const hold=room.networkHold??={at:now,waiting:new Set(),resumeAt:0};
      for(const p of affected)hold.waiting.add(p.id);
      hold.resumeAt=0;
      this.publish(room);
    }
  }
  checkHold(room,now){
    const hold=room.networkHold;
    if(!hold)return false;
    if(!hold.resumeAt&&(!hold.waiting.size||now-hold.at>=45000)){
      hold.resumeAt=now+3000;
      this.publish(room);
    }
    if(!hold.resumeAt||now<hold.resumeAt)return true;
    const delay=now-hold.at,g=room.game;
    for(const field of ['deadline','blockedUntil','aiDue'])if(room[field])room[field]+=delay;
    if(room.presentation){room.presentation.startedAt+=delay;room.presentation.until+=delay;}
    if(room.runoutHistory)room.runoutHistory.startedAt+=delay;
    if(g?.runoutVote)g.runoutVote.expiresAt+=delay;
    for(const r of g?.peekRequests||[])if(r.status==='pending')r.expiresAt+=delay;
    for(const p of room.people.values())if(!p.connected){
      if(p.reconnectUntil)p.reconnectUntil+=now-Math.max(hold.at,p.offlineAt);
      if(p.offlineAt)p.offlineAt+=now-Math.max(hold.at,p.offlineAt);
    }
    delete room.networkHold;
    this.tryStart(room);this.publish(room);
    return true;
  }
  tick(){
    const now=Date.now();
    for(const room of this.games.values()){
      try{
        const g=room.game;
        if(this.checkHold(room,now))continue;
        this.expireReconnectGrace(room,now);
        let expired=false;for(const r of g?.peekRequests||[])if(r.status==='pending'&&now>=r.expiresAt){r.status='expired';expired=true;}if(expired)this.publish(room);
        for(const p of room.people.values())if(!p.connected&&!p.retired&&p.offlineAt&&now-p.offlineAt>this.timing.reserve){p.retired=true;if(g)this.disconnectPlayer(room,p.id);this.publish(room);}
        if(![...room.people.values()].some(p=>p.connected)&&now-room.lastActivity>this.timing.reserve){this.closeRoom(room.code,'房间长时间无人在线，已结束');continue;}
        if(!g||room.paused)continue;
        if(g.phase==='tournament_over'&&room.statistics&&!room.reportId&&now>=room.blockedUntil&&now>=(room.reportRetryAt||0))this.publish(room);
        if(room.presentation&&now>=room.blockedUntil){room.presentation=null;this.revealRunoutHistory(room,now);this.tryStart(room);this.publish(room);}
        if(this.removeRetiredBots(room,now)){this.tryStart(room);this.publish(room);}
        if(room.presentation?.timeline&&now<room.blockedUntil){const key=JSON.stringify(RunoutTimeline.frame(room.presentation.timeline,now-room.presentation.startedAt).counts);if(key!==room.presentation.frameKey){room.presentation.frameKey=key;this.publish(room);}}
        if(g.phase==='runout_vote'){this.prepareVote(room);if(g.runoutVote&&now>=g.runoutVote.expiresAt)this.finishVote(room,false,'协商超时，本手发一次牌');this.check(room);if(g.phase!=='runout_vote')this.publish(room);continue;}
        if(now<room.blockedUntil)continue;
        if(!E.betting(g))continue;
        let actor=g.players[g.currentPlayerIndex];
        if(!actor||!actor.isActive||actor.folded||actor.allIn){
          const beforeCards=g.communityCards.length;E.advance(g);g.revision++;this.event(room,'system','系统已自动校正行动顺序');
          this.pace(room,g.communityCards.length>beforeCards?'runout':null,beforeCards,this.timing.action);
          if(g.phase==='runout_vote')this.prepareVote(room);else if(['hand_over','tournament_over'].includes(g.phase))this.recordSettlement(room);
          this.check(room);this.publish(room);continue;
        }
        if(actor.isAI&&now>=room.aiDue){
          const fallback={action:g.currentBet===actor.currentBet?'check':'fold'};let decision;
          try{decision=PokerAI.decide(PokerAI.observe(g,actor.id,room.history));}catch(error){console.error('AI decision fallback:',error.message);decision=fallback;}
          const result=this.act(room,actor.id,decision.action,decision.amount);if(!result.ok)this.act(room,actor.id,fallback.action);
          this.check(room);this.publish(room);
        }else if(!actor.isAI&&now>=this.turnDeadline(room)){this.act(room,actor.id,g.currentBet===actor.currentBet?'check':'fold',undefined,undefined,true);this.check(room);this.publish(room);}
      }catch(error){room.paused=true;this.event(room,'system','异常检测已暂停牌局以保护筹码，请联系房主检查。');this.publish(room);console.error('Room watchdog:',error.message);}
    }
  }
  dispose(){clearInterval(this.timer);for(const code of [...this.games.keys()])this.closeRoom(code);}
}
require('./room-extras')(RoomManager);
module.exports={RoomManager,DEFAULT_TIMING};
