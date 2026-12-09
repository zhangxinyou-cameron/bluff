const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readRecords, writeRecord, deleteRecord } = require('./local-store');
const { error } = require('./accounts');

const HAND_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const STREETS = ['pre_flop', 'flop', 'turn', 'river'];
const PAGE_SIZE = 20;
const copyCards = cards => cards.map(({ rank, suit }) => ({ rank, suit }));

function captureHand(room, leagueName) {
  const game = room.game;
  const players = game.players.filter(player => player.holeCards.length === 2);
  const viewers = new Map();
  for (const person of room.people.values()) {
    if (!person.uid) continue;
    const player = players.find(row => row.id === person.id);
    if (!person.retired || player) {
      viewers.set(person.uid, { seat: player?.id ?? null, cards: copyCards(player?.holeCards || []) });
    }
  }
  const boards = (game.runoutBoards || [game.communityCards]).map(copyCards);
  const streetCount = boards[0].length >= 3 ? boards[0].length - 1 : 1;
  const streets = Object.fromEntries(STREETS.slice(0, streetCount).map(street => [street, []]));
  let pot = 0;
  for (let i = room.handHistoryStart; i < room.history.length; i++) {
    const event = room.history[i];
    if (event.kind === 'blind' || event.kind === 'action' || event.kind === 'departure') {
      pot += event.amount || 0;
      streets[event.street || 'pre_flop']?.push({ text: event.text, pot });
    }
  }
  const pots = structuredClone(game.pots);
  const data = {
    id: randomUUID(), room: room.code, number: game.handNumber, endedAt: Date.now(),
    leagueCode: room.leagueMatch?.leagueCode ?? null, leagueName: leagueName ?? null, matchName: room.leagueMatch?.name ?? null,
    variant: game.variant, bigBlind: game.bigBlind, blindRule: game.blindRule,
    boards, streets, pots, pot: pots.reduce((sum, row) => sum + row.amount, 0),
    winners: game.winners.map(id => players.find(player => player.id === id)?.name ?? '玩家'),
    players: players.map(player => ({
      id: player.id, name: player.name, folded: player.folded, position: game.positions?.[player.id]?.label,
      cards: game.showdownOccurred && !player.folded || player.showFolded ? copyCards(player.holeCards) : [],
    })),
  };
  const hand = { data, viewers, availableAt: room.blockedUntil };
  (room.collectableHands ??= new Map()).set(data.id, hand);
  room.latestCollectableHand = hand;
  return data.id;
}

function setShownCards(room, player) {
  const hand = room.latestCollectableHand;
  if (hand?.data.number !== room.game.handNumber) return;
  const row = hand.data.players.find(entry => entry.id === player.id);
  if (row) row.cards = player.showFolded ? copyCards(player.holeCards) : [];
}

class HandCollections {
  constructor(root) {
    this.root = path.join(root, 'hand-collections');
    this.accounts = new Map();
  }

  records(uid) {
    if (!this.accounts.has(uid)) {
      const records = readRecords(path.join(this.root, uid));
      this.accounts.set(uid, new Map(records.map(row => [row.id, row])));
    }
    return this.accounts.get(uid);
  }

  list(uid, query) {
    const room = query.get('room');
    const records = [...this.records(uid).values()];
    if (room) return { ids: records.filter(row => row.room === room).map(row => row.id) };
    const league = query.get('league');
    const start = Number(query.get('start') || 0);
    const end = Number(query.get('end') || Infinity);
    const offset = Math.max(0, parseInt(query.get('offset'), 10) || 0);
    const filtered = records.filter(row => (!league || row.leagueCode === league) && row.endedAt >= start && row.endedAt < end)
      .sort((a, b) => b.endedAt - a.endedAt || a.id.localeCompare(b.id));
    const items = filtered.slice(offset, offset + PAGE_SIZE).map(row => ({
      id: row.id, room: row.room, number: row.number, endedAt: row.endedAt, leagueCode: row.leagueCode, matchName: row.matchName,
      variant: row.variant, pot: row.pot, winners: row.winners, note: row.note,
    }));
    const leagues = [...new Map(records.filter(row => row.leagueCode).map(row => [row.leagueCode, row.leagueName || row.leagueCode]))];
    return { items, leagues, next: offset + items.length < filtered.length ? offset + PAGE_SIZE : null };
  }

  save(uid, id, room) {
    const records = this.records(uid);
    if (records.has(id)) return;
    const hand = room?.collectableHands?.get(id);
    const viewer = hand?.viewers.get(uid);
    if (!viewer || Date.now() < hand.availableAt) throw error(404, '这手暂不可收藏，或原牌桌已关闭');
    const record = structuredClone({ ...hand.data, ownSeat: viewer.seat, ownCards: viewer.cards, note: '' });
    writeRecord(path.join(this.root, uid), id, record);
    records.set(id, record);
  }

  detail(uid, id) {
    const record = this.records(uid).get(id);
    if (!record) throw error(404, '收藏不存在');
    return record;
  }

  note(uid, id, note) {
    if (typeof note !== 'string' || note.length > 160) throw error(400, '备注最多 160 个字');
    const record = { ...this.detail(uid, id), note: note.trim() };
    writeRecord(path.join(this.root, uid), id, record);
    this.records(uid).set(id, record);
    return record.note;
  }

  delete(uid, id) {
    if (!this.records(uid).has(id)) return;
    deleteRecord(path.join(this.root, uid), id);
    this.records(uid).delete(id);
  }
}

module.exports = { HAND_ID, HandCollections, captureHand, setShownCards };
