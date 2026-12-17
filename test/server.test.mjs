import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRelayServer } from '../server.mjs';
import { cleanup, fakeGithubPayload, fakeWeatherPayload, makeTempTree } from './helpers.mjs';

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

function fakeAdapterServer(relay) {
  return http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/__observer/api/weather') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(fakeWeatherPayload()));
      return;
    }
    if (url.pathname === '/__observer/api/github') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(fakeGithubPayload()));
      return;
    }
    relay.handler(req, res);
  });
}

async function jsonFetch(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { response, text, json };
}

test('app server returns actionable JSON when an adapter route is not mounted', async (t) => {
  const tree = makeTempTree();
  const relay = createRelayServer({ dataDir: tree.dataDir, appRoot: tree.appRoot });
  const base = await listen(relay.server);
  t.after(async () => {
    await new Promise((resolve) => relay.server.close(resolve));
    cleanup(tree.root);
  });

  const result = await jsonFetch(base, '/__observer/api/weather?latitude=29.85&longitude=77.89');
  assert.equal(result.response.status, 404);
  assert.equal(result.json.code, 'ADAPTER_ROUTE_MISSING');
  assert.match(result.json.message, /never substitutes/i);
  assert.equal(result.json.adapter, 'weather');
});

test('browser-style HTTP flow produces a verified artifact and labelled exports', async (t) => {
  const tree = makeTempTree();
  const relay = createRelayServer({ dataDir: tree.dataDir, appRoot: tree.appRoot });
  const server = fakeAdapterServer(relay);
  const base = await listen(server);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    cleanup(tree.root);
  });

  const created = await jsonFetch(base, '/api/runs', {
    method: 'POST',
    body: JSON.stringify({ mode: 'live' })
  });
  assert.equal(created.response.status, 201);
  const id = created.json.run.id;

  let state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  assert.equal(state.json.run.tasks[0].status, 'done');

  state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  assert.ok(state.json.action);
  const weather = await jsonFetch(base, state.json.action.url);
  assert.equal(weather.response.status, 200);

  state = await jsonFetch(base, `/api/runs/${id}/observe`, {
    method: 'POST',
    body: JSON.stringify({
      dispatchId: state.json.action.dispatchId,
      httpStatus: weather.response.status,
      body: weather.text,
      contentType: weather.response.headers.get('content-type'),
      latencyMs: 12
    })
  });
  assert.equal(state.json.run.evidence.weather.mode, 'LIVE');

  state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  assert.equal(state.json.action.adapter, 'github');
  const github = await jsonFetch(base, state.json.action.url);
  state = await jsonFetch(base, `/api/runs/${id}/observe`, {
    method: 'POST',
    body: JSON.stringify({
      dispatchId: state.json.action.dispatchId,
      httpStatus: github.response.status,
      body: github.text,
      contentType: github.response.headers.get('content-type'),
      latencyMs: 9
    })
  });

  state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  assert.equal(state.json.run.status, 'complete');
  assert.equal(state.json.run.artifactStatus, 'VERIFIED');
  assert.equal(state.json.run.plan.venue, 'outdoors');
  assert.equal(state.json.run.ledger.weather + state.json.run.ledger.github, 2);

  const markdown = await fetch(`${base}/api/runs/${id}/export.md`);
  assert.match(markdown.headers.get('content-type'), /text\/markdown/);
  assert.match(markdown.headers.get('content-disposition'), /attachment/);
  const markdownText = await markdown.text();
  assert.match(markdownText, /Weather — LIVE/);
  assert.match(markdownText, /not a forecast/i);

  const exported = await jsonFetch(base, `/api/runs/${id}/export.json`);
  assert.equal(exported.json.run.id, id);
  assert.equal(exported.json.run.plan.externalNumbers.length, 4);
});

