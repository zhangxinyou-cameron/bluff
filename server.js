const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { once } = require('node:events');
const { gzip } = require('node:zlib');
const { promisify } = require('node:util');
const { setImmediate: yieldToTable } = require('node:timers/promises');
const { createHash } = require('node:crypto');
const { WebSocketServer } = require('ws');
const { AccessControl, promptStartupPassword } = require('./access');
const { RoomManager } = require('./room-manager');
const { findCloudflared } = require('./tunnel');
const { Accounts, profile } = require('./accounts');
const { MatchStats } = require('./match-stats');
const { Leagues } = require('./leagues');
const { HandCollections } = require('./hand-collections');
const { identityHttp, json } = require('./identity-http');
const { SkinShop } = require('./skin-shop');
const { readRecords, writeRecord } = require('./local-store');

const PORT = 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.json': 'application/json; charset=utf-8'
};

const access = new AccessControl();
let accounts, stats, leagues, collections;
const publicRoot = path.resolve(__dirname, 'public');
const compress = promisify(gzip);
const compressedAssets = new Map();
const versionedExtensions = new Set(['.css', '.js', '.svg', '.png', '.jpg', '.mp3', '.wav']);
const tableBundles = new Map([
  ['table-bundle.css', ['styles.css', 'table-layout.css', 'social.css']],
  ['table-bundle.js', ['poker-engine.js', 'avatars.js', 'table-page.js', 'session-client.js', 'table-ui.js', 'audio.js', 'salon-art.js', 'salon-preview.js', 'salon-looks.js', 'salon-gl.js', 'salon.js']],
]);
const bundleContents = new Map();
let assetVersion;

function canVersion(relative) {
  return versionedExtensions.has(path.extname(relative)) &&
    !relative.split(path.sep).includes('packs') && !relative.endsWith('-jazz.wav');
}

function releaseAssetVersion() {
  if (assetVersion) return assetVersion;
  const hash = createHash('sha256');
  hash.update(JSON.stringify([...tableBundles]));
  const files = fs.readdirSync(publicRoot, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(publicRoot, path.join(entry.parentPath, entry.name)))
    .filter(canVersion).sort();
  for (const file of files) {
    hash.update(file.replaceAll(path.sep, '/')).update('\0').update(fs.readFileSync(path.join(publicRoot, file)));
  }
  assetVersion = hash.digest('hex').slice(0, 16);
  return assetVersion;
}

