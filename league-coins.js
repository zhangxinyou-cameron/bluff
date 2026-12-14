// Finished reports keep their original earning rate when replayed.
const COIN_VERSION = 2;
const rates = new Map([[1, 25], [COIN_VERSION, 15]]);

function coinRewardBB(version) {
  return rates.get(version);
}

module.exports = { COIN_VERSION, coinRewardBB };
