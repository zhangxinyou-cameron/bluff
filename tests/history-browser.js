const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { server, wss, access, configureIdentity, roomManager } = require('../server');
const { passwordRecord } = require('../access');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bluff-history-'));
  const password = 'history-browser-only';
  const errors = [];
  let browser;
  try {
    await fs.mkdir(path.join(root, 'matches'));
    await fs.writeFile(path.join(root, 'matches', 'broken.json'), '{');
    const { collections } = configureIdentity(root);
    access.configure(await passwordRecord(password));
    roomManager.configureTimings({ deal: 20, action: 10, street: 10, runout: 25 });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
    async function open(number) {
      const context = await browser.newContext({ viewport: { width: 320, height: 568 } });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => errors.push(error.message));
      await page.request.post(base + '/auth/login', { form: { password } });
      const response = await page.request.post(base + '/api/account/register', {
        data: { number, password: '1', confirmation: '1' },
      });
      assert.equal(response.status(), 200);
      return { page, uid: (await response.json()).profile.uid };
    }
    const { page: host } = await open('101');
    const { page: guest } = await open('102');
    const { page: outsider, uid } = await open('103');
    const idle = page => page.waitForFunction(() => wsConnected && !RiverSession.getDiagnostics().pending);
    await host.goto(base);
    await host.locator('#createBtn').click();
    await idle(host);
    const code = await host.evaluate(() => roomCode);
    const room = roomManager.games.get(code);
    const endpoint = base + '/api/room-history?room=' + code;
    assert.equal((await fetch(endpoint + '&export=1')).status, 401);
    assert.equal((await outsider.request.get(endpoint + '&export=1')).status(), 403);
    assert.equal((await outsider.request.get(endpoint + '&before=1&filter=all')).status(), 403);
    assert.equal((await host.request.get(endpoint + '&before=-1&filter=chat')).status(), 400);
    while (room.history.length < 2502) {
      const id = room.history.length + 1;
      roomManager.event(room, id < 2200 && id % 4 === 0 ? 'system' : 'chat', '测试记录 ' + id, { name: '测试' });
    }
    const pages = [], snapshots = [];
    let downloads = 0;
    guest.on('download', () => downloads++);
    guest.on('request', req => { if (req.url().startsWith(endpoint)) pages.push(req.url()); });
    guest.on('websocket', socket => {
      socket.on('framesent', frame => {
        if (JSON.parse(frame.payload).type === 'history') pages.push('legacy');
      });
      socket.on('framereceived', frame => {
        const packet = JSON.parse(frame.payload);
        if (packet.type === 'snapshot') snapshots.push(packet);
      });
    });
    await guest.goto(base + '/#room=' + code);
    await idle(guest);
    const rows = guest.locator('#chatBox .history-event');
    const ids = () => rows.evaluateAll(nodes => nodes.map(node => Number(node.dataset.event)));
    const filter = guest.locator('#historyFilter');
    const older = guest.locator('#loadEarlierBtn');
    assert.equal(await filter.inputValue(), 'chat');
    assert.equal(snapshots[0].events.length, 100);
    assert.equal(snapshots[0].lastEventId, 2503);
    assert.deepEqual(pages, []);
    const save = async () => {
      const [download] = await Promise.all([guest.waitForEvent('download'), guest.locator('#exportHistoryBtn').click()]);
      return (await fs.readFile(await download.path(), 'utf8')).split('\n');
    };
    const lines = await save();
    assert.equal(lines.length, 2503);
    assert.ok(lines.every((line, index) => line.endsWith(room.history[index].text)));
    assert.equal(pages.length, 1);
    assert.equal(await rows.count(), 99);
    assert.ok(await guest.locator('#chatBox').evaluate(box => box.scrollHeight - box.clientHeight - box.scrollTop < 3));

    // Hold one old page in flight. Live chat must arrive first, with no holes or duplicate rows.
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    await guest.route('**/api/room-history?*before=*', async route => { await hold; await route.continue(); }, { times: 1 });
    await older.click();
    assert.equal(await older.isDisabled(), true);
    roomManager.event(room, 'chat', '同步期间的新消息', { name: '房主' });
    roomManager.publish(room);
    await rows.last().filter({ hasText: '同步期间的新消息' }).waitFor();
    release();
    await guest.waitForFunction(() => !document.querySelector('#loadEarlierBtn').disabled);
    const expected = room.history.filter(event => event.kind === 'chat').slice(-200).map(event => event.id);
    assert.deepEqual(await ids(), expected);
    await filter.selectOption('game');
    await older.click();
    await guest.waitForFunction(() => document.querySelectorAll('#chatBox .history-event').length === 101);
    assert.deepEqual(await ids(), room.history.filter(event => event.kind === 'system').slice(-101).map(event => event.id));
    await filter.selectOption('all');
    assert.deepEqual(await ids(), room.history.slice(-100).map(event => event.id));
    await guest.route('**/api/room-history?*export=1', route => route.fulfill({
      status: 200, headers: { 'X-History-Bytes': '5000' }, body: 'short response',
    }), { times: 1 });
    await guest.locator('#exportHistoryBtn').click();
    await guest.locator('#tableFeedback').filter({ hasText: '未能取得完整记录' }).waitFor();
    assert.equal(downloads, 1);
    assert.equal((await save()).length, 2504);
    await filter.selectOption('game');
    await guest.locator('#readyBtn').click();
    await idle(guest);
    await host.locator('#startBtn').click();
    await guest.waitForFunction(() => clientGameState?.handNumber === 1 && RiverSession.getDiagnostics().serverNow >= RiverSession.getDiagnostics().interactiveAt);
    assert.equal(await filter.inputValue(), 'game');
    const actor = room.game.players[room.game.currentPlayerIndex];
    assert.ok(roomManager.act(room, actor.id, 'fold').ok);
    const hand = room.history.at(-1).handId;
    assert.ok(hand);
    for (let i = 0; i < 150; i++) roomManager.event(room, 'chat', '复盘 ' + i, { name: '测试' });
    roomManager.publish(room);
    await guest.locator('.result-favorite button').waitFor();
    await guest.reload();
    await idle(guest);
    assert.equal(await filter.inputValue(), 'game');
    await guest.locator('.result-favorite button').waitFor();
    assert.equal(await guest.locator('#chatBox [data-favorite-hand]').count(), 0);
    await older.click();
    await guest.locator('#chatBox [data-favorite-hand="' + hand + '"]').click();
    await guest.locator('.result-favorite button').filter({ hasText: '已收藏' }).waitFor();
    for (const page of [host, guest]) {
      await page.locator('#nextHandBtn').click();
      await idle(page);
    }
    await guest.waitForFunction(() => clientGameState?.handNumber === 2);
    assert.equal(await filter.inputValue(), 'game');
    if (room.game.players[room.game.currentPlayerIndex].id === 0) {
      await host.locator('.action-call, .action-check').first().click();
    }
    await guest.locator('#actionPanel button').first().waitFor();
    await guest.waitForFunction(() => ['actionPanel', 'chatInput', 'winRateText'].every(id => {
      const r = document.getElementById(id).getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.height > 0;
    }));
    await guest.locator('#awayBtn').click();
    await guest.locator('#createBtn').click();
    await idle(guest);
    assert.notEqual(await guest.evaluate(() => roomCode), code);
    assert.equal(await filter.inputValue(), 'chat');
    assert.equal((await guest.request.get(endpoint + '&export=1')).status(), 403);

    await fs.mkdir(path.join(collections.root, uid), { recursive: true });
    await fs.writeFile(path.join(collections.root, uid, 'broken.json'), 'null');
    await outsider.goto(base + '/hands.html');
    await outsider.locator('#handsStatus').filter({ hasText: '部分收藏暂时无法载入' }).waitFor();
    await outsider.goto(base + '/club.html?profile');
    await outsider.getByText(/有赛报未能载入/).waitFor();
    assert.deepEqual(errors, []);
    console.log('History passed: 2503/2503 immediate export, no auto-paging, concurrent chat, retry, hand and room filters, privacy and archive warnings.');
  } finally {
    await browser?.close();
    for (const ws of wss.clients) ws.terminate();
    await new Promise(resolve => wss.close(resolve));
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
