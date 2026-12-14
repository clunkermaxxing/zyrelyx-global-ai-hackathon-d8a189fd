import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOUR = 60 * 60 * 1000;

function iso(ms) {
  return new Date(ms).toISOString();
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Best effort cleanup only.
    }
    throw error;
  }
}

export function assertOutsideApp(dataDir, appRoot) {
  const relative = path.relative(path.resolve(appRoot), path.resolve(dataDir));
  const inside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  if (inside) {
    throw new Error('DATA_DIR must be outside the project tree; persistent state may not live in the app directory.');
  }
}

export class Store {
  constructor({ dataDir, appRoot, now = () => Date.now() }) {
    this.now = now;
    this.dataDir = path.resolve(
      dataDir || process.env.DATA_DIR || path.join(os.tmpdir(), 'relay-data')
    );
    this.appRoot = path.resolve(appRoot || process.cwd());
    assertOutsideApp(this.dataDir, this.appRoot);

    this.runsDir = path.join(this.dataDir, 'runs');
    this.cacheFile = path.join(this.dataDir, 'cache.json');
    this.ledgerFile = path.join(this.dataDir, 'event-ledger.json');

    fs.mkdirSync(this.runsDir, { recursive: true, mode: 0o700 });
    this.cache = readJson(this.cacheFile, {});
    this.ledger = readJson(this.ledgerFile, { calls: { weather: [], github: [] } });
    if (!this.ledger.calls) this.ledger.calls = { weather: [], github: [] };
    if (!Array.isArray(this.ledger.calls.weather)) this.ledger.calls.weather = [];
    if (!Array.isArray(this.ledger.calls.github)) this.ledger.calls.github = [];

    this.recoverInterruptedRuns();
  }

  runFile(id) {
    if (!/^run_[a-z0-9]{6,32}$/i.test(id)) {
      throw new Error('Invalid run id.');
    }
    return path.join(this.runsDir, `${id}.json`);
  }

  createRun(run) {
    writeJsonAtomic(this.runFile(run.id), run);
    return run;
  }

  getRun(id) {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.runFile(id), 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  saveRun(run) {
    run.revision = (Number.isInteger(run.revision) ? run.revision : 0) + 1;
    run.updatedAt = iso(this.now());
    writeJsonAtomic(this.runFile(run.id), run);
    return run;
  }

  listRuns() {
    let files = [];
    try {
      files = fs.readdirSync(this.runsDir);
    } catch {
      return [];
    }
    const runs = [];
    for (const file of files) {
      if (!/^run_[a-z0-9]{6,32}\.json$/i.test(file)) continue;
      const run = this.getRun(file.replace(/\.json$/, ''));
      if (run) runs.push(run);
    }
    runs.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
    return runs;
  }

  recoverInterruptedRuns() {
    for (const run of this.listRuns()) {
      if (run.status !== 'awaiting' || !run.pending) continue;
      run.pending.uncertain = true;
      run.status = 'reconcile';
      run.events = Array.isArray(run.events) ? run.events : [];
      run.events.push({
        at: iso(this.now()),
        type: 'interrupted',
        message:
          'The process restarted while an adapter request was in flight. Outcome is unknown; no automatic retry was attempted.'
      });
      this.saveRun(run);
    }
  }

  getCache(key, now = this.now()) {
    const entry = this.cache[key];
    if (!entry) return null;
    if (!Number.isFinite(entry.expiresAt) || entry.expiresAt <= now) {
      delete this.cache[key];
      this.persistCache();
      return null;
    }
    return entry;
  }

  setCache(key, { evidence, now = this.now(), ttlMs }) {
    this.cache[key] = {
      evidence,
      storedAt: iso(now),
      expiresAt: now + ttlMs
    };
    this.persistCache();
    return this.cache[key];
  }

  pruneCache(now = this.now()) {
    let changed = false;
    for (const [key, entry] of Object.entries(this.cache)) {
      if (!Number.isFinite(entry.expiresAt) || entry.expiresAt <= now) {
        delete this.cache[key];
        changed = true;
      }
    }
    if (changed) this.persistCache();
  }

  persistCache() {
    writeJsonAtomic(this.cacheFile, this.cache);
  }

  recordCall(adapter, now = this.now()) {
    if (!this.ledger.calls[adapter]) this.ledger.calls[adapter] = [];
    this.ledger.calls[adapter].push(now);
    this.pruneLedger(adapter, now);
    writeJsonAtomic(this.ledgerFile, this.ledger);
  }

  pruneLedger(adapter, now = this.now()) {
    const cutoff = now - HOUR;
    this.ledger.calls[adapter] = (this.ledger.calls[adapter] || []).filter((stamp) => stamp > cutoff);
  }

  countRecent(adapter, now = this.now()) {
    this.pruneLedger(adapter, now);
    return this.ledger.calls[adapter].length;
  }
}
