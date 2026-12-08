const assert = require('node:assert/strict');
const test = require('node:test');
const { aggregate } = require('../league-points');
const { MatchStats, dimensions, empty, scores, title, operationEstimates } = require('../match-stats');
const { operationRating } = require('../operation-rating');
const { dealtLuck, evaluateDecision } = require('../rating-model');
const E = require('../public/poker-engine');

const cards = text => text.split(' ').map(card => {
  const rank = { T: 10, J: 11, Q: 12, K: 13, A: 14 }[card[0]] || Number(card[0]);
  const suit = { s: 0, h: 1, c: 2, d: 3 }[card[1]];
  return { rank, suit, id: suit * 13 + rank - 2 };
});

function match(id, bigBlind, rows, overrides = {}) {
  return {
    id, status: 'completed', hands: 10,
    players: rows.map(([uid, teamId, profit, points, hands = 10]) => ({
      uid, teamId, profit, points, hands, bb: profit / bigBlind, name: uid, metrics: empty()
    })), ...overrides
  };
}

test('four-team scores, debt-normalized BB, equal weight by appearance and leader qualifications', () => {
  const league = { minHands: 5, minMatches: 2, teams: ['A', 'B', 'C', 'D'].map(id => ({ id, name: id })) };
  const rows = [
    match('1', 20, [['a', 'A', 200, 100], ['b', 'B', 0, 50], ['c', 'C', 0, 50], ['d', 'D', -200, 0]]),
    match('2', 50, [['a', 'A', -100, 0], ['b', 'B', 100, 100]]),
    match('3', 20, [['c', 'C', 200, 100], ['a', 'A', -200, 0]], { voidReason: '测试作废' }),
    match('4', 20, [['c', 'C', 200, 100], ['a', 'A', -200, 0]], { hands: 4 })
  ];
  const { teams, players, ledger } = aggregate(league, rows);
  assert.deepEqual(ledger[0].teams.map(team => team.points), [3, 4 / 3, 4 / 3, 0]);
  assert.deepEqual(teams.slice(0, 2).map(team => [team.id, team.place]), [['B', 1], ['A', 2]]);
  assert.equal(teams.find(team => team.id === 'C').place, undefined);
  assert.deepEqual(teams.find(team => team.id === 'A').headToHead.B, { matches: 2, points: 3 });
  assert.deepEqual(players.slice(0, 2).map(player => [player.uid, player.average, player.bb]), [['b', 75, 2], ['a', 50, 8]]);
  assert.equal(players.find(player => player.uid === 'a').bb100, 40);
  assert.equal(teams.find(team => team.id === 'A').mvp[0].uid, 'a');
  assert.deepEqual(teams.find(team => team.id === 'C').mvp, []);
});

test('six-dimensional results require enough hands and valid samples and can be combined by opportunity', () => {
  const metrics = empty();
  metrics.courage = { total: 4, samples: 5 };
  metrics.calculation = { total: 8, samples: 10 };
  metrics.luck = { total: 4, samples: 4 };
  assert.equal(scores(metrics, 9).courage.score, null);
  const result = scores(metrics, 10);
  assert.equal(result.luck.score, null);
  assert.equal(result.courage.score, 4);
  assert.equal(title(result), '算着跟注');
  assert.equal(title(scores(metrics, 10, 2, true), 2), '胆大心细');
  const league = { minHands: 1, minMatches: 1, teams: [] };
  const first = match('1', 20, [['a', null, 0, 50]]);
  const second = match('2', 20, [['a', null, 0, 50]]);
  first.players[0].metrics.calculation = { total: 5, samples: 5 };
  second.players[0].metrics.calculation = { total: 5, samples: 15 };
  const { players } = aggregate(league, [first, second]);
  assert.deepEqual(players[0].values.calculation, { score: 3, samples: 20, observed: 10 });
});