test('static app is self-contained and has a strict CSP', async (t) => {
  const tree = makeTempTree();
  const relay = createRelayServer({ dataDir: tree.dataDir, appRoot: tree.appRoot });
  const base = await listen(relay.server);
  t.after(async () => {
    await new Promise((resolve) => relay.server.close(resolve));
    cleanup(tree.root);
  });

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /connect-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  const html = await page.text();
  assert.match(html, /Relay/);
  assert.match(html, /\/app\.js/);
  assert.doesNotMatch(html, /https?:\/\/[^"']+\.(js|css)/);

  const appJs = await fetch(`${base}/app.js`);
  assert.equal(appJs.status, 200);
  assert.match(appJs.headers.get('content-type'), /javascript/);

  const config = await jsonFetch(base, '/api/config');
  assert.equal(config.json.credentialsRequired, false);
  assert.equal(config.json.replayBundled, false);
  assert.equal(config.json.quotaPerHour, 30);
  assert.equal(config.json.budget.weather.limit, 30);
  assert.equal(config.json.budget.github.usedLastHour, 0);
  assert.match(config.json.adapters.weather.path, /^\/__observer\/api\/weather\?/);
});

test('invalid input and unknown routes fail without crashing', async (t) => {
  const tree = makeTempTree();
  const relay = createRelayServer({ dataDir: tree.dataDir, appRoot: tree.appRoot });
  const base = await listen(relay.server);
  t.after(async () => {
    await new Promise((resolve) => relay.server.close(resolve));
    cleanup(tree.root);
  });

  const badMode = await jsonFetch(base, '/api/runs', {
    method: 'POST',
    body: JSON.stringify({ mode: 'production' })
  });
  assert.equal(badMode.response.status, 400);
  assert.equal(badMode.json.code, 'BAD_MODE');

  const badJson = await jsonFetch(base, '/api/runs', { method: 'POST', body: '{' });
  assert.equal(badJson.response.status, 400);
  assert.equal(badJson.json.code, 'BAD_JSON');

  const missing = await jsonFetch(base, '/api/runs/run_ffffffffffff');
  assert.equal(missing.response.status, 404);
  const traversal = await jsonFetch(base, '/server.mjs');
  assert.equal(traversal.response.status, 404);
  const apiMissing = await jsonFetch(base, '/api/nope');
  assert.equal(apiMissing.response.status, 404);
});

test('a process restart turns an in-flight run into an explicit reconciliation state', async (t) => {
  const tree = makeTempTree();
  const firstRelay = createRelayServer({ dataDir: tree.dataDir, appRoot: tree.appRoot });
  const firstServer = fakeAdapterServer(firstRelay);
  const firstBase = await listen(firstServer);
  t.after(() => cleanup(tree.root));

  const created = await jsonFetch(firstBase, '/api/runs', {
    method: 'POST',
    body: JSON.stringify({ mode: 'live' })
  });
  const id = created.json.run.id;
  await jsonFetch(firstBase, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  const dispatched = await jsonFetch(firstBase, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  assert.ok(dispatched.json.action);
  await new Promise((resolve) => firstServer.close(resolve));

  const secondRelay = createRelayServer({ dataDir: tree.dataDir, appRoot: tree.appRoot });
  const secondBase = await listen(secondRelay.server);
  t.after(async () => {
    await new Promise((resolve) => secondRelay.server.close(resolve));
  });

  const recovered = await jsonFetch(secondBase, `/api/runs/${id}`);
  assert.equal(recovered.json.run.status, 'reconcile');
  assert.equal(recovered.json.run.pending.uncertain, true);
  assert.equal(recovered.json.run.ledger.weather, 1);

  const retried = await jsonFetch(secondBase, `/api/runs/${id}/reconcile`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'retry' })
  });
  assert.equal(retried.json.run.status, 'running');
  const next = await jsonFetch(secondBase, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  assert.equal(next.json.action.adapter, 'weather');
  assert.equal(next.json.run.ledger.weather, 2);
});

test('two live runs remain isolated over HTTP', async (t) => {
  const tree = makeTempTree();
  const relay = createRelayServer({ dataDir: tree.dataDir, appRoot: tree.appRoot });
  const base = await listen(relay.server);
  t.after(async () => {
    await new Promise((resolve) => relay.server.close(resolve));
    cleanup(tree.root);
  });

  const first = await jsonFetch(base, '/api/runs', { method: 'POST', body: JSON.stringify({ mode: 'live' }) });
  const second = await jsonFetch(base, '/api/runs', { method: 'POST', body: JSON.stringify({ mode: 'drill' }) });
  await jsonFetch(base, `/api/runs/${first.json.run.id}/tick`, { method: 'POST', body: '{}' });

  const other = await jsonFetch(base, `/api/runs/${second.json.run.id}`);
  assert.equal(other.json.run.mode, 'drill');
  assert.equal(other.json.run.tasks[0].status, 'queued');
  assert.equal(other.json.run.evidence.weather, null);
});

test('pause, reload and resume over HTTP keep two calls and verify no repeated work', async (t) => {
  const tree = makeTempTree();
  const relay = createRelayServer({ dataDir: tree.dataDir, appRoot: tree.appRoot });
  const server = fakeAdapterServer(relay);
  const base = await listen(server);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    cleanup(tree.root);
  });

  const created = await jsonFetch(base, '/api/runs', {
    method: 'POST',
    body: JSON.stringify({ mode: 'live' })
  });
  const id = created.json.run.id;

  await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  const paused = await jsonFetch(base, `/api/runs/${id}/pause`, { method: 'POST', body: '{}' });
  assert.equal(paused.json.run.status, 'paused');
  assert.equal(paused.json.run.tasks[0].status, 'done');

  const reloaded = await jsonFetch(base, `/api/runs/${id}`);
  assert.equal(reloaded.json.run.status, 'paused');
  assert.equal(reloaded.json.run.tasks[0].status, 'done');
  assert.equal(reloaded.json.run.ledger.weather + reloaded.json.run.ledger.github, 0);

  const resumed = await jsonFetch(base, `/api/runs/${id}/resume`, { method: 'POST', body: '{}' });
  assert.equal(resumed.json.run.status, 'running');
  assert.equal(resumed.json.run.resumeMarkers.length, 1);

  let state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  assert.equal(state.json.action.adapter, 'weather');
  const weather = await jsonFetch(base, state.json.action.url);
  state = await jsonFetch(base, `/api/runs/${id}/observe`, {
    method: 'POST',
    body: JSON.stringify({
      dispatchId: state.json.action.dispatchId,
      httpStatus: weather.response.status,
      body: weather.text,
      contentType: weather.response.headers.get('content-type'),
      latencyMs: 11
    })
  });

  state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  assert.equal(state.json.action.adapter, 'github');
  const github = await jsonFetch(base, state.json.action.url);
  state = await jsonFetch(base, `/api/runs/${id}/observe`, {
    method: 'POST',
    body: JSON.stringify({
      dispatchId: state.json.action.dispatchId,
      httpStatus: github.response.status,
      body: github.text,
      contentType: github.response.headers.get('content-type'),
      latencyMs: 8
    })
  });

  state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });
  state = await jsonFetch(base, `/api/runs/${id}/tick`, { method: 'POST', body: '{}' });

  assert.equal(state.json.run.status, 'complete');
  assert.equal(state.json.run.artifactStatus, 'VERIFIED');
  assert.equal(state.json.run.ledger.weather, 1);
  assert.equal(state.json.run.ledger.github, 1);
  assert.equal(state.json.run.resumeMarkers.length, 1);
  const resumeCheck = state.json.run.verification.checks.find((check) => check.id === 'resume');
  assert.ok(resumeCheck);
  assert.equal(resumeCheck.pass, true);
  assert.equal(state.json.run.tasks.find((task) => task.id === 'brief.validate').attempts, 1);

  const markdown = await fetch(`${base}/api/runs/${id}/export.md`);
  assert.match(await markdown.text(), /Completed tasks survived every resume/);
});
