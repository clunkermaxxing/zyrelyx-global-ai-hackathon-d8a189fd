import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { RelayService, ServiceError } from '../lib/service.mjs';
import { cleanup, fakeGithubPayload, fakeWeatherPayload, makeTempTree } from './helpers.mjs';
import { exportMarkdown } from '../lib/engine.mjs';

function setup(t, start = Date.parse('2026-12-14T06:30:00.000Z')) {
  const tree = makeTempTree();
  t.after(() => cleanup(tree.root));
  let clock = start;
  const now = () => clock;
  const store = new Store({ dataDir: tree.dataDir, appRoot: tree.appRoot, now });
  const service = new RelayService({ store, now });
  return {
    tree,
    store,
    service,
    now,
    advance: (ms) => { clock += ms; },
    restart() {
      const nextStore = new Store({ dataDir: tree.dataDir, appRoot: tree.appRoot, now });
      return { store: nextStore, service: new RelayService({ store: nextStore, now }) };
    }
  };
}

async function observe(service, snapshot, action, payload = fakeWeatherPayload(), httpStatus = 200) {
  return service.observe(snapshot.run.id, {
    dispatchId: action.dispatchId,
    httpStatus,
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    contentType: 'application/json',
    latencyMs: 84
  });
}

async function completeLive(service) {
  let snapshot = service.createRun('live');
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await service.tick(snapshot.run.id);
  assert.ok(snapshot.action);
  snapshot = await observe(service, snapshot, snapshot.action, fakeWeatherPayload());
  snapshot = await service.tick(snapshot.run.id);
  assert.equal(snapshot.action.adapter, 'github');
  snapshot = await observe(service, snapshot, snapshot.action, fakeGithubPayload());
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await service.tick(snapshot.run.id);
  return snapshot;
}

test('full live flow counts two calls and verifies the artifact', async (t) => {
  const { service } = setup(t);
  const final = await completeLive(service);

  assert.equal(final.run.status, 'complete');
  assert.equal(final.run.artifactStatus, 'VERIFIED');
  assert.equal(final.run.ledger.weather, 1);
  assert.equal(final.run.ledger.github, 1);
  assert.equal(final.run.evidence.weather.mode, 'LIVE');
  assert.equal(final.run.evidence.weather.response.httpStatus, 200);
  assert.equal(final.run.plan.venue, 'outdoors');
  assert.equal(final.budget.weather.usedLastHour, 1);
  assert.match(exportMarkdown(final.run), /Verified|VERIFIED/);
});

test('concurrent ticks produce one dispatch and one counted call', async (t) => {
  const { service } = setup(t);
  let snapshot = service.createRun('live');
  snapshot = await service.tick(snapshot.run.id);
  const [left, right] = await Promise.all([
    service.tick(snapshot.run.id),
    service.tick(snapshot.run.id)
  ]);
  const actions = [left.action, right.action].filter(Boolean);
  assert.equal(actions.length, 1);
  const run = left.action ? left.run : right.run;
  assert.equal(run.status, 'awaiting');
  assert.equal(run.ledger.weather, 1);
});

test('pause persists across a process restart and resume does not repeat work', async (t) => {
  const { service, restart, advance } = setup(t);
  let snapshot = service.createRun('live');
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await service.pause(snapshot.run.id);
  assert.equal(snapshot.run.status, 'paused');
  assert.equal(snapshot.run.ledger.weather, 0);

  advance(5000);
  const second = restart();
  const restored = second.service.getRun(snapshot.run.id);
  assert.equal(restored.run.status, 'paused');
  assert.equal(restored.run.tasks[0].status, 'done');
  assert.equal(restored.run.ledger.weather, 0);

  let resumed = await second.service.resume(snapshot.run.id);
  assert.equal(resumed.run.status, 'running');
  resumed = await second.service.tick(snapshot.run.id);
  assert.equal(resumed.action.adapter, 'weather');
  assert.equal(resumed.run.ledger.weather, 1);
});

test('pause during an in-flight request waits for the result, then pauses', async (t) => {
  const { service } = setup(t);
  let snapshot = service.createRun('live');
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await service.tick(snapshot.run.id);
  const action = snapshot.action;

  const paused = await service.pause(snapshot.run.id);
  assert.equal(paused.run.status, 'awaiting');
  assert.equal(paused.run.pauseRequested, true);

  const settled = await observe(service, snapshot, action);
  assert.equal(settled.run.status, 'paused');
  assert.equal(settled.run.evidence.weather.mode, 'LIVE');
  assert.equal(settled.run.ledger.weather, 1);
});

test('cache reuse is labelled CACHED and spends no new call', async (t) => {
  const { service } = setup(t);
  const first = await completeLive(service);
  assert.equal(first.run.evidence.weather.mode, 'LIVE');

  let second = service.createRun('live');
  second = await service.tick(second.run.id);
  second = await service.tick(second.run.id);
  assert.equal(second.action, undefined);
  assert.equal(second.run.evidence.weather.mode, 'CACHED');
  assert.equal(second.run.ledger.weather, 0);
  assert.equal(second.run.tasks.find((task) => task.id === 'weather.fetch').status, 'done');
  assert.equal(second.budget.weather.usedLastHour, 1);
});