test('rating maps 0, neutral and 1 to 1, 3 and 5, and separates historical observations from new ones', () => {
  const league = { minHands: 1, minMatches: 1, teams: [] };
  const first = match('1', 20, [['a', null, 20, 0]]);
  const second = match('2', 20, [['a', null, -20, 0]], { ratingVersion: 3 });
  first.players[0].metrics.stability = { total: 5, samples: 5 };
  second.players[0].metrics.stability = { total: 0, samples: 5 };
  second.players[0].metrics.courage = { total: 2.5, samples: 5 };
  assert.equal(aggregate(league, [first], true).players[0].values.stability.score, 5);
  const player = aggregate(league, [first, second], true).players[0];
  assert.equal(player.values.stability.score, 2);
  assert.deepEqual(player.values.courage, { score: 3, samples: 5, observed: null });
  assert.equal(player.ratingVersion, 3);
  assert.equal(player.matches, 2);
  assert.equal(player.points, 0);
});

test('season uses compatible luck samples and retains pooled decision samples', () => {
  const league = { minHands: 1, minMatches: 1, teams: [] };
  const old = match('1', 20, [['a', null, 0, 0, 30]], { ratingVersion: 5, luckVersion: 2, hands: 30 });
  old.players[0].metrics.luck = { samples: 30, total: 27, rarity: 1 };
  old.players[0].metrics.calculation = { samples: 30, total: 27 };
  const modern = ['2', '3'].map(id => {
    const record = match(id, 20, [['a', null, 0, 0, 8]], { ratingVersion: 5, luckVersion: 3, hands: 8 });
    record.players[0].metrics.luck = { samples: 8, total: 3.92 };
    record.players[0].metrics.calculation = { samples: 8, total: 7 };
    return record;
  });
  assert.equal(aggregate(league, [old], true).players[0].values.luck.score, 5);
  assert.equal(aggregate(league, [old, modern[0]], true).players[0].values.luck.score, null);
  const [player] = aggregate(league, [old, ...modern], true).players;
  assert.deepEqual(player.values.luck, { score: 3, samples: 16, observed: null });
  modern[0].players[0].metrics.luck.cooler = 0.35;
  assert.equal(aggregate(league, [old, ...modern], true).players[0].values.luck.score, 2);
  assert.equal(player.luckVersion, 3);
  assert.equal(player.values.calculation.samples, 46);
  assert.equal(player.operationMatches, 3);
});

test('each dimension can reach tier five with sustained performance, capped with fewer than twelve samples', () => {
  const metrics = empty();
  for (const metric of Object.values(metrics)) Object.assign(metric, { total: 24, samples: 24 });
  assert.ok(Object.values(scores(metrics, 24)).every(value => value.score === 5));
  for (const metric of Object.values(metrics)) Object.assign(metric, { total: 11, samples: 11 });
  assert.ok(Object.values(scores(metrics, 24)).every(value => Number.isInteger(value.score) && value.score < 5));
  for (const metric of Object.values(metrics)) Object.assign(metric, { total: 0, samples: 24 });
  assert.ok(Object.values(scores(metrics, 24)).every(value => Number.isInteger(value.score) && value.score >= 1));
});

test('all 15,625 complete rating profiles resolve to a broad set of reachable titles', () => {
  const titles = new Set();
  const profile = (tiers, samples = 24) => Object.fromEntries(dimensions.map((key, i) => [key, { score: tiers[i], samples }]));
  for (let code = 0; code < 5 ** dimensions.length; code++) {
    const tiers = dimensions.map((_, i) => Math.floor(code / 5 ** i) % 5 + 1);
    const result = title(profile(tiers));
    assert.ok(result, 'No title for ' + tiers.join(','));
    titles.add(result);
  }
  assert.ok(titles.size >= 70);
  assert.equal(title(profile([3, 3, 3, 3, 3, 3])), '五路兼顾');
  assert.equal(title(profile([1, 1, 1, 1, 1, 1])), '少诈多看');
  assert.equal(title(profile([3, 5, 4, 3, 3, 3])), '以诈破局');
  assert.equal(title(profile([3, 4, 5, 3, 3, 3])), '精算布局');
  assert.equal(title(profile([3, 5, 5, 3, 3, 3])), '运筹帷幄');
  assert.equal(title(profile([3, 3, 5, 5, 3, 3])), '胆大心细');
  assert.equal(title(profile([3, 5, 5, 5, 5, 5])), '全能牌手');
  assert.equal(title(profile([5, 5, 5, 5, 5, 5])), '天时地利');
  assert.equal(title(profile([5, 4, 4, 4, 4, 4], 11)), '五路兼顾');
  assert.equal(title(profile([null, null, null, null, null, 5])), '稳健派');
  assert.equal(title(profile([null, 3, 3, 3, 3, 3])), '五路兼顾');
});

