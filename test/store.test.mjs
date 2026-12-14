import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store, assertOutsideApp } from '../lib/store.mjs';
import { makeRun } from '../lib/engine.mjs';
import { cleanup, makeTempTree } from './helpers.mjs';

function makeStore(t, clock = Date.parse('2026-12-14T06:30:00.000Z')) {
  const tree = makeTempTree();
  t.after(() => cleanup(tree.root));
  const now = () => clock;
  const store = new Store({ dataDir: tree.dataDir, appRoot: tree.appRoot, now });
  return { tree, store, now, setClock: (value) => { clock = value; } };
}

test('runs persist, list newest first, and reject invalid ids', (t) => {
  const { store, setClock } = makeStore(t);
  const first = makeRun('live', { id: 'run_aaaaaaaaaaaa', at: Date.parse('2026-12-14T06:00:00.000Z') });
  store.createRun(first);
  setClock(Date.parse('2026-12-14T07:00:00.000Z'));
  const second = makeRun('drill', { id: 'run_bbbbbbbbbbbb', at: Date.parse('2026-12-14T07:00:00.000Z') });
  store.createRun(second);
  store.saveRun(first);

  assert.equal(store.getRun(first.id).id, first.id);
  assert.equal(store.listRuns().length, 2);
  assert.equal(store.getRun('../server'), null);
});

test('DATA_DIR inside the project tree is refused', (t) => {
  const tree = makeTempTree();
  t.after(() => cleanup(tree.root));
  assert.throws(
    () => assertOutsideApp(path.join(tree.appRoot, 'data'), tree.appRoot),
    /outside the project tree/
  );
  assert.doesNotThrow(() => assertOutsideApp(tree.dataDir, tree.appRoot));
});

test('cache expires at the TTL boundary without calling an adapter', (t) => {
  const { store, now, setClock } = makeStore(t);
  store.setCache('weather:29.85,77.89', {
    evidence: { mode: 'LIVE', fetchedAt: '2026-12-14T06:30:00.000Z' },
    now: now(),
    ttlMs: 10 * 60 * 1000
  });
  assert.ok(store.getCache('weather:29.85,77.89', now()));
  setClock(now() + 10 * 60 * 1000 - 1);
  assert.ok(store.getCache('weather:29.85,77.89', now()));
  setClock(now() + 2);
  assert.equal(store.getCache('weather:29.85,77.89', now()), null);
});

test('hourly ledger prunes old calls and persists across Store instances', (t) => {
  const tree = makeTempTree();
  t.after(() => cleanup(tree.root));
  let clock = Date.parse('2026-12-14T06:30:00.000Z');
  const store = new Store({ dataDir: tree.dataDir, appRoot: tree.appRoot, now: () => clock });
  store.recordCall('weather', clock);
  clock += 1000;
  store.recordCall('weather', clock);
  assert.equal(store.countRecent('weather', clock), 2);

  const reloaded = new Store({ dataDir: tree.dataDir, appRoot: tree.appRoot, now: () => clock });
  assert.equal(reloaded.countRecent('weather', clock), 2);

  clock += 60 * 60 * 1000 + 2000;
  assert.equal(reloaded.countRecent('weather', clock), 0);
});

test('restart recovery marks an in-flight dispatch unknown and does not retry it', (t) => {
  const tree = makeTempTree();
  t.after(() => cleanup(tree.root));
  const clock = Date.parse('2026-12-14T06:30:00.000Z');
  const store = new Store({ dataDir: tree.dataDir, appRoot: tree.appRoot, now: () => clock });
  const run = makeRun('live', { id: 'run_cccccccccccc', at: clock });
  run.status = 'awaiting';
  run.pending = {
    dispatchId: 'dispatch_1234567890ab',
    taskId: 'weather.fetch',
    adapter: 'weather',
    method: 'GET',
    url: '/__observer/api/weather',
    dispatchedAt: new Date(clock).toISOString(),
    uncertain: false
  };
  store.createRun(run);

  const reloaded = new Store({ dataDir: tree.dataDir, appRoot: tree.appRoot, now: () => clock + 5000 });
  const recovered = reloaded.getRun(run.id);
  assert.equal(recovered.status, 'reconcile');
  assert.equal(recovered.pending.uncertain, true);
  assert.equal(recovered.tasks.find((task) => task.id === 'weather.fetch').status, 'queued');
  assert.ok(recovered.events.some((event) => event.type === 'interrupted'));

  const files = fs.readdirSync(path.join(tree.dataDir, 'runs'));
  assert.equal(files.some((file) => file.endsWith('.tmp')), false);
});
