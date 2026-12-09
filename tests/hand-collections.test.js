const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { RoomManager } = require('../room-manager');
const { HandCollections } = require('../hand-collections');
const { loginDestination } = require('../access');

test('collections preserve hand boundaries, account privacy and local persistence', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluff-hands-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = new RoomManager(new Map());
  t.after(() => manager.dispose());
  manager.configureTimings({ deal: 0, street: 0, runout: 0, action: 0, ai: 0 });
  const accounts = Array.from({ length: 4 }, (_, id) => ({ uid: randomUUID(), name: '玩家' + id, avatar: 'default' }));
  manager.accounts = { byUid: new Map(accounts.map(account => [account.uid, account])) };
  const code = '654321';
  const sockets = accounts.slice(0, 3).map((account, id) => {
    const socket = { uid: account.uid, readyState: 1, send() {}, close() {} };
    manager.join(socket, { roomCode: code, ...(id === 0 ? { seatId: 0 } : {}) });
    return socket;
  });
  const room = manager.games.get(code);
  const [host, guest, third, outsider] = accounts.map(account => account.uid);
  let archive = new HandCollections(root);
  const command = (id, type, data = {}) => manager.command(room, room.people.get(id), { type, ...data });
  command(1, 'ready');
  command(2, 'ready');
  assert.equal(command(0, 'startGame').ok, true);
  const g = room.game;
  const originalCards = g.players.map(player => player.holeCards.map(({ rank, suit }) => ({ rank, suit })));
  g.privateReveals = { 0: [1] };
  while (g.phase !== 'hand_over') {
    const player = g.players[g.currentPlayerIndex];
    assert.equal(manager.act(room, player.id, 'fold').ok, true);
  }
  const first = room.history.at(-1);
  assert.equal(first.kind, 'result');
  assert.ok(first.handId);
  const firstCapture = room.collectableHands.get(first.handId);
  t.mock.method(Date, 'now', () => firstCapture.availableAt - 1);
  assert.throws(() => archive.save(host, first.handId, room), { status: 404 });
  Date.now.mock.restore();
  assert.throws(() => archive.save(outsider, first.handId, room), { status: 404 });
  assert.equal(manager.historyEvents(room, outsider, first.id - 1)[0].handId, undefined);
  assert.equal(manager.historyEvents(room, host, first.id - 1)[0].handId, first.handId);

  archive.save(guest, first.handId, room);
  archive.save(guest, first.handId, room);
  const guestView = archive.detail(guest, first.handId);
  assert.deepEqual(guestView.ownCards, originalCards[1]);
  assert.ok(guestView.players.every(player => !player.cards.length));
  assert.ok(guestView.streets.pre_flop.some(row => row.text.includes('弃牌')));
  assert.deepEqual(Object.keys(guestView.streets), ['pre_flop']);
  assert.deepEqual(guestView.boards, [[]]);
  assert.throws(() => archive.detail(host, first.handId), { status: 404 });
  assert.equal(command(0, 'showFolded', { handNumber: 1 }).ok, true);
  archive.save(third, first.handId, room);
  assert.deepEqual(archive.detail(third, first.handId).players[0].cards, originalCards[0]);
  assert.equal(guestView.players[0].cards.length, 0);
  assert.equal(command(0, 'showFolded', { handNumber: 1 }).ok, true);

  for (const socket of sockets) assert.equal(command(socket.seatId, 'handReady', { handNumber: 1 }).ok, true);
  assert.equal(g.handNumber, 2);
  archive.save(host, first.handId, room);
  assert.deepEqual(archive.detail(host, first.handId).ownCards, originalCards[0]);
  archive.note(guest, first.handId, ' 这手值得复盘 ');
  archive = new HandCollections(root);
  assert.equal(archive.detail(guest, first.handId).note, '这手值得复盘');
  assert.equal(archive.list(guest, new URLSearchParams()).items.length, 1);
  assert.equal(archive.list(guest, new URLSearchParams('league=12345678')).items.length, 0);
  assert.equal(archive.list(guest, new URLSearchParams('room=' + code)).ids[0], first.handId);
  archive.delete(guest, first.handId);
  assert.throws(() => new HandCollections(root).detail(guest, first.handId), { status: 404 });
  assert.equal(archive.detail(host, first.handId).id, first.handId);
});

test('opening the collection page preserves the login destination', () => {
  assert.equal(loginDestination('/hands.html'), '/hands.html');
  assert.equal(loginDestination('/hands.html?league=12345678'), '/hands.html?league=12345678');
  assert.equal(loginDestination('/hands.html?league=12345678&next=//example.org'), '/');
});