test('the common middle tiers distinguish balanced value betting, value-first and weak-hand pressure', () => {
  const tiers = [3, 2, 2, 2, 4, 3];
  const profile = values => Object.fromEntries(dimensions.map((key, i) => [key, { score: values[i], samples: 24 }]));
  const balanced = { strategy: 2, calculation: 2, courage: 2.1, attack: 3.55, stability: 3.43 };
  assert.equal(title(profile(tiers), 4, balanced), '稳注取值');
  assert.equal(title(profile(tiers), 4, { ...balanced, attack: 3.8, stability: 3.2 }), '择机取值');
  assert.equal(title(profile([3, 2, 2, 3, 4, 3]), 4, { ...balanced, attack: 3.8, courage: 2.7 }), '弱牌敢打');
});

test('league titles use the same combinations as individual reports', () => {
  const league = { minHands: 1, minMatches: 1, teams: [] };
  const completed = match('sample', 20, [['a', null, 0, 0, 30]], { ratingVersion: 4, hands: 30 });
  const metrics = completed.players[0].metrics;
  for (const key of dimensions) metrics[key] = { total: 15, samples: 30 };
  metrics.calculation.total = 28;
  metrics.courage.total = 5;
  metrics.attack.total = 7;
  metrics.stability.total = 25;
  const result = aggregate(league, [completed], true).players[0];
  assert.equal(result.title, '冷静精算');
  assert.equal(result.title, title(result.values, 4, operationEstimates(metrics, result.values)));
});

test('a settled player with qualifying scores receives a title even with incomplete observations', () => {
  const metrics = empty();
  for (const key of ['luck', 'calculation', 'stability', 'strategy']) metrics[key] = { total: 5, samples: 10 };
  const game = E.createGame([0, 1, 2].map(id => ({ id, chips: 2000 })), 20, { allowBuyIn: true });
  game.players[1].disconnected = true;
  game.players[2].chips = 0;
  game.players[0].chips += 2000;
  game.phase = 'tournament_over';
  const room = { game, settings: {} };
  const stats = Object.assign(Object.create(MatchStats.prototype), { matches: new Map(), save(match) { this.matches.set(match.id, match); } });
  stats.open(room);
  room.statistics.hands = 10;
  for (const id of [0, 1, 2]) room.statistics.players.set(id, { uid: String(id), hands: id ? 10 : 4, metrics: id ? metrics : empty() });
  stats.finish(room);
  const report = stats.matches.get(room.reportId);
  for (const id of ['1', '2']) {
    const player = report.players.find(row => row.uid === id);
    assert.ok(operationRating(player.values, operationEstimates(player.metrics, player.values)));
    assert.equal(player.title, '借势试探');
  }
  assert.equal(report.players.find(row => row.uid === '0').title, null);
  const season = aggregate({ minHands: 1, minMatches: 1, teams: [] }, [report], true);
  assert.deepEqual(season.players.filter(player => player.operationRating).map(player => player.title), ['借势试探', '借势试探']);
});

test('low luck rewards good decisions within a cap instead of rewarding poor play or deducting for good luck', () => {
  const rating = (luck, estimates, stability = 4, strategy = 3) => operationRating({
    luck: { score: luck }, strategy: { score: strategy }, stability: { score: stability }
  }, estimates);
  const solid = { calculation: 3.2, stability: 3.6, strategy: 2.8, attack: 2.8, courage: 2.2 };
  assert.deepEqual(rating(1, solid), { score: 9.6, base: 9, bonus: 0.6, dimensions: 5 });
  assert.equal(rating(2, solid).score, 9.3);
  assert.equal(rating(5, solid).score, 9);
  assert.equal(rating(null, solid).score, 9);
  assert.equal(rating(1, { ...solid, calculation: 2 }).bonus, 0);
  assert.equal(rating(1, solid, 3).bonus, 0);
  assert.equal(rating(1, solid, 3, 4).bonus, 0.6);
  assert.equal(rating(1, { ...solid, calculation: 5 }).score, 10);
  assert.equal(rating(1, { ...solid, calculation: undefined }), null);
  assert.equal(rating(1, { calculation: 4, stability: 4 }), null);
  assert.equal(rating(3, { calculation: 1, stability: 1, attack: 1 }).score, 0);
});

