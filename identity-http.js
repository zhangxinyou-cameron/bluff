const { error, profile } = require('./accounts');
const { readFile } = require('node:fs/promises');
const { loginDestination } = require('./access');
const { scores, title, operationEstimates } = require('./match-stats');
const { FIRST_OPERATION_VERSION, operationRating, rankOperations } = require('./operation-rating');
const { practicalTitle } = require('./rating-titles');
const { playerImage } = require('./player-image');
const { HAND_ID } = require('./hand-collections');
const { coinRewardBB } = require('./league-coins');

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw error(415, '需要 JSON 请求');
  if (req.headers.origin) {
    let host;
    try { host = new URL(req.headers.origin).host; } catch {}
    if (host !== req.headers.host) throw error(403, '请求来源无效');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 4096) throw error(413, '提交内容过长');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
  if (!data || Array.isArray(data) || typeof data !== 'object') throw error(400, '提交内容无效');
  return data;
}

const accountAssets = new Set(['/account.html', '/account-client.js', '/club.css', '/river-theme.css', '/site-theme.css', '/site-theme.js']);

async function identityHttp(req, res, access, accounts, stats, leagues, rooms, revoke, collections) {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  const post = req.method === 'POST';
  const gateKey = access.token(req);
  const session = accounts.session(req, gateKey);
  const uid = session?.uid;
  if (post && ['/api/account/register', '/api/account/login'].includes(pathname)) {
    const data = await readBody(req);
    const record = pathname.endsWith('/register') ? await accounts.register(req, data) : await accounts.login(req, data);
    if (!access.authenticated(req)) throw error(401, '本次访问验证已过期');
    if (session) revoke(token => token === session.token);
    res.setHeader('Set-Cookie', accounts.cookie(req, accounts.issue(record, gateKey)));
    json(res, { profile: profile(record), destination: loginDestination(data.destination) });
    return true;
  }
  if (!uid) {
    if (req.method === 'GET' && accountAssets.has(pathname)) return false;
    if (req.method === 'GET' && ['/', '/index.html', '/club.html', '/hands.html'].includes(pathname)) {
      const destination = loginDestination(req.url);
      const location = destination === '/' ? '/account.html' : '/account.html?next=' + encodeURIComponent(destination);
      res.writeHead(303, { Location: location, 'Cache-Control': 'no-store' });
      res.end();
    } else json(res, { message: '请先登录个人账号' }, 401);
    return true;
  }
  if(pathname==='/api/shop'){
    if(req.method==='GET')json(res,await stats.shop.catalog(uid,url.searchParams.has('refresh')));
    else if(post){
      const data=await readBody(req);
      if(accounts.session(req,access.token(req))?.uid!==uid||!access.authenticated(req))throw error(401,'请重新登录');
      json(res,await stats.shop.change(uid,data));
    }else throw error(405,'请求方式无效');
    return true;
  }
  if(pathname==='/api/skin-preview' && req.method==='GET'){
    const p=url.searchParams;
    const image=await stats.shop.preview(p.get('kind'),p.get('id'),p.get('version'));
    res.writeHead(200,{'Content-Type':'image/webp','Cache-Control':'private, max-age=86400, immutable'});
    res.end(image);
    return true;
  }
  if(pathname==='/api/skin' && req.method==='GET'){
    const p=url.searchParams;
    if(p.get('uid')!==uid)throw error(403,'账号不匹配');
    const skin=await stats.shop.asset(uid,p.get('kind'),p.get('id'),p.get('version'));
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, max-age=31536000, immutable'});
    res.end(JSON.stringify(skin));
    return true;
  }
  if (post && pathname === '/api/account/logout') {
    await readBody(req);
    revoke(token => token === session.token);
    res.setHeader('Set-Cookie', accounts.cookie(req));
    json(res, {});
    return true;
  }
  if (post && pathname === '/api/account/password') {
    await accounts.changePassword(req, uid, await readBody(req));
    revoke((token, value) => value.uid === uid && token !== session.token);
    json(res, {});
    return true;
  }
  if (pathname === '/api/me') {
    const record = accounts.byUid.get(uid);
    const current = post ? accounts.update(uid, await readBody(req)) : profile(record);
    if (post) rooms.updateProfile(uid, current);
    json(res, { profile: current, account: record.number, leagues: !!leagues });
    return true;
  }
  if (pathname === '/api/reports' && req.method === 'GET') {
    const id = url.searchParams.get('id');
    if (id) {
      const report = stats.matches.get(id);
      if (report?.status !== 'completed') throw error(404, '赛报尚未发布');
      if (report.leagueCode) {
        if (leagues) leagues.league(report.leagueCode, uid);
        else if (!report.players.some(player => player.uid === uid)) throw error(404, '赛报不存在');
      } else if (!report.players.some(player => player.uid === uid)) throw error(404, '赛报不存在');
      const { players, ...summary } = report;
      const ratingVersion = report.ratingVersion ?? 1;
      const operations = ratingVersion >= FIRST_OPERATION_VERSION ? new Map(rankOperations(players.map(row => {
        const estimates = operationEstimates(row.metrics, row.values);
        return { uid: row.uid, operationMatches: 1, operationRating: operationRating(row.values, estimates, ratingVersion),
          title: title(row.values, ratingVersion, estimates) };
      })).map(row => [row.uid, row])) : new Map();
      const leagueCoinBB=report.leagueCode&&players.some(p=>p.uid===uid)
        ?coinRewardBB(report.coinVersion):undefined;
      const leagueCoins=leagueCoinBB===undefined?undefined:stats.shop.receipt(uid,report.id).earned;
      json(res, { ...summary, leagueCoins, leagueCoinBB, ratingVersion, players: players.map(({ metrics, imageStats, ...row }) => {
        const image = playerImage(imageStats);
        if (ratingVersion >= FIRST_OPERATION_VERSION) {
          const { operationRating, operationPlace, title: styleTitle } = operations.get(row.uid);
          return { ...row, title: styleTitle, operationRating, operationPlace, image };
        }
        const values = ratingVersion === 1 ? scores(metrics, row.hands, ratingVersion) :
          Object.fromEntries(Object.entries(row.values).map(([key, value]) =>
            [key, { ...value, score: value.score === null ? null : Math.round(value.score) }]));
        return { ...row, values, title: row.title ?? practicalTitle(values), image };
      }) });
    } else {
      const reports = [...stats.matches.values()].filter(report => report.status === 'completed' && report.players.some(row => row.uid === uid))
        .sort((a, b) => b.endedAt - a.endedAt);
      json(res, { incomplete: stats.unreadableCount > 0 || undefined, reports: reports.map(({ id, name, endedAt, leagueCode, hands, voidReason, players }) => {
        const player = players.find(row => row.uid === uid);
        return { id, name, endedAt, leagueCode, hands, voidReason, profit: player.profit, bb: player.bb, playerHands: player.hands };
      }) });
    }
    return true;
  }
  if (pathname === '/api/hand-collections') {
    if (req.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id !== null && !HAND_ID.test(id)) throw error(404, '收藏不存在');
      json(res, id ? collections.detail(uid, id) : collections.list(uid, url.searchParams));
    } else if (post) {
      const { action, id, room, note } = await readBody(req);
      if (!accounts.session(req, access.token(req)) || !access.authenticated(req)) throw error(401, '请重新登录后操作');
      if (typeof id !== 'string' || !HAND_ID.test(id)) throw error(400, '手牌编号无效');
      if (action === 'save') collections.save(uid, id, rooms.games.get(room));
      else if (action === 'delete') collections.delete(uid, id);
      else if (action === 'note') { json(res, { note: collections.note(uid, id, note) }); return true; }
      else throw error(400, '未知收藏操作');
      json(res, {});
    } else json(res, { message: '请求方式无效' }, 405);
    return true;
  }
  if (pathname === '/api/team-flags' && req.method === 'GET') {
    const flag = leagues?.flagImage(url.searchParams.get('id'));
    if (!flag) throw error(404, '队旗图片不存在');
    const data = await readFile(flag.file).catch(cause => {
      if (cause.code === 'ENOENT') throw error(404, '队旗图片不存在');
      throw cause;
    });
    res.writeHead(200, { 'Content-Type': flag.type, 'Cache-Control': 'no-store' });
    res.end(data);
    return true;
  }
  if (pathname === '/api/league') {
    if (!leagues) throw error(404, '联赛插件未开启');
    if (post) {
      const data = await readBody(req);
      const result = leagues.command(uid, data, code => rooms.games.has(code));
      if (result.matchId) rooms.openLeagueRoom(stats.matches.get(result.matchId));
      if (result.closeCode) rooms.closeRoom(result.closeCode, '比赛已中止');
      if (result.deleted) {
        for (const room of rooms.games.values()) {
          if (room.leagueMatch?.leagueCode === data.code) rooms.closeRoom(room.code, '该联赛档案已删除');
        }
      }
      json(res, result);
    } else if (url.searchParams.has('match')) {
      const table = leagues.matchView(url.searchParams.get('match'), uid);
      json(res, { ...table, profile: profile(accounts.byUid.get(uid)), leagues: true });
    } else if (url.searchParams.has('code')) {
      const league = leagues.league(url.searchParams.get('code'), uid);
      json(res, leagues.detail(league, uid, code => rooms.games.get(code), url.searchParams.get('since')));
    }
    else json(res, { leagues: leagues.list(uid) });
    return true;
  }
  return false;
}

module.exports = { identityHttp, json };
