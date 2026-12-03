const {test}=require('node:test');
const assert=require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const {findCloudflared,startQuickTunnel}=require('../tunnel');
test('tunnel executable prefers configured path, then the actual server folder, then PATH',()=>{
  const directory='E:\\bluff',env={CLOUDFLARED_PATH:'"D:\\Tunnel Tools\\cloudflared.exe"',PATH:'C:\\Windows;"C:\\Program Files\\cloudflared"'};
  const files=new Set(['D:\\Tunnel Tools\\cloudflared.exe','E:\\bluff\\cloudflared.exe','C:\\Program Files\\cloudflared\\cloudflared.exe']);
  const find=()=>findCloudflared({directory,platform:'win32',env,isFile:file=>files.has(file)});
  assert.equal(find(),'D:\\Tunnel Tools\\cloudflared.exe');files.delete(find());assert.equal(find(),'E:\\bluff\\cloudflared.exe');files.delete(find());assert.equal(find(),'C:\\Program Files\\cloudflared\\cloudflared.exe');
});
test('missing tool returns null and does not depend on an old checkout or current directory',()=>{
  assert.equal(findCloudflared({directory:'E:\\bluff',platform:'win32',env:{PATH:''},isFile:file=>file==='E:\\update\\cloudflared.exe'}),null);
});
test('Unix finds installed executables and retains the legacy temporary location',()=>{
  const find=files=>findCloudflared({directory:'/srv/bluff',platform:'linux',env:{PATH:'/usr/bin:/usr/local/bin'},isFile:file=>files.includes(file)});
  assert.equal(find(['/usr/local/bin/cloudflared']),'/usr/local/bin/cloudflared');assert.equal(find(['/tmp/cloudflared']),'/tmp/cloudflared');
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.finish = (code, signal = null) => {
    child.stdout.end();
    child.stderr.end();
    child.emit('close', code, signal);
  };
  child.kill = () => child.finish(null, 'SIGTERM');
  return child;
}

test('shares the assigned URL only after the edge connection registers', t => {
  const child = fakeChild();
  const urls = [];
  const stop = startQuickTunnel('cloudflared', 3100, {
    protocol: 'http2',
    spawnProcess: (file, args) => {
      assert.equal(file, 'cloudflared');
      assert.deepEqual(args, ['tunnel', '--protocol', 'http2', '--url', 'http://127.0.0.1:3100']);
      return child;
    },
    onReady: url => urls.push(url),
  });
  t.after(stop);
  child.stderr.write('ERR Post "https://api.trycloudflare.com/tunnel": timeout\r\n');
  child.stderr.write('2026-12-03T11:48:51Z INF |  https://sample-');
  child.stderr.write('table.trycloudflare.com  |\r\n');
  assert.deepEqual(urls, []);
  child.stderr.write('INF Registered tunnel connection protocol=http2\r\n');
  child.stderr.write('INF Registered tunnel connection protocol=http2\r\n');
  assert.deepEqual(urls, ['https://sample-table.trycloudflare.com']);
});

test('retries Quick Tunnel errors without restarting the origin and stops at the retry limit', { timeout: 2000 }, async t => {
  const children = [];
  const logs = [];
  const exhausted = Promise.withResolvers();
  const stop = startQuickTunnel('cloudflared', 3100, {
    protocol: '',
    retryDelays: [0, 0],
    spawnProcess: (file, args) => {
      assert.equal(args[2], 'http2');
      const child = fakeChild();
      children.push(child);
      setImmediate(() => {
        child.stderr.write('ERR failed to request quick tunnel: 503 Service Unavailable\n');
        child.finish(1);
      });
      return child;
    },
    onReady: () => assert.fail('a failed tunnel cannot be advertised'),
    log: line => {
      logs.push(line);
      if (line.includes('自动重试已用完')) exhausted.resolve();
    },
  });
  t.after(stop);
  await exhausted.promise;
  assert.equal(children.length, 3);
  assert.match(logs.join('\n'), /cloudflared: ERR failed to request quick tunnel: 503/);
  assert.match(logs.at(-1), /本地及同 WiFi 访问仍可使用/);
});

test('terminates a connector whose assigned URL never registers and retries until a new URL is ready', { timeout: 2000 }, async t => {
  const ready = Promise.withResolvers();
  const children = [];
  const logs = [];
  const stop = startQuickTunnel('cloudflared', 3100, {
    startupTimeout: 30,
    retryDelays: [0],
    spawnProcess: () => {
      const child = fakeChild();
      children.push(child);
      child.once('close', () => { child.closed = true; });
      if (children.length === 1) {
        setImmediate(() => child.stdout.write('| https://old-table.trycloudflare.com |\n'));
      } else {
        setImmediate(() => {
          child.stderr.write('INF Registered tunnel connection protocol=http2\n');
          child.stdout.write('| https://new-table.trycloudflare.com |\n');
        });
      }
      return child;
    },
    onReady: ready.resolve,
    log: line => logs.push(line),
  });
  t.after(stop);
  assert.equal(await ready.promise, 'https://new-table.trycloudflare.com');
  assert.match(logs.join('\n'), /等待连接 Cloudflare 超时/);
  assert.equal(children.length, 2);
  assert.equal(children[0].closed, true);
  stop();
  assert.equal(children[1].closed, true);
});

test('backs off for 60 and 120 seconds on the plain-text provisioning 429 from cloudflared', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const logs = [];
  const children = [];
  const stop = startQuickTunnel('cloudflared', 3100, {
    spawnProcess: () => {
      const child = fakeChild();
      children.push(child);
      return child;
    },
    log: line => logs.push(line),
  });
  t.after(stop);
  function rejectProvisioning(child) {
    child.stderr.write('quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed\n');
    child.finish(1);
  }

  rejectProvisioning(children[0]);
  assert.match(logs.join('\n'), /临时地址申请被限流（HTTP 429）[\s\S]*Tunnelstore request failed/);
  t.mock.timers.tick(59999);
  assert.equal(children.length, 1);
  t.mock.timers.tick(1);
  rejectProvisioning(children[1]);
  t.mock.timers.tick(119999);
  assert.equal(children.length, 2);
  t.mock.timers.tick(1);
  rejectProvisioning(children[2]);
  assert.match(logs.at(-1), /自动重试已用完/);
  t.mock.timers.tick(120000);
  assert.equal(children.length, 3);
});