test('continuous operation samples can separate players within the same displayed tiers', () => {
  const metrics = empty();
  for (const key of dimensions) metrics[key] = { total: 24, samples: 48 };
  const before = scores(metrics, 48);
  const low = operationRating(before, operationEstimates(metrics, before));
  metrics.calculation.total = 26;
  const after = scores(metrics, 48);
  assert.deepEqual(after, before);
  const high = operationRating(after, operationEstimates(metrics, after));
  assert.ok(high.score > low.score);
});

test('season operation ranks differ from BB ranks, pool samples, share ties and skip voids and old metrics', () => {
  const set = (record, overridesByUid) => {
    for (const player of record.players) {
      const use = overridesByUid[player.uid];
      if (!use) continue;
      for (const key of dimensions) player.metrics[key] = { total: player.hands * (use[key] ?? .5), samples: player.hands };
    }
    return record;
  };
  const skilled = { luck: .15, calculation: .60, stability: .82, strategy: .48, attack: .24, courage: .10 };
  const lucky = { luck: .9, calculation: .35, stability: .4 };
  const settings = { ratingVersion: 4, hands: 12 };
  const players = [['lucky', null, 120, 0, 12], ['skilled', null, -120, 0, 12], ['tie', null, 0, 0, 12]];
  const first = set(match('1', 20, [...players, ['pending', null, 0, 0, 12]], settings), { lucky, skilled, tie: skilled, pending: skilled });
  const second = set(match('2', 20, players, settings), { lucky, skilled, tie: skilled });
  const voided = set(match('3', 20, [['pending', null, 0, 0, 12]], { ...settings, voidReason: '作废' }), { pending: skilled });
  const older = set(match('4', 20, [['old', null, 0, 0, 12], ['pending', null, 0, 0, 12]], { ...settings, ratingVersion: 3 }),
    { old: skilled, pending: skilled });
  const result = aggregate({ minHands: 1, minMatches: 2, teams: [] }, [first, second, voided, older], true);
  const byUid = new Map(result.players.map(row => [row.uid, row]));
  assert.equal(byUid.get('lucky').place, 1);
  assert.equal(byUid.get('skilled').operationPlace, 1);
  assert.equal(byUid.get('skilled').operationRating.bonus, 0.6);
  assert.equal(byUid.get('tie').operationPlace, 1);
  assert.equal(byUid.get('lucky').operationPlace, 3);
  assert.equal(byUid.get('pending').matches, 2);
  assert.equal(byUid.get('pending').operationMatches, 1);
  assert.equal(byUid.get('pending').operationPlace, undefined);
  assert.equal(byUid.get('old').operationRating, null);
  assert.deepEqual(result.operationOrder, ['skilled', 'tie', 'lucky', 'pending', 'old']);
});

