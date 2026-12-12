const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const writeOptions = { flag: 'wx', flush: true, mode: 0o600 };
const serialize = record => JSON.stringify(record, null, 2) + '\n';

function readRecords(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')));
}

function atomicWrite(target, text) {
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, text, writeOptions);
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function writeRecord(directory, id, record) {
  fs.mkdirSync(directory, { recursive: true });
  atomicWrite(path.join(directory, id + '.json'), serialize(record));
}

function deleteRecord(directory, id) {
  fs.rmSync(path.join(directory, id + '.json'), { force: true });
}

// Only reports and per-user hand archives may skip individual files. Account,
// league and server configuration reads must still fail closed.
class RecordArchive {
  constructor(directory, valid) {
    this.directory = directory;
    this.records = new Map();
    this.unreadable = new Set();
    this.recovered = new Set();
    const pending = [];
    const names = new Set(fs.existsSync(directory) ? fs.readdirSync(directory) : []);
    for (const name of names) {
      // An orphaned backup may be left by an interrupted deletion. Never
      // republish it automatically, even if it contains a valid report.
      if (name.endsWith('.json.bak') && !names.has(name.slice(0, -4))) {
        this.unreadable.add(name.slice(0, -9));
        console.warn('档案原件缺失，未自动载入副本。请停服核对是否需要恢复：', path.join(directory, name));
      }
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      const file = path.join(directory, name);
      const read = source => {
        const record = JSON.parse(fs.readFileSync(source, 'utf8'));
        if (!id || record?.id !== id || !valid(record)) throw new Error('档案格式无效');
        return record;
      };
      try {
        const record = read(file);
        this.records.set(id, record);
        if (!names.has(name + '.bak')) pending.push(record);
      } catch {
        try {
          this.records.set(id, read(file + '.bak'));
          this.recovered.add(id);
          console.warn('档案读取失败，已从同名 .bak 副本读取，原件保留。请停服核对并恢复该文件：', file);
        } catch {
          this.unreadable.add(id);
          console.warn('档案和同名 .bak 副本均不可用，已跳过。请停服后从可靠备份恢复该文件：', file);
        }
      }
    }
    this.backfill = this.backupLegacy(pending);
  }

  // Migrate older archives one file at a time without blocking startup or play.
  // A note edit, match update or deletion while the write is pending takes priority.
  async backupLegacy(records) {
    for (const record of records) {
      if (this.records.get(record.id) !== record) continue;
      const backup = path.join(this.directory, record.id + '.json.bak');
      const temporary = backup + '.' + randomUUID() + '.tmp';
      try {
        await fs.promises.writeFile(temporary, serialize(record), writeOptions);
        if (this.records.get(record.id) === record && !fs.existsSync(backup)) {
          fs.renameSync(temporary, backup);
          continue;
        }
      } catch (error) {
        console.warn('旧档案补备份失败，请核对文件：', backup, error.code);
      }
      await fs.promises.rm(temporary, { force: true }).catch(error => console.warn('临时副本清理失败：', temporary, error.code));
    }
  }

  backup(file, text) {
    try {
      atomicWrite(file + '.bak', text);
    } catch (error) {
      // A stale backup could, for example, count a match that was later voided.
      try { fs.rmSync(file + '.bak', { force: true }); } catch {}
      console.warn('档案已保存，但备份失败。请检查磁盘和权限并核对副本：', file + '.bak', error.code);
    }
  }

  save(record) {
    const { id } = record;
    const file = path.join(this.directory, id + '.json');
    if (this.unreadable.has(id)) throw Object.assign(new Error('档案待修复，请联系服务器管理员'), { status: 409 });
    if (this.recovered.has(id)) {
      fs.copyFileSync(file, file + '.corrupt', fs.constants.COPYFILE_EXCL);
      this.recovered.delete(id);
      console.warn('更新档案前已另存损坏原件：', file + '.corrupt');
    }
    fs.mkdirSync(this.directory, { recursive: true });
    const text = serialize(record);
    atomicWrite(file, text);
    this.records.set(id, record);
    this.backup(file, text);
  }

  delete(id) {
    const file = path.join(this.directory, id + '.json');
    for (const suffix of ['', '.bak', '.corrupt']) fs.rmSync(file + suffix, { force: true });
    this.records.delete(id);
    this.unreadable.delete(id);
    this.recovered.delete(id);
  }
}

module.exports = { readRecords, writeRecord, deleteRecord, RecordArchive };
