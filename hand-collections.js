const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { RecordArchive } = require('./local-store');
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

function validHand(row) {
  return HAND_ID.test(row.id) && typeof row.room === 'string' && Number.isInteger(row.number) &&
    Number.isInteger(row.endedAt) && Number.isFinite(new Date(row.endedAt).getTime()) && Array.isArray(row.winners) &&
    Array.isArray(row.ownCards) && Array.isArray(row.boards) && row.boards.every(Array.isArray) &&
    Array.isArray(row.players) && row.players.every(player => Array.isArray(player?.cards)) &&
    Array.isArray(row.pots) && row.pots.every(pot => Array.isArray(pot?.awards)) &&
    Array.isArray(row.streets?.pre_flop) && Object.values(row.streets).every(Array.isArray);
}

class HandCollections {
  constructor(root) {
    this.root = path.join(root, 'hand-collections');
    this.accounts = new Map();
  }

  archive(uid) {
    if (!this.accounts.has(uid)) {
      this.accounts.set(uid, new RecordArchive(path.join(this.root, uid), validHand));
    }
    return this.accounts.get(uid);
  }

  list(uid, query) {
    const room = query.get('room');
    const archive = this.archive(uid);
    const records = [...archive.records.values()];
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
    return { items, leagues, next: offset + items.length < filtered.length ? offset + PAGE_SIZE : null,
      ...(archive.unreadable.size ? { incomplete: true } : {}) };
  }

  save(uid, id, room) {
    const archive = this.archive(uid);
    if (archive.records.has(id)) return;
    const hand = room?.collectableHands?.get(id);
    const viewer = hand?.viewers.get(uid);
    if (!viewer || Date.now() < hand.availableAt) throw error(404, '这手暂不可收藏，或原牌桌已关闭');
    const record = structuredClone({ ...hand.data, ownSeat: viewer.seat, ownCards: viewer.cards, note: '' });
    archive.save(record);
  }

  detail(uid, id) {
    const record = this.archive(uid).records.get(id);
    if (!record) throw error(404, '收藏不存在');
    return record;
  }

  note(uid, id, note) {
    if (typeof note !== 'string' || note.length > 160) throw error(400, '备注最多 160 个字');
    const record = { ...this.detail(uid, id), note: note.trim() };
    this.archive(uid).save(record);
    return record.note;
  }

  delete(uid, id) {
    const archive = this.archive(uid);
    if (archive.records.has(id)) archive.delete(id);
  }
}

module.exports = { HAND_ID, HandCollections, captureHand, setShownCards };
