const fs=require('node:fs');
const path=require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

// Use an explicit executable path; never invoke a shell to search or launch it.
function findCloudflared({directory=__dirname,platform=process.platform,env=process.env,isFile=file=>{try{return fs.statSync(file).isFile();}catch(_){return false;}}}={}){
  const paths=platform==='win32'?path.win32:path.posix,name=platform==='win32'?'cloudflared.exe':'cloudflared';
  const clean=value=>String(value||'').trim().replace(/^"(.*)"$/,'$1');
  const candidates=[];
  if(clean(env.CLOUDFLARED_PATH))candidates.push(paths.resolve(directory,clean(env.CLOUDFLARED_PATH)));
  candidates.push(paths.join(directory,name));
  for(const entry of String(env.PATH||env.Path||'').split(platform==='win32'?';':':'))if(clean(entry))candidates.push(paths.join(clean(entry),name));
  if(platform!=='win32')candidates.push('/tmp/cloudflared');
  return candidates.find(isFile)||null;
}
function startQuickTunnel(executable, port, {
  protocol = process.env.CLOUDFLARED_PROTOCOL,
  spawnProcess = spawn,
  startupTimeout = 35000,
  retryDelays = [2000, 5000],
  onReady = url => console.log(url),
  log = console.log,
} = {}) {
  const transport = protocol === 'quic' || protocol === 'auto' ? protocol : 'http2';
  const args = ['tunnel', '--protocol', transport, '--url', `http://127.0.0.1:${port}`];
  const rateLimitDelays = [60000, 120000];
  let child;
  let startupTimer;
  let retryTimer;
  let retries = 0;
  let stopped = false;

  function launch() {
    const current = spawnProcess(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child = current;
    let publicUrl;
    let edgeRegistered = false;
    let readySince;
    let timedOut = false;
    let launchError;
    let rateLimited = false;
    const diagnostics = [];

    function readLine(line) {
      const url = line.match(/(?:^|\s)\|\s+(https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com)\s+\|\s*$/i);
      if (url) publicUrl = url[1];
      if (/\bRegistered tunnel connection\b/i.test(line)) edgeRegistered = true;
      if (/quick tunnel provisioning failed with status 429\b/i.test(line) ||
          /failed to request quick tunnel.*\b429\b/i.test(line)) rateLimited = true;
      if (/\b(?:ERR|ERROR|FATAL|FTL)\b|^\s*(?:error:|failed to |quick tunnel provisioning failed|incorrect usage:)/i.test(line)) {
        diagnostics.push(line.trim().replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[已隐藏]@').slice(0, 600));
        if (diagnostics.length > 3) diagnostics.shift();
      }
      if (!stopped && !timedOut && publicUrl && edgeRegistered && readySince === undefined) {
        clearTimeout(startupTimer);
        readySince = Date.now();
        onReady(publicUrl);
      }
    }

    for (const input of [current.stdout, current.stderr]) {
      createInterface({ input, crlfDelay: Infinity }).on('line', readLine);
    }
    current.on('error', error => { launchError = error; });
    startupTimer = setTimeout(() => {
      timedOut = true;
      current.kill();
    }, startupTimeout);

    current.once('close', (code, signal) => {
      clearTimeout(startupTimer);
      child = null;
      if (stopped) return;

      if (launchError) {
        log(`  公网隧道程序无法运行：${launchError.message}。请检查程序路径和运行权限，本地及同 WiFi 访问仍可使用。`);
        return;
      }
      let reason = `进程退出（${signal || code}）`;
      if (timedOut) reason = '等待连接 Cloudflare 超时';
      if (rateLimited) reason = 'Cloudflare 临时地址申请被限流（HTTP 429）';
      log(readySince === undefined ? `  公网隧道未能建立：${reason}。` : `  公网隧道已中断：${reason}。旧公网地址已失效。`);
      for (const line of diagnostics) log('  cloudflared: ' + line);

      if (readySince !== undefined && Date.now() - readySince >= 30000) retries = 0;
      const delay = retryDelays[retries];
      if (delay === undefined) {
        log('  公网隧道自动重试已用完，本地及同 WiFi 访问仍可使用。');
        return;
      }
      const retryDelay = rateLimited ? Math.max(delay, rateLimitDelays[retries] ?? rateLimitDelays.at(-1)) : delay;
      retries += 1;
      log(`  ${retryDelay / 1000} 秒后重试公网隧道（${retries}/${retryDelays.length}）。`);
      retryTimer = setTimeout(launch, retryDelay);
    });
  }

  launch();
  return () => {
    stopped = true;
    clearTimeout(startupTimer);
    clearTimeout(retryTimer);
    if (child) child.kill();
  };
}

module.exports={findCloudflared,startQuickTunnel};