test('folded royal counts as dealt luck, while a shared board royal earns no rarity bonus', () => {
  const game = E.createGame([0, 1, 2].map(id => ({ id, chips: 1000 })), 20);
  Object.assign(game, { dealerIndex: 0, handNumber: 1, phase: 'river', communityCards: cards('Ts Js Qs 2h 3d') });
  ['As Ks', 'Ad Ah', '6c 2d'].forEach((hole, id) => Object.assign(game.players[id], {
    holeCards: cards(hole), isActive: true, chipsBeforeHand: 1000, folded: id === 0, totalBet: id ? 20 : 0
  }));
  const stats = Object.create(MatchStats.prototype);
  const room = { game, settings: {}, people: new Map(game.players.map(p => [p.id, { uid: 'player-' + p.id }])) };
  stats.open(room);
  stats.startHand(room);
  const normal = dealtLuck(game);
  assert.ok(normal.get(0).value > normal.get(2).value);
  assert.equal(normal.get(0).rare, 1);
  game.pot = 40;
  E.settle(game, true);
  stats.settleHand(room);
  stats.settleHand(room);
  const row = room.statistics.players.get(0);
  assert.equal(row.metrics.luck.samples, 1);
  assert.equal(row.metrics.luck.rarity, 1);
  assert.equal(game.winners.includes(0), false);
  game.players[0].holeCards = cards('4c 5h');
  game.communityCards = cards('Ts Js Qs Ks As');
  assert.ok([...dealtLuck(game).values()].every(result => result.rare === 0));
  game.communityCards = [];
  assert.equal(dealtLuck(game).size, 0);
  game.runoutBoards = [cards('Ts Js Qs 2h 3d'), cards('5h 5s 7c Jd 8c')];
  game.players[0].holeCards = cards('As Ks');
  assert.deepEqual(dealtLuck(game).get(0), { value: (1 + 0.43) / 2, rare: 1 });
  game.runoutBoards = null;
  game.handNumber++;
  stats.startHand(room);
  stats.settleHand(room);
  assert.equal(row.hands, 2);
  assert.equal(row.metrics.luck.samples, 1);
});

test('without a showdown, identical categories score equally at either strength', () => {
  const game = {
    variant: 'standard', communityCards: cards('Kh Ah 7s 7d 2c'), winners: [1],
    players: [{ id: 0, holeCards: cards('Kc Kd') }, { id: 1, holeCards: cards('Ac Ad') }]
  };
  const houses = dealtLuck(game);
  assert.deepEqual(houses.get(0), { value: 0.93, rare: 0 });
  assert.deepEqual(houses.get(0), houses.get(1));
  game.communityCards = cards('7h 8h 9h Kc 2d');
  game.players[0].holeCards = cards('5h 6h');
  game.players[1].holeCards = cards('Th Jh');
  const straights = dealtLuck(game);
  assert.deepEqual(straights.get(0), { value: 0.99, rare: 0.6 });
  assert.deepEqual(straights.get(0), straights.get(1));
});

function coolerTable(hands, boards, bets = hands.map(() => 100), folded = []) {
  const game = E.createGame(bets.map((chips, id) => ({ chips, id })), 20);
  Object.assign(game, { dealerIndex: 0, phase: 'river', handNumber: 1, pot: bets.reduce((sum, bet) => sum + bet, 0),
    communityCards: cards(boards[0]), runoutBoards: boards.length > 1 ? boards.map(cards) : null });
  game.players.forEach((player, id) => Object.assign(player, {
    holeCards: cards(hands[id]), isActive: true, folded: folded.includes(id), chips: 0, totalBet: bets[id], chipsBeforeHand: bets[id]
  }));
  return game;
}

test('smaller full houses lose meaningful luck in a showdown, including a main-pot loss by a side-pot winner', () => {
  const board = 'Kh Ah 7s 7d 2c';
  const game = coolerTable(['Kc Kd', 'Ac Ad', '7c Qd'], [board], [100, 50, 100]);
  const stats = Object.create(MatchStats.prototype);
  const room = { game, settings: {}, people: new Map(game.players.map(player => [player.id, { uid: 'player-' + player.id }])) };
  stats.open(room);
  stats.startHand(room);
  E.settle(game, true);
  assert.deepEqual(game.pots.map(pot => pot.winners), [[1], [0]]);
  const luck = dealtLuck(game);
  assert.deepEqual(luck.get(0), { value: 0.93 - 0.35, rare: 0, cooler: 0.35 });
  assert.deepEqual(luck.get(1), { value: 0.93, rare: 0 });
  assert.deepEqual(luck.get(2), { value: 0.73, rare: 0 });
  stats.settleHand(room);
  stats.settleHand(room);
  assert.equal(room.statistics.players.get(0).metrics.luck.cooler, 0.35);
  const folded = coolerTable(['Kc Kd', 'Ac Ad', '7c Qd'], [board], [100, 50, 100], [0]);
  E.settle(folded, true);
  assert.deepEqual(dealtLuck(folded).get(0), { value: 0.93, rare: 0 });
});

