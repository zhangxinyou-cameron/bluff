const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { configureIdentity } = require('../server');
const { MatchStats } = require('../match-stats');
const { HandCollections } = require('../hand-collections');
const { readRecords, writeRecord } = require('../local-store');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluff-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  return { root, warnings };
}

const report = id => ({ id, status: 'completed', players: [], hands: 0 });
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

test('startup isolates unreadable reports, preserves originals and uses the latest valid backup', t => {
  const { root, warnings } = fixture(t);
  const stats = new MatchStats(root);
  const file = id => path.join(stats.directory, id + '.json');
  stats.save(report('healthy'));
  stats.save(report('voided'));
  stats.save({ ...report('voided'), voidReason: '误开比赛' });
  fs.writeFileSync(file('voided'), '{truncated');
  fs.writeFileSync(file('broken'), '{private text');
  fs.writeFileSync(file('bad-player'), JSON.stringify({ ...report('bad-player'), players: [null] }));
  fs.writeFileSync(file('bad-player') + '.bak', JSON.stringify(report('different-id')));
  fs.writeFileSync(file('orphan') + '.bak', JSON.stringify(report('orphan')));
  const { stats: loaded } = configureIdentity(root);
  assert.equal(loaded.unreadableCount, 3);
  assert.equal(loaded.matches.has('orphan'), false);
  assert.deepEqual(loaded.matches.get('healthy'), report('healthy'));
  assert.equal(loaded.matches.get('voided').voidReason, '误开比赛');
  assert.equal(fs.readFileSync(file('voided'), 'utf8'), '{truncated');
  assert.equal(fs.readFileSync(file('broken'), 'utf8'), '{private text');
  assert.throws(() => loaded.save(report('broken')), { status: 409 });
  for (const id of ['voided', 'broken', 'bad-player', 'orphan']) assert.ok(warnings.some(line => line.includes(file(id))));
  assert.ok(!warnings.join(' ').includes('private text'));
});

test('legacy migration skips existing backups and never undoes an update or a deletion', async t => {
  const { root } = fixture(t);
  const dir = path.join(root, 'matches');
  const backup = id => path.join(dir, id + '.json.bak');
  for (const id of ['a', 'b', 'c', 'd']) writeRecord(dir, id, report(id));
  fs.writeFileSync(backup('d'), JSON.stringify({ ...report('d'), note: 'preserve' }));
  const stats = new MatchStats(root);
  stats.save({ ...report('a'), voidReason: '已作废' });
  stats.deleteMatches(['b']);
  await stats.archive.backfill;
  assert.equal(read(backup('a')).voidReason, '已作废');
  assert.equal(fs.existsSync(backup('b')), false);
  assert.deepEqual(read(backup('c')), report('c'));
  assert.equal(read(backup('d')).note, 'preserve');
  assert.ok(fs.readdirSync(dir).every(file => !file.endsWith('.tmp')));
});

test('a damaged hand only affects its owner and recovered notes remain editable and deletable', t => {
  const { root, warnings } = fixture(t);
  const uid = randomUUID(), other = randomUUID(), id = randomUUID();
  const archive = new HandCollections(root);
  const room = { collectableHands: new Map([[id, {
    data: { id, room: '654321', number: 1, endedAt: Date.now(), winners: [], players: [],
      boards: [[]], pots: [], streets: { pre_flop: [] } },
    viewers: new Map([uid, other].map(account => [account, { seat: null, cards: [] }])), availableAt: 0
  }]]) };
  archive.save(uid, id, room);
  archive.save(other, id, room);
  archive.note(uid, id, '第一手');
  const dir = path.join(archive.root, uid);
  const file = path.join(dir, id + '.json');
  fs.writeFileSync(file, 'null');
  const broken = path.join(dir, randomUUID() + '.json');
  fs.writeFileSync(broken, '{');
  fs.writeFileSync(broken + '.bak', '{');
  const restored = new HandCollections(root);
  const page = restored.list(uid, new URLSearchParams());
  assert.equal(page.incomplete, true);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].note, '第一手');
  assert.ok(warnings.some(line => line.includes(broken)));
  assert.equal(restored.list(other, new URLSearchParams()).incomplete, undefined);
  assert.equal(restored.detail(other, id).note, '');
  assert.equal(fs.readFileSync(file, 'utf8'), 'null');
  restored.note(uid, id, '重新复盘');
  assert.equal(fs.readFileSync(file + '.corrupt', 'utf8'), 'null');
  assert.equal(read(file + '.bak').note, '重新复盘');
  restored.delete(uid, id);
  assert.ok(!fs.readdirSync(dir).some(name => name.startsWith(id)));
  assert.equal(new HandCollections(root).detail(other, id).note, '');
});

test('backup write failure keeps the primary, drops stale data and logs the affected path', async t => {
  const { root, warnings } = fixture(t);
  const stats = new MatchStats(root);
  const file = path.join(stats.directory, 'report.json');
  stats.save(report('report'));
  const rename = fs.renameSync;
  const lock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file + '.bak') throw Object.assign(new Error(), { code: 'EBUSY' });
    return rename(from, to);
  });
  stats.save({ ...report('report'), voidReason: '已作废' });
  lock.mock.restore();
  assert.equal(read(file).voidReason, '已作废');
  assert.equal(fs.existsSync(file + '.bak'), false);
  assert.ok(warnings.some(line => line.includes(file + '.bak')));
  await new MatchStats(root).archive.backfill;
  assert.equal(read(file + '.bak').voidReason, '已作废');
});

test('strict account and league stores still reject malformed data', t => {
  const { root } = fixture(t);
  for (const name of ['accounts', 'leagues']) {
    const dir = path.join(root, name);
    writeRecord(dir, 'valid', { id: 'valid' });
    fs.writeFileSync(path.join(dir, 'bad.json'), '{');
    assert.throws(() => readRecords(dir), SyntaxError);
    assert.ok(!fs.readdirSync(dir).some(file => file.endsWith('.bak')));
  }
});
