function changedFields(previous, current) {
  if (Object.keys(previous).some(key => !Object.hasOwn(current, key))) return null;
  const changes = {};
  for (const [key, value] of Object.entries(current)) {
    if (value === previous[key]) continue;
    if (value && typeof value === 'object' && JSON.stringify(value) === JSON.stringify(previous[key])) continue;
    changes[key] = value;
  }
  return changes;
}

function snapshotDelta(previous, current) {
  const { type, version, game, ...rest } = current;
  const { type: previousType, version: baseVersion, game: previousGame, ...previousRest } = previous;
  const changes = changedFields(previousRest, rest);
  if (!changes) return null;
  const delta = { type: 'delta', version, baseVersion, changes };
  if (!previousGame || !game) {
    if (previousGame !== game) delta.changes.game = game;
    return delta;
  }
  const { players, ...gameFields } = game;
  const { players: previousPlayers, ...previousGameFields } = previousGame;
  const gameChanges = changedFields(previousGameFields, gameFields);
  if (!gameChanges) return null;
  if (players.length === previousPlayers.length && players.every((player, index) => player.id === previousPlayers[index].id)) {
    const seats = players.map((player, index) => changedFields(previousPlayers[index], player));
    if (seats.includes(null)) return null;
    const changedSeats = seats.flatMap((changes, index) => Object.keys(changes).length ? [[index, changes]] : []);
    if (changedSeats.length) delta.seats = changedSeats;
  } else {
    gameChanges.players = players;
  }
  if (Object.keys(gameChanges).length) delta.gameChanges = gameChanges;
  return delta;
}

module.exports = { snapshotDelta };
