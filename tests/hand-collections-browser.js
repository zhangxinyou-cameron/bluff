const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { server, roomManager, access, configureIdentity } = require('../server');
const { passwordRecord } = require('../access');
const { HandCollections } = require('../hand-collections');

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluff-hand-browser-'));
  const password = 'hand-collections-fixture';
  const errors = [];
  let browser;
  try {
    configureIdentity(root);
    access.configure(await passwordRecord(password));
    roomManager.configureTimings({ deal: 5, street: 5, runout: 200, action: 5 });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
    const endpoint = '/api/hand-collections';
    const api = async (page, url, data, status = 200) => {
      const response = data ? await page.request.post(base + url, { data }) : await page.request.get(base + url);
      assert.equal(response.status(), status, await response.text());
      return response.json();
    };
    const open = async index => {
      const context = await browser.newContext({ viewport: index === 1 ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.request.post(base + '/auth/login', { form: { password } });
      const account = await api(page, '/api/account/register', { number: '100' + index, password: '1', confirmation: '1' });
      return { page, uid: account.profile.uid };
    };
    const { page: host, uid: hostUid } = await open(1);
    const { page: guest } = await open(2);
    const { page: outsider } = await open(3);
    const idle = page => page.waitForFunction(() => wsConnected && !RiverSession.getDiagnostics().pending);
    const act = async (room, action) => {
      await new Promise(resolve => setTimeout(resolve, Math.max(0, room.blockedUntil - Date.now()) + 5));
      const current = room.game.players[room.game.currentPlayerIndex];
      assert.equal(roomManager.act(room, current.id, action).ok, true);
      roomManager.publish(room);
    };
    const favorite = page => page.locator('.result-favorite button');

    await host.goto(base + '/');
    await host.locator('#createBtn').click();
    await idle(host);
    const code = await host.evaluate(() => roomCode);
    const room = roomManager.games.get(code);
    await guest.goto(base + '/#room=' + code);
    await idle(guest);
    await guest.locator('#readyBtn').click();
    await idle(guest);
    await host.locator('#startBtn').click();
    await idle(host);
    await act(room, 'fold');
    const hand = room.history.at(-1).handId;
    assert.ok(hand);
    await favorite(host).click();
    await host.getByRole('button', { name: '★ 已收藏' }).first().waitFor();
    assert.equal((await api(host, endpoint + '?id=' + hand)).ownCards.length, 2);
    await api(outsider, endpoint + '?id=' + hand, undefined, 404);
    await api(outsider, endpoint, { action: 'save', id: hand, room: code }, 404);
    const untouched = await api(guest, endpoint);
    assert.equal(untouched.items.length, 0);
    for (const page of [host, guest]) {
      await page.locator('#nextHandBtn').click();
      await idle(page);
    }
    await guest.waitForFunction(() => clientGameState?.handNumber === 2);
    await guest.locator('#historyFilter').selectOption('game');
    const fromHistory = guest.locator('#chatBox [data-favorite-hand="' + hand + '"]');
    await fromHistory.click();
    await fromHistory.filter({ hasText: '已收藏' }).waitFor();
    const secondView = await api(guest, endpoint + '?id=' + hand);
    assert.equal(secondView.ownCards.length, 2);
    assert.ok(secondView.players.every(row => !row.cards.length));
    for (const number of [2, 3]) {
      await act(room, 'fold');
      const result = room.history.findLast(event => event.kind === 'result');
      assert.equal(result.hand, number);
      for (const page of [host, guest]) {
        await page.locator('.result-favorite button[data-favorite-hand="' + result.handId + '"]').waitFor();
        assert.equal(await favorite(page).count(), 1, '结算区只显示当前这手的收藏按钮');
        assert.equal(await favorite(page).textContent(), '☆ 收藏这手');
      }
      if (number === 2) {
        for (const page of [host, guest]) {
          await page.locator('#nextHandBtn').click();
          await idle(page);
        }
        await guest.waitForFunction(() => clientGameState?.handNumber === 3);
      }
    }
    await host.goto(base + '/hands.html');
    await host.getByText('查看手牌与操作').click();
    await host.getByText('逐街操作').waitFor();
    await host.getByLabel('我的备注').fill('手机收藏验证');
    await host.getByRole('button', { name: '保存备注' }).click();
    await host.getByText('备注已保存').waitFor();
    await host.reload();
    await host.getByText('手机收藏验证').waitFor();
    assert.equal(await host.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await host.getByLabel('对局日期').fill('2000-01-01');
    await host.getByText('没有符合筛选条件的收藏。').waitFor();
    await host.getByRole('button', { name: '清除筛选' }).click();
    await host.getByText('手机收藏验证').waitFor();

    const league = '24682468';
    await api(host, '/api/league', { action: 'create', name: '收藏测试联赛', code: league, minMatches: 1 });
    await api(guest, '/api/league', { action: 'join', code: league });
    const { matchId } = await api(host, '/api/league', { action: 'open', code: league, name: '双跑马样例' });
    const { code: leagueRoomCode } = await api(host, '/api/league?match=' + matchId);
    const leagueRoom = roomManager.games.get(leagueRoomCode);
    for (const page of [host, guest]) {
      await page.goto(base + '/?leagueMatch=' + matchId);
      await idle(page);
    }
    await guest.locator('#readyBtn').click();
    await idle(guest);
    await host.locator('#startBtn').click();
    await idle(host);
    await act(leagueRoom, 'allin');
    await act(leagueRoom, 'call');
    const game = leagueRoom.game;
    assert.equal(game.phase, 'runout_vote');
    roomManager.finishVote(leagueRoom, true, '全员同意双跑');
    roomManager.publish(leagueRoom);
    assert.equal(await favorite(host).count(), 0);
    assert.equal(leagueRoom.collectableHands, undefined);
    await favorite(host).click();
    await favorite(host).filter({ hasText: '已收藏' }).waitFor();
    const last = leagueRoom.history.findLast(event => event.kind === 'result').handId;
    const leagueView = await api(host, endpoint + '?id=' + last);
    assert.deepEqual(leagueView.boards.map(board => board.length), [5, 5]);
    assert.equal(leagueView.pots[0].boards.length, 2);
    assert.equal(leagueView.players.filter(player => player.cards.length === 2).length, 2);
    assert.equal(new HandCollections(root).detail(hostUid, last).id, last);
    await host.goto(base + '/club.html?league=' + league);
    await host.getByRole('link', { name: '本联赛收藏' }).click();
    await host.getByRole('heading', { name: '本联赛收藏' }).waitFor();
    assert.equal(await host.locator('.hands-item').count(), 1);
    await host.getByText('查看手牌与操作').click();
    await host.locator('.hands-detail-panel').first().getByText('第 2 组', { exact: true }).waitFor();
    host.once('dialog', dialog => dialog.accept());
    await host.getByRole('button', { name: '取消收藏' }).click();
    await host.getByText('没有符合筛选条件的收藏。').waitFor();
    assert.deepEqual(errors, []);
    console.log('已验证连续三手仅一个结算收藏入口、历史补收藏、账号隔离、手机备注、联赛筛选、双跑马公开牌和删除');
  } finally {
    await browser?.close();
    roomManager.dispose();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