test('shared hourly quota blocks before dispatch without incrementing the run ledger', async (t) => {
  const { service, store, now } = setup(t);
  for (let index = 0; index < 30; index += 1) store.recordCall('weather', now());

  let snapshot = service.createRun('live');
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await service.tick(snapshot.run.id);
  assert.equal(snapshot.run.status, 'blocked');
  assert.equal(snapshot.run.blocked.code, 'QUOTA_EXHAUSTED');
  assert.equal(snapshot.run.ledger.weather, 0);
  assert.equal(snapshot.run.pending, null);
  assert.equal(snapshot.action, undefined);
});

test('restart after dispatch requires explicit reconciliation and never auto-retries', async (t) => {
  const { service, restart, advance } = setup(t);
  let snapshot = service.createRun('live');
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await service.tick(snapshot.run.id);
  assert.ok(snapshot.action);

  advance(10000);
  const second = restart();
  const recovered = second.service.getRun(snapshot.run.id);
  assert.equal(recovered.run.status, 'reconcile');
  assert.equal(recovered.run.pending.uncertain, true);
  assert.equal(recovered.run.ledger.weather, 1);

  await assert.rejects(
    () => second.service.resume(snapshot.run.id),
    (error) => error instanceof ServiceError && error.code === 'RECONCILE_REQUIRED'
  );

  const retried = await second.service.reconcile(snapshot.run.id, 'retry');
  assert.equal(retried.run.status, 'running');
  const next = await second.service.tick(snapshot.run.id);
  assert.equal(next.action.adapter, 'weather');
  assert.equal(next.run.ledger.weather, 2);
});

test('404 fails visibly, skip continues, and the artifact stays INCOMPLETE', async (t) => {
  const { service } = setup(t);
  let snapshot = service.createRun('live');
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await observe(
    service,
    snapshot,
    snapshot.action,
    { error: true, code: 'ADAPTER_ROUTE_MISSING', message: 'No adapter mounted' },
    404
  );
  assert.equal(snapshot.run.status, 'blocked');
  assert.equal(snapshot.run.blocked.code, 'HTTP_404');
  assert.equal(snapshot.run.ledger.weather, 1);

  snapshot = await service.skip(snapshot.run.id);
  snapshot = await service.tick(snapshot.run.id);
  assert.equal(snapshot.action.adapter, 'github');
  snapshot = await observe(service, snapshot, snapshot.action, fakeGithubPayload());
  snapshot = await service.tick(snapshot.run.id);
  snapshot = await service.tick(snapshot.run.id);

  assert.equal(snapshot.run.status, 'complete');
  assert.equal(snapshot.run.artifactStatus, 'INCOMPLETE');
  assert.equal(snapshot.run.plan.venue, 'undetermined');
  assert.equal(snapshot.run.plan.repo.name, 'node');
  assert.equal(snapshot.run.ledger.weather + snapshot.run.ledger.github, 2);
  assert.match(exportMarkdown(snapshot.run), /INCOMPLETE/);
});

test('attempt limit stops a retry loop and leaves skip available', async (t) => {
  const { service } = setup(t);
  let snapshot = service.createRun('live');
  snapshot = await service.tick(snapshot.run.id);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    snapshot = await service.tick(snapshot.run.id);
    assert.ok(snapshot.action, `expected action on attempt ${attempt + 1}`);
    snapshot = await observe(service, snapshot, snapshot.action, 'upstream failure', 503);
    assert.equal(snapshot.run.status, 'blocked');
    if (attempt < 2) snapshot = await service.retry(snapshot.run.id);
  }

  assert.equal(snapshot.run.tasks.find((task) => task.id === 'weather.fetch').attempts, 3);
  await assert.rejects(
    () => service.retry(snapshot.run.id),
    (error) => error instanceof ServiceError && error.code === 'ATTEMPT_LIMIT'
  );
  snapshot = await service.skip(snapshot.run.id);
  assert.equal(snapshot.run.status, 'running');
});

test('mechanism drill completes with zero adapter calls and no evidence', async (t) => {
  const { service } = setup(t);
  let snapshot = service.createRun('drill');
  for (let step = 0; step < 8; step += 1) {
    if (snapshot.run.status === 'complete') break;
    snapshot = await service.tick(snapshot.run.id);
  }
  assert.equal(snapshot.run.status, 'complete');
  assert.equal(snapshot.run.artifactStatus, 'DRILL');
  assert.equal(snapshot.run.ledger.weather + snapshot.run.ledger.github, 0);
  assert.equal(snapshot.run.evidence.weather, null);
  assert.equal(snapshot.run.evidence.github, null);
  assert.equal(snapshot.action, undefined);
  assert.equal(snapshot.run.artifact.kind, 'drill');
  assert.equal(snapshot.run.artifact.schedule.length, 5);
});

test('two runs are isolated and the second cannot see the first evidence', async (t) => {
  const { service } = setup(t);
  const first = await completeLive(service);
  const second = service.createRun('live');
  assert.notEqual(first.run.id, second.run.id);
  assert.equal(second.run.status, 'idle');
  assert.equal(second.run.evidence.weather, null);
  assert.equal(second.run.ledger.weather, 0);
});