test('a smaller straight flush takes a large deduction and loses its rarity bonus', () => {
  const game = coolerTable(['5h 6h', 'Th Jh'], ['7h 8h 9h Kc 2d']);
  E.settle(game, true);
  const luck = dealtLuck(game);
  assert.deepEqual(luck.get(0), { value: 0.49, rare: 0, cooler: 0.50 });
  assert.deepEqual(luck.get(1), { value: 0.99, rare: 0.6 });
});

test('double runouts count a cooler on the lost board only', () => {
  const game = coolerTable(['Ks Kd', 'Ac Ad'], ['Kh Ah 7s 7d 2c', 'Kc 9s 9d 4d 2s']);
  E.settle(game, true);
  assert.deepEqual(game.pots[0].boards.map(board => board.winners), [[1], [0]]);
  const luck = dealtLuck(game);
  assert.deepEqual(luck.get(0), { value: (0.93 - 0.35 + 0.93) / 2, rare: 0, cooler: 0.175 });
  assert.deepEqual(luck.get(1), { value: (0.93 + 0.62) / 2, rare: 0 });
});

test('pocket sets qualify, and a kicker on board quads earns no cooler deduction', () => {
  const sets = coolerTable(['Ks Kd', 'As Ad'], ['Kc Ah 7s 4d 2c']);
  E.settle(sets, true);
  assert.deepEqual(dealtLuck(sets).get(0), { value: 0.73 - 0.22, rare: 0, cooler: 0.22 });
  const quads = coolerTable(['Ks 4d', 'As 3d'], ['8s 8h 8c 8d 2c']);
  E.settle(quads, true);
  assert.deepEqual(dealtLuck(quads).get(0), { value: 0.97, rare: 0 });
});

test('final hand scoring follows the active deck rules', () => {
  const game = {
    variant: 'standard', communityCards: cards('6h 8h Kh 7c 7s'),
    players: [{ id: 0, holeCards: cards('Th Jh') }, { id: 1, holeCards: cards('Kd Kc') }]
  };
  const standard = dealtLuck(game);
  assert.ok(standard.get(0).value < standard.get(1).value);
  game.variant = 'short';
  const short = dealtLuck(game);
  assert.ok(short.get(0).value > short.get(1).value);
});

test('decision model separates calculated restraint, low-equity courage and strong-hand value', () => {
  const stats = Object.create(MatchStats.prototype);
  const view = {
    seatId: 0, phase: 'river', variant: 'standard', actions: [], canRaise: true, bigBlind: 20,
    hole: cards('2h 3c'), board: cards('As Ks Qs Js 9d'), currentBet: 80, pot: 120,
    players: [{ id: 0, isActive: true, chips: 300, currentBet: 0, totalBet: 20 },
      { id: 1, isActive: true, chips: 220, currentBet: 80, totalBet: 100 }]
  };
  const decision = { view, seed: 123, minimum: 160 };
  function observe(action, amount, raised, snapshot = decision, priorLoss = false) {
    const hand = { observations: new Map(), valueBets: [] };
    const room = { statistics: { hand, players: new Map(), lastLoss: new Map([[0, priorLoss]]) } };
    stats.action(room, 0, snapshot, { action, amount, raised, street: 'river' });
    return hand.observations.get(0);
  }
  const fold = observe('fold', 0, false);
  const call = observe('call', 80, false);
  assert.ok(fold.calculation.total > call.calculation.total);
  assert.ok(fold.stability.total / fold.stability.samples > call.stability.total / call.stability.samples);
  assert.ok(call.courage.total > fold.courage.total);
  assert.equal(call.attack.samples, 0);
  const strong = { ...decision, view: { ...view, hole: cards('Ts 3c') } };
  const model = evaluateDecision(strong, 'call', 80, false);
  assert.ok(model.best.size > 80);
  assert.ok(observe('raise', model.best.size, true, strong).attack.total > observe('call', 80, false, strong).attack.total);
  assert.equal(observe('raise', model.best.size, true, strong).courage.samples, 0);
  const shove = observe('allin', 300, true);
  const chase = observe('allin', 300, true, decision, true);
  assert.ok(chase.stability.total <= shove.stability.total);
  assert.equal(shove.strategy.samples, 1);
});

