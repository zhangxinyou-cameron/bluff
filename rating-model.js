const E = require('./public/poker-engine');
const AI = require('./poker-ai');

const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const rankBase = 15 ** 5;

function seededRandom(seed) {
  let state = seed | 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return (state >>> 0) / 4294967296;
  };
}

const handLuck = [0, 0.25, 0.43, 0.62, 0.73, 0.81, 0.87, 0.93, 0.97, 0.99, 1];
const rareLuck = [0.25, 0.6, 1];
const coolerPenalty = [0, 0, 0, 0, 0.22, 0.26, 0.30, 0.35, 0.46, 0.50, 0];

function showdownLosers(game, boardIndex, ranks) {
  const losers = new Set();
  if (!game.showdownOccurred) return losers;
  for (const [index, seats] of (game.potEligibility || []).entries()) {
    const pot = game.pots?.[index];
    const amount = pot?.boards ? pot.boards[boardIndex]?.amount : pot?.amount;
    if (!(amount > 0) || seats.length < 2) continue;
    const bestRank = Math.max(...seats.map(seat => ranks.get(seat) ?? -Infinity));
    for (const seat of seats) {
      if (ranks.get(seat) < bestRank) losers.add(seat);
    }
  }
  return losers;
}

function dealtLuck(game) {
  const players = game.players.filter(player => player.holeCards.length === 2);
  const boards = (game.runoutBoards || [game.communityCards]).flatMap((board, index) => {
    if (board.length < 3) return [];
    const ranks = new Map(players.map(player => [player.id, AI.score([...player.holeCards, ...board], game.variant)]));
    const sharedRank = board.length === 5 ? AI.score(board, game.variant) : 0;
    return [{ ranks, sharedRank, losers: showdownLosers(game, index, ranks) }];
  });
  const results = new Map();
  if (!boards.length) return results;
  for (const player of players) {
    let total = 0;
    let rare = 0;
    let cooler = 0;
    for (const { ranks, sharedRank, losers } of boards) {
      const rank = ranks.get(player.id);
      const category = Math.floor(rank / rankBase);
      const sharedCategory = Math.floor(sharedRank / rankBase);
      const pocketSet = category === 4 && player.holeCards[0].rank === player.holeCards[1].rank;
      const privateStrongHand = rank > sharedRank &&
        (pocketSet || category >= 5 && !(category === 8 && sharedCategory === 8));
      const penalty = losers.has(player.id) && privateStrongHand ? coolerPenalty[category] : 0;
      total += handLuck[category] - penalty;
      cooler += penalty;
      if (!penalty && category >= 8 && category > sharedCategory) {
        rare = Math.max(rare, rareLuck[category - 8]);
      }
    }
    const sample = { value: total / boards.length, rare };
    if (cooler) sample.cooler = cooler / boards.length;
    results.set(player.id, sample);
  }
  return results;
}

function decisionSnapshot(game, player, history) {
  const view = AI.observe(game, player.id, history);
  return {
    view,
    seed: game.handNumber * 997 + game.revision * 91,
    minimum: E.minimumRaiseTo(game)
  };
}

function callFrequency(opponent, amount, view) {
  if (amount <= 0) return 1;
  if (opponent.allIn || opponent.disconnected || opponent.chips <= 0) return 0;
  const price = Math.min(opponent.chips, amount);
  const history = view.actions.filter(action => action.seatId === opponent.id && action.facedBet && !action.automatic);
  const continued = history.filter(action => action.action !== 'fold').length;
  const tendency = (continued + 3) / (history.length + 6) - 0.5;
  const potOdds = price / Math.max(1, view.pot + price);
  const stackPressure = price / opponent.chips;
  const sizePressure = Math.log2(Math.max(1, price / Math.max(view.pot, view.bigBlind)));
  return clamp(0.87 - 0.95 * potOdds - 0.17 * stackPressure - 0.14 * sizePressure + 0.45 * tendency, 0.015, 0.90);
}