function pageHTML(source, req, filePath) {
  const version = releaseAssetVersion();
  const session = ['index.html', 'club.html'].includes(path.basename(filePath)) && accounts?.session(req, access.token(req));
  const record = session && accounts.byUid.get(session.uid);
  const boot = { assetVersion: version };
  if(record && path.basename(filePath)==='index.html')boot.shop=stats.shop.boot(record.uid);
  if (record) boot.identity = { profile: profile(record), account: record.number, leagues: !!leagues };
  const config = JSON.stringify(boot).replaceAll('<', '\\u003c');
  return source.replace(/\b(src|href)="(\/[^"?#]+\.(?:css|js))"/g, (_, key, url) => `${key}="${url}?v=${version}"`)
    .replace('</head>', `<script>window.RiverBoot=${config};</script>\n</head>`);
}

function byteRange(value, size) {
  const match = value.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || !size || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && start <= end && start < size ? { start, end } : null;
}

async function serveAsset(req, res, filePath) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }).end();
    return;
  }
  const extension = path.extname(filePath);
  const text = ['.css', '.js', '.html', '.json', '.svg'].includes(extension);
  const acceptsGzip = req.headers['accept-encoding']?.split(',').some(value => {
    const [name, quality] = value.trim().toLowerCase().split(/\s*;\s*/);
    return name === 'gzip' && (quality === undefined || quality.startsWith('q=') && Number(quality.slice(2)) > 0);
  });
  const encoded = text && acceptsGzip;
  const relative = path.relative(publicRoot, filePath);
  const requestedVersion = new URLSearchParams(req.url.split('?')[1]).get('v');
  const versioned = requestedVersion && canVersion(relative) && requestedVersion === releaseAssetVersion();
  const cacheControl = versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache';
  if (tableBundles.has(relative)) {
    const key = relative + (encoded ? '.gz' : '');
    if (!bundleContents.has(key)) {
      const separator = extension === '.js' ? '\n;\n' : '\n';
      const pending = Promise.all(tableBundles.get(relative).map(name => fs.promises.readFile(path.join(publicRoot, name), 'utf8')))
        .then(parts => Buffer.from(parts.join(separator))).then(body => encoded ? compress(body) : body);
      bundleContents.set(key, pending);
      pending.catch(() => bundleContents.delete(key));
    }
    const body = await bundleContents.get(key);
    const headers = { 'Content-Type': MIME[extension], 'Cache-Control': cacheControl, Vary: 'Accept-Encoding', 'Content-Length': body.length };
    if (encoded) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  const stat = await fs.promises.stat(filePath);
  if (!stat.isFile()) { res.writeHead(404, { 'Cache-Control': 'no-store' }).end('Not found'); return; }
  if (extension === '.html') {
    const html = Buffer.from(pageHTML(await fs.promises.readFile(filePath, 'utf8'), req, filePath));
    const body = encoded ? await compress(html) : html;
    const headers = { 'Content-Type': MIME[extension], 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', 'Content-Length': body.length };
    if (encoded) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  const stamp = `${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}`;
  const etag = `"${stamp}${encoded ? '-gzip' : ''}"`;
  const headers = { 'Content-Type': MIME[extension] || 'application/octet-stream',
    'Cache-Control': cacheControl, ETag: etag };
  if (text) headers.Vary = 'Accept-Encoding';
  if (req.headers['if-none-match']?.split(',').some(tag => ['*', etag, 'W/' + etag].includes(tag.trim()))) {
    res.writeHead(304, headers).end();
    return;
  }
  if (encoded) {
    let cached = compressedAssets.get(filePath);
    if (cached?.stamp !== stamp) {
      cached = { stamp, body: fs.promises.readFile(filePath).then(bytes => compress(bytes)) };
      compressedAssets.set(filePath, cached);
      cached.body.catch(() => { if (compressedAssets.get(filePath) === cached) compressedAssets.delete(filePath); });
    }
    const body = await cached.body;
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  const streaming = extension === '.mp3';
  const requestedRange = streaming && req.headers.range && (!req.headers['if-range'] || req.headers['if-range'] === etag);
  const range = requestedRange ? byteRange(req.headers.range, stat.size) : null;
  if (streaming) headers['Accept-Ranges'] = 'bytes';
  if (requestedRange && !range) {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` }).end();
    return;
  }
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`;
  headers['Content-Length'] = range ? range.end - range.start + 1 : stat.size;
  if (req.method === 'HEAD') {
    res.writeHead(range ? 206 : 200, headers).end();
    return;
  }
  const stream = fs.createReadStream(filePath, range || undefined);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(404, { 'Cache-Control': 'no-store' }).end('Not found');
    else res.destroy();
  });
  res.on('close', () => stream.destroy());
  stream.once('open', () => {
    res.writeHead(range ? 206 : 200, headers);
    stream.pipe(res);
  });
}

const historyTime = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

async function serveHistory(req, res) {
  if (req.method !== 'GET') return json(res, { message: '请求方式无效' }, 405);
  const gateKey = access.token(req);
  const session = accounts?.session(req, gateKey);
  if (accounts && !session) return json(res, { message: '请先登录个人账号' }, 401);
  const query = new URL(req.url, 'http://localhost').searchParams;
  const code = query.get('room');
  const room = roomManager.games.get(code);
  // A room number alone is not a ticket. Require a live seat in this same login session.
  const seat = [...(rooms.get(code)?.values() || [])].find(ws => ws.readyState === 1 &&
    !ws.superseded && !ws.accountRevoked && ws.accessKey === gateKey && ws.accountToken === session?.token);
  if (!room || !seat) return json(res, { message: '请先重新连接牌桌' }, 403);
  if (query.get('export') !== '1') {
    const before = Number(query.get('before')), filter = query.get('filter');
    if (!Number.isSafeInteger(before) || before < 1 || before > room.history.length + 1 ||
        !['chat', 'game', 'all'].includes(filter)) return json(res, { message: '记录范围无效' }, 400);
    return json(res, { events: roomManager.earlierEvents(room, seat.uid, before, filter) });
  }
  // Only the append-only public log is exportable. Freeze its end before yielding to gameplay.
  roomManager.revealRunoutHistory(room);
  const count = room.history.length, lines = [];
  for (let i = 0; i < count; i++) {
    if (i && i % 256 === 0) {
      await yieldToTable();
      if (res.destroyed) return;
    }
    const { time, hand, kind, name, text } = room.history[i];
    const speaker = kind === 'chat' || kind === 'phrase' ? name + '：' : '';
    lines.push(`${historyTime.format(time)} 第${hand}手 ${speaker}${text}`.replace(/[\r\n]+/g, ' '));
  }
  const body = Buffer.from(lines.join('\n'));
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Length': body.length, 'X-History-Bytes': body.length, 'X-History-Count': count });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    if(req.url.startsWith('/_river/')&&await routes.http(req,res))return;
    if (await access.handle(req, res)) return;
  } catch (error) {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('访问验证暂时不可用');
    return;
  }
  try {
    if (req.url.split('?')[0] === '/api/room-history') return await serveHistory(req, res);
    if(accounts&&await identityHttp(req,res,access,accounts,stats,leagues,roomManager,revokeAccounts,collections))return;
  } catch(error) {
    if(!error.status)console.error('Account or league request:',error.message);
    json(res,{message:error.status?error.message:'本地数据暂时无法访问，请稍后再试'},error.status||500);return;
  }
  if(['/api/session','/api/me'].includes(req.url.split('?')[0])) {
    json(res,{authenticated:true,profile:null,leagues:false});return;
  }
  let pathname;
  try { pathname = decodeURIComponent(req.url.split('?')[0]); }
  catch (_) { res.writeHead(400); res.end('Bad request'); return; }
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.resolve(publicRoot, '.' + pathname);
  if (pathname.includes('\\') || !filePath.startsWith(publicRoot + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  try { await serveAsset(req, res, filePath); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') res.writeHead(404, { 'Cache-Control': 'no-store' }).end('Not found');
    else res.writeHead(500, { 'Cache-Control': 'no-store' }).end('Asset unavailable');
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
function revokeAccounts(predicate) {
  if(!accounts)return;
  const tokens=new Set();
  for(const [token,session] of accounts.sessions)if(predicate(token,session)){accounts.sessions.delete(token);tokens.add(token);}
  for(const ws of wss.clients)if(tokens.has(ws.accountToken)){ws.accountRevoked=true;ws.close(4004,'Account ended');}
}
access.onSessionRevoked = key => {
  revokeAccounts((_,session)=>session.gateKey===key);
  for (const ws of wss.clients) if (ws.accessKey === key) ws.close(1008, 'Access ended');
};
const sessionCheck = setInterval(() => {
  for (const ws of wss.clients) {
    if ((access.sessions.get(ws.accessKey) || 0) <= Date.now() ||
        accounts&&(accounts.sessions.get(ws.accountToken)?.expires||0)<=Date.now()) {
      ws.accountRevoked=true;ws.close(4004,'Session expired');
    }
  }
}, 60000);
sessionCheck.unref();
server.on('upgrade', (req, socket, head) => {
  if(routes.upgrade(req,socket,head))return;
  const session=accounts?.session(req,access.token(req));
  if (!access.authenticated(req)||(accounts&&!session)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  // Browsers include Origin on upgrades; reject connections opened by other sites.
  if (req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== req.headers.host) { socket.destroy(); return; } }
    catch (_) { socket.destroy(); return; }
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, session));
});
const rooms = new Map();
const roomManager = new RoomManager(rooms);
const routes=require('./handoff').network({server,wss,manager:roomManager,access,accounts:()=>accounts});
wss.on('connection', (ws, req, session) => {
  ws.accessKey=ws.transfer?.ws.accessKey??access.token(req);ws.roomCode=null;ws.seatId=-1;ws.isAlive=true;
  if(session){ws.uid=session.uid;ws.accountToken=session.token;}
  ws.on('pong',()=>{ws.isAlive=true;});
  ws.on('error',()=>{});
  ws.on('message',(message,isBinary)=>{
    try {
      if(isBinary||ws.accountRevoked)return;
      if((access.sessions.get(ws.accessKey)||0)<=Date.now()||
         accounts&&(accounts.sessions.get(ws.accountToken)?.expires||0)<=Date.now()){ws.close(4004,'Session expired');return;}
      let data;try{data=JSON.parse(message.toString());}catch(_){return;}
      if(!data||typeof data!=='object'||Array.isArray(data))return;
      if(ws.superseded)return;
      if(ws.transfer){
        const t=ws.transfer;
        if(data.type!=='joinRoom'||data.roomCode!==t.code||!routes.current(t)){ws.close(4004);return;}
        data.resumeToken=t.seatToken;delete data.rejoinToken;
        ws.transferredRoom=t.code;ws.transfer=null;
      }
      if(data.type==='pageTicket'){routes.page(ws);return;}
      const joining=data.type==='joinRoom'&&!ws.roomCode;
      if(joining&&ws.transferredRoom&&data.roomCode!==ws.transferredRoom)return;
      roomManager.handle(ws,data);
      if(joining&&ws.roomCode){
        routes.joined(ws,req);
        roomManager.games.get(ws.roomCode).people.get(ws.seatId).routeUrl=ws.routeUrl;
      }
    } catch(error) {console.error('Connection command:',error.message);}
  });
  ws.on('close',()=>{if(!ws.superseded)roomManager.leave(ws);});
});
const heartbeat=setInterval(()=>{
  for(const ws of wss.clients){if(!ws.isAlive){ws.terminate();continue;}ws.isAlive=false;ws.ping();}
},15000);
heartbeat.unref();
wss.on('close',()=>{clearInterval(heartbeat);roomManager.dispose();});

function getLocalIPs() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push({ name, ip: net.address });
      }
    }
  }
  return ips;
}