test('modest value opportunities count towards attack, while weak cards and locked pots do not', () => {
  const stats = Object.create(MatchStats.prototype);
  const view = { seatId: 0, phase: 'flop', variant: 'standard', actions: [], canRaise: true, bigBlind: 20,
    hole: cards('5s 6c'), board: cards('As 9h 5c'), currentBet: 0, pot: 60,
    players: [0, 1, 2].map(id => ({ id, isActive: true, chips: 500, currentBet: 0, totalBet: 20 })) };
  const snapshot = { view, minimum: 20, seed: 123 };
  const result = evaluateDecision(snapshot, 'check', 0, false);
  assert.ok(result.equity < result.fair + .12, 'This useful value opportunity was excluded by the former threshold');
  function attack(decision, action = 'check', amount = 0, raised = false) {
    const hand = { observations: new Map(), valueBets: [] };
    stats.action({ statistics: { hand, players: new Map(), lastLoss: new Map() } }, 0, decision,
      { action, amount, raised, street: 'flop' });
    return hand.observations.get(0)?.attack;
  }
  assert.equal(attack(snapshot).samples, 1);
  assert.equal(attack({ ...snapshot, view: { ...view, hole: cards('Kd Qh') } }).samples, 0);
  assert.equal(attack({ ...snapshot, view: { ...view, canRaise: false } }), undefined);
  assert.ok(attack(snapshot, 'raise', result.best.size, true).total > attack(snapshot).total);
});

test('rare hands visibly lift the rating and five good folds cannot confer a steady title', () => {
  const metrics = empty();
  metrics.luck = { samples: 16, total: 8 };
  metrics.stability = { samples: 5, total: 5 };
  const baseline = scores(metrics, 16);
  metrics.luck.rarity = 1;
  const royal = scores(metrics, 16);
  assert.ok(royal.luck.score > baseline.luck.score);
  assert.equal(title(baseline), '见势收手');
  delete metrics.luck.rarity;
  metrics.stability = { samples: 16, total: 14 };
  assert.equal(title(scores(metrics, 16)), '知进知退');
  metrics.calculation = { samples: 16, total: 12.5 };
  assert.equal(title(scores(metrics, 16)), '步步为营');
});

test('profitable weak-hand pressure gains strategy credit when the opponent voluntarily folds', () => {
  const stats = Object.create(MatchStats.prototype);
  function bluff(automatic) {
    const game = E.createGame([0, 1].map(id => ({ id, chips: 500 })), 20);
    Object.assign(game, { phase: 'river', dealerIndex: 0, currentPlayerIndex: 0, currentBet: 0, minRaise: 20,
      handNumber: 1, communityCards: cards('As Ks Qs Jh 9d'), pot: 200 });
    game.players.forEach((player, index) => Object.assign(player, {
      isActive: true, holeCards: cards(index === 0 ? '2h 3c' : 'Ts 4c'), chipsBeforeHand: 600, totalBet: 100
    }));
    const room = { game, history: [], settings: {}, people: new Map([[0, { uid: 'one' }], [1, { uid: 'two' }]]) };
    stats.open(room);
    stats.startHand(room);
    const before = stats.beforeAction(room, game.players[0], false);
    assert.ok(E.applyAction(game, 0, 'raise', 100).ok);
    stats.action(room, 0, before, { action: 'raise', amount: 100, raised: true, street: 'river' });
    assert.ok(E.applyAction(game, 1, 'fold').ok);
    stats.action(room, 1, null, { action: 'fold', amount: 0, raised: false, street: 'river', automatic });
    stats.settleHand(room);
    return room.statistics.players.get(0).metrics.strategy;
  }
  const manual = bluff(false), timeout = bluff(true);
  assert.equal(manual.samples, 1);
  assert.equal(timeout.samples, 1);
  assert.ok(manual.total > timeout.total);
});