function raiseModel(view, hero, opponents, equity, total) {
  const raisedTo = hero.currentBet + total;
  const cap = hero.totalBet + total;
  const dead = view.players.filter(player => player !== hero && !opponents.includes(player)).map(player => player.totalBet);
  const choices = opponents.map(player => {
    const price = Math.max(0, raisedTo - player.currentBet);
    const committed = player.allIn || player.chips === 0;
    return {
      base: player.totalBet,
      paid: committed ? 0 : Math.min(player.chips, price),
      chance: committed ? 1 : callFrequency(player, price, view),
      baseline: Math.max(0, Math.min(player.chips, view.currentBet - player.currentBet)),
      committed
    };
  });
  let ev = 0, extra = 0, foldChance = 0;
  // Each subset of callers has a separate pot, uncalled refund and equity.
  for (let mask = 0; mask < (1 << choices.length); mask++) {
    let weight = 1;
    const live = [], dropped = [];
    for (const [index, choice] of choices.entries()) {
      if (mask & (1 << index)) {
        weight *= choice.chance;
        live.push(choice);
      } else {
        weight *= 1 - choice.chance;
        dropped.push(choice.base);
      }
      if (weight === 0) break;
    }
    if (weight === 0) continue;
    if (live.length === 0) {
      foldChance += weight;
      ev += weight * view.pot;
      continue;
    }
    const contributors = live.map(choice => Math.min(cap, choice.base + choice.paid));
    const folded = [...dropped, ...dead];
    const contributions = [...contributors, ...folded];
    const continuing = live.some(choice => !choice.committed);
    const minimumChance = Math.min(...live.map(choice => choice.chance));
    const matched = Math.min(cap, Math.max(hero.totalBet, ...contributors, ...folded));
    const limits = [...new Set([...contributors, matched].filter(level => level > 0 && level <= matched))].sort((a, b) => a - b);
    let previous = 0, payout = 0;
    for (const level of limits) {
      const eligible = contributors.filter(chips => chips >= level).length;
      const layer = level - previous + contributions
        .reduce((sum, chips) => sum + Math.max(0, Math.min(chips, level) - previous), 0);
      // Approximate equity against fewer callers and stronger continuing ranges.
      const share = eligible ? equity ** (eligible / opponents.length) : 1;
      const narrowed = continuing ? share - 0.48 * share * (1 - share) * (1 - minimumChance) : share;
      payout += layer * narrowed;
      previous = level;
    }
    ev += weight * (payout - (matched - hero.totalBet));
    extra += weight * live.reduce((sum, choice) => sum + Math.max(0, Math.min(matched - choice.base, choice.paid) - choice.baseline), 0);
  }
  return { ev, extra, foldChance };
}

function callExpectation(view, hero, opponents, equity, need) {
  const cap = hero.totalBet + need;
  const opponentsPaid = opponents.map(player => Math.min(cap, player.totalBet));
  const coverage = opponents.map(player => Math.min(cap, player.totalBet + player.chips));
  const levels = [...new Set([...opponentsPaid, cap])].sort((a, b) => a - b);
  let previous = 0, payout = 0;
  for (const level of levels) {
    const rivals = coverage.filter(chips => chips >= level).length;
    const layer = level - previous + view.players.filter(player => player !== hero)
      .reduce((sum, player) => sum + Math.max(0, Math.min(player.totalBet, level) - previous), 0);
    payout += layer * (rivals ? equity ** (rivals / opponents.length) : 1);
    previous = level;
  }
  return payout - need;
}

function evaluateDecision({ view, minimum, seed }, action, paid, raised) {
  const hero = view.players.find(player => player.id === view.seatId);
  const opponents = view.players.filter(player => player !== hero && player.isActive && !player.folded);
  if (!opponents.length) return null;
  const need = Math.min(hero.chips, Math.max(0, view.currentBet - hero.currentBet));
  const effective = Math.min(hero.chips, Math.max(0, ...opponents.map(player => player.chips + player.currentBet - hero.currentBet)));
  const canRaise = view.canRaise && effective > need && hero.chips > need;
  if (!need && !canRaise) return null;

  const { equity } = AI.estimateEquity(view, { samples: 96, exactRiver: false, allOpponents: true, random: seededRandom(seed) });
  const cap = hero.totalBet + need;
  const contestable = need + view.players.reduce((sum, player) => sum + Math.min(player.totalBet, cap), 0);
  const scale = Math.max(2 * view.bigBlind, contestable, effective * 0.12);
  const callEV = callExpectation(view, hero, opponents, equity, need);
  const floor = Math.min(hero.chips, minimum - hero.currentBet);
  const maxMatched = Math.max(floor, effective);
  const sizes = canRaise ? [...new Set([
    floor, ...[0.5, 1, 1.5].map(fraction => Math.max(floor, Math.min(maxMatched, need + Math.round(contestable * fraction)))),
    maxMatched, ...(raised ? [Math.min(maxMatched, paid)] : [])
  ])].filter(size => size > need) : [];
  const models = sizes.map(size => ({ size, ...raiseModel(view, hero, opponents, equity, size) }));
  const best = models.reduce((better, model) => model.ev > better.ev ? model : better, { ev: Math.max(0, callEV), extra: 0, size: need });
  const chosen = raised ? models.find(model => model.size === Math.min(maxMatched, paid)) : null;
  const actualEV = action === 'fold' ? 0 : (chosen?.ev ?? callEV);
  const valueSizes = models.filter(model => model.ev >= best.ev - scale * 0.07);
  const valueTarget = valueSizes.reduce((target, model) => model.extra > target.extra ? model : target, { extra: 0, size: need });
  return { equity, fair: 1 / (opponents.length + 1), effective, need, scale, callEV, best, chosen,
    regret: Math.max(0, best.ev - actualEV - scale * 0.035), actualEV, opponents,
    canPressure: models.some(model => model.foldChance > 0.05),
    bluffOpportunity: models.some(model => model.foldChance > 0.10 && model.ev > Math.max(0, callEV) + scale * 0.08),
    valueTarget };
}

module.exports = { clamp, dealtLuck, decisionSnapshot, evaluateDecision };