function configureIdentity(root, enableLeagues=true, skinRoot) {
  accounts=new Accounts(root);
  stats=new MatchStats(root);
  stats.shop=new SkinShop(root,accounts,skinRoot);
  for(const report of stats.matches.values())stats.shop.reconcile(report);
  collections=new HandCollections(root);
  const leagueStore=new Leagues(root,stats,accounts);
  leagues=enableLeagues?leagueStore:null;
  Object.assign(roomManager,{accounts,stats,leagues});
  return {accounts,stats,leagues,collections,shop:stats.shop};
}

async function startServer(port = PORT, dataRoot = path.join(__dirname, 'data'), skinRoot) {
  const localOnly = process.argv.includes('--local');
  try {
    const listening = once(server, 'listening');
    server.listen(port, localOnly ? '127.0.0.1' : '0.0.0.0');
    await listening;
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      throw new Error(`端口 ${port} 已被占用。如果已有 Bluff 启动窗口，可直接使用现有服务；需要重启时，请先关闭旧窗口。若端口由其他程序占用，请先释放端口再重试。`, { cause: error });
    }
    throw error;
  }

  try {
    const password = await promptStartupPassword();
    const configDir = path.join(dataRoot, 'settings');
    const selected = process.argv.find(arg => /^--leagues=(on|off)$/.test(arg));
    const enableLeagues = selected ? selected.endsWith('=on') : (readRecords(configDir)[0]?.leagues ?? true);
    if (selected) writeRecord(configDir, 'server', { leagues: enableLeagues });
    configureIdentity(dataRoot, enableLeagues, skinRoot);
    access.configure(password);
    console.log('  联赛插件：' + (enableLeagues ? '已开启' : '已关闭'));
  } catch (error) {
    server.close();
    throw error;
  }

  port = server.address().port;
  const ips = getLocalIPs();
  console.log('');
  console.log('========================================');
  console.log('  THE RIVER 3D · 德州扑克服务器已启动');
  console.log('========================================');
  console.log('');
  console.log('  你自己访问:  http://' + (localOnly ? '127.0.0.1' : 'localhost') + ':' + port);
  if (localOnly) {
    console.log('  仅本机预览，未开启局域网和公网访问。');
    return;
  }
  console.log('');
  console.log('  同WiFi朋友:');
  if (ips.length === 0) {
    console.log('    (未检测到)');
  } else {
    ips.forEach(n => {
      console.log(`    http://${n.ip}:${port}`);
    });
  }
  console.log('');
  console.log('  正在生成公网地址，请等待...');
  console.log('');

  const relay=require('./routes').startRoutes({port,exe:findCloudflared(),secret:routes.secret,update(info){
    routes.update(info);
    if(info.url!==server.inviteUrl){
      server.inviteUrl=info.url;
      console.log(info.url?'  公网邀请 '+info.url:'  正在检测公网线路，局域网可正常使用');
    }
  }});
  process.once('exit',relay.stop);
  process.once('SIGINT',()=>process.exit());
  server.once('close',relay.stop);
}

if (require.main === module) startServer().catch(error => {
  console.error('服务器未启动：' + error.message);
  process.exitCode = 1;
});
module.exports = { server, wss, access, roomManager, rooms, configureIdentity, getLocalIPs, routes, startServer };