test('net BB counts actual hands only and adds uneven team contributions without changing absentees', () => {
  const league = { minHands: 5, minMatches: 1, teams: ['A', 'B', 'C'].map(id => ({ id, name: id })) };
  const first = match('1', 20, [['a', 'A', 100, 0, 1], ['a2', 'A', -20, 0, 1], ['b', 'B', -100, 0, 1],
    ['solo', null, 20, 0, 1], ['watcher', 'C', 0, 0, 0]], { hands: 1 });
  const second = match('2', 50, [['a', 'A', -50, 0, 1], ['solo', null, 50, 0, 1]], { hands: 1 });
  const initial = aggregate(league, [first], true), result = aggregate(league, [first, second], true);
  assert.equal(result.players.some(row => row.uid === 'watcher'), false);
  assert.deepEqual(result.players.find(row => row.uid === 'b'), initial.players.find(row => row.uid === 'b'));
  assert.equal(result.players.find(row => row.uid === 'solo').points, 2);
  assert.equal(result.teams.find(row => row.id === 'A').points, 3);
  assert.equal(result.teams.find(row => row.id === 'A').average, 1.5);
  assert.equal(result.teams.find(row => row.id === 'C').matches, 0);
  assert.equal(result.ledger[1].teams.length, 1);
});

test('season totals count tied MVPs, retain recorded knockouts and skip void matches', () => {
  const league = { minHands: 1, minMatches: 1, teams: [] };
  const legacy = match('legacy', 20, [['a', null, 20, 0], ['b', null, 20, 0], ['c', null, -40, 0]]);
  const current = match('current', 20, [['a', null, 40, 0], ['b', null, -40, 0]]);
  current.players[0].knockouts = 2;
  current.players[1].knockouts = 0;
  const voided = match('voided', 20, [['c', null, 20, 0]], { voidReason: '测试' });
  const { players, ledger } = aggregate(league, [legacy, current, voided], true);
  assert.deepEqual(ledger.map(row => row.mvpUids), [['a', 'b'], ['a']]);
  const totals = new Map(players.map(row => [row.uid, [row.mvps, row.knockouts, row.knockoutMatches]]));
  assert.deepEqual(totals.get('a'), [2, 2, 1]);
  assert.deepEqual(totals.get('b'), [1, 0, 1]);
  assert.deepEqual(totals.get('c'), [0, 0, 0]);
});

test('knockout credits the sole winner of the last eligible side pot once', () => {
  const stats = Object.create(MatchStats.prototype);
  function settle(stacks, hands, board, allowBuyIn = false) {
    const game = E.createGame(stacks.map((chips, id) => ({ chips, id })), 20, { allowBuyIn });
    const people = new Map(stacks.map((_, id) => [id, { uid: String(id), name: String(id) }]));
    const room = { game, people, settings: { allowBuyIn } };
    const suits = { s: 0, h: 1, c: 2, d: 3 }, ranks = { T: 10, J: 11, Q: 12, K: 13, A: 14 };
    const cards = text => text.split(' ').map(card => {
      const rank = ranks[card[0]] || Number(card[0]), suit = suits[card[1]];
      return { rank, suit, id: suit * 13 + rank - 2 };
    });
    Object.assign(game, { dealerIndex: 0, handNumber: 1, phase: 'river', communityCards: cards(board) });
    game.players.forEach((player, index) => Object.assign(player, {
      chips: 0, totalBet: stacks[index], isActive: true, folded: false,
      holeCards: cards(hands[index]), chipsBeforeHand: stacks[index]
    }));
    game.pot = stacks.reduce((sum, stack) => sum + stack, 0);
    stats.open(room);
    stats.startHand(room);
    E.settle(game, true);
    stats.settleHand(room);
    stats.settleHand(room);
    return {
      eliminated: game.players.filter(player => player.eliminatedHand === 1).map(player => player.id),
      knockouts: [...room.statistics.players.values()].map(row => row.knockouts)
    };
  }
  const sidePot = [[50, 100, 100], ['As Ah', 'Ks Kh', 'Qs Qh'], '2s 3h 7c 9d Js'];
  assert.deepEqual(settle(...sidePot), { eliminated: [2], knockouts: [0, 1, 0] });
  assert.deepEqual(settle(...sidePot, true), { eliminated: [], knockouts: [0, 0, 0] });
  assert.deepEqual(settle([50, 50, 50], ['Ts 3h', 'Th 5h', '6h 7h'], 'As Kh Qs Jd 9d'),
    { eliminated: [2], knockouts: [0, 0, 0] });
});
