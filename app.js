const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const ICONS = {
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5l11 7-11 7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 5v14M15 5v14"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l4 4L19 6"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>',
  dot: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="4"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18h9a4 4 0 0 0 .5-8A6 6 0 0 0 5 9a4.5 4.5 0 0 0 2 9z"/></svg>',
  repo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.1"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11a8 8 0 0 1 13.5-5L20 8"/><path d="M20 3v5h-5"/><path d="M20 13a8 8 0 0 1-13.5 5L4 16"/><path d="M4 21v-5h5"/></svg>'
};

const STATUS_LABELS = {
  idle: 'Ready',
  running: 'Running',
  paused: 'Paused',
  awaiting: 'Awaiting adapter',
  blocked: 'Blocked',
  reconcile: 'Needs reconciliation',
  complete: 'Complete'
};

const TASK_LABELS = {
  queued: 'Queued',
  running: 'Running',
  awaiting: 'Awaiting',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  unknown: 'Unknown'
};

const TASK_GLYPHS = {
  queued: '○',
  running: '◌',
  awaiting: '◌',
  done: '✓',
  failed: '×',
  skipped: '–',
  unknown: '?'
};

const app = {
  run: null,
  config: null,
  configError: false,
  snapshot: null,
  recent: [],
  busy: false,
  inFlight: false,
  loop: 0,
  error: null
};

function icon(name) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = ICONS[name] || ICONS.dot;
  return span;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function append(parent, ...children) {
  for (const child of children) {
    if (child) parent.append(child);
  }
  return parent;
}

function fmtTime(value, includeDate = false) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const options = includeDate
    ? { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }
    : { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' };
  return `${new Intl.DateTimeFormat('en-GB', options).format(date)}${includeDate ? ' IST' : ''}`;
}

function fmtStamp(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium'
  }).format(date) + ' IST';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function announce(message) {
  const node = $('#run-summary');
  if (node) node.textContent = message;
}

function applySnapshot(data) {
  if (!data || !data.run) return;
  if (
    !app.run ||
    data.run.id !== app.run.id ||
    data.run.revision >= app.run.revision
  ) {
    app.run = data.run;
    app.snapshot = data;
    app.error = null;
  }
}

async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(data.message || `Request failed with HTTP ${response.status}.`);
    error.code = data.code || 'HTTP_ERROR';
    error.hint = data.hint || null;
    throw error;
  }
  return data;
}

function showError(error) {
  app.error = error;
  announce(`${error.code ? `${error.code}: ` : ''}${error.message}${error.hint ? ` ${error.hint}` : ''}`);
  render();
}

function totalCalls() {
  if (!app.run) return 0;
  return (app.run.ledger?.weather || 0) + (app.run.ledger?.github || 0);
}

function isAdapterFailure(run) {
  if (!run || !run.blocked) return false;
  return ['HTTP_404', 'HTML_RESPONSE', 'NETWORK_ERROR', 'INVALID_JSON', 'WEATHER_FIELDS_MISSING', 'GITHUB_FIELDS_MISSING', 'EMPTY_BODY', 'ADAPTER_ERROR'].includes(run.blocked.code);
}

function init() {
  bindControls();
  updateClock();
  setInterval(updateClock, 30000);
  boot();
}

function updateClock() {
  const value = app.snapshot?.serverNow || new Date().toISOString();
  $('#server-clock').textContent = fmtStamp(value);
  $('#server-clock').title = app.snapshot?.serverNow ? 'Latest server timestamp' : 'Browser clock until a server snapshot arrives';
}

function bindControls() {
  $('#btn-live').addEventListener('click', () => startRun('live'));
  $('#btn-drill').addEventListener('click', () => startRun('drill'));
  $('#btn-pause').addEventListener('click', pauseRun);
  $('#btn-resume').addEventListener('click', resumeRun);
  $('#btn-retry').addEventListener('click', retryRun);
  $('#btn-skip').addEventListener('click', skipRun);
  $('#btn-reconcile-retry').addEventListener('click', () => reconcileRun('retry'));
  $('#btn-reconcile-skip').addEventListener('click', () => reconcileRun('skip'));
  $('#btn-reconcile-abandon').addEventListener('click', () => reconcileRun('abandon'));
  $('#btn-new').addEventListener('click', newRun);
  window.addEventListener('pagehide', () => {
    if (app.inFlight && app.run) {
      const payload = JSON.stringify({});
      fetch(`/api/runs/${app.run.id}/detach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true
      }).catch(() => {});
      app.inFlight = false;
    }
  });
}

async function boot() {
  try {
    app.config = await api('GET', '/api/config');
    app.configError = false;
    renderConfig();
  } catch (error) {
    app.configError = true;
    showError(error);
  }

  const id = new URLSearchParams(location.search).get('run');
  await refreshRecent();

  if (id) {
    await loadRun(id, true);
  } else {
    render();
  }
}

async function refreshRecent() {
  try {
    const recent = await api('GET', '/api/runs');
    app.recent = recent.runs || [];
  } catch {
    app.recent = [];
  }
}

async function loadRun(id, onLoad = false) {
  try {
    const data = await api('GET', `/api/runs/${encodeURIComponent(id)}`);
    applySnapshot(data);
    if (onLoad && app.run?.status === 'awaiting') {
      const detached = await api('POST', `/api/runs/${app.run.id}/detach`, {});
      applySnapshot(detached);
    }
    render();
    if (app.run?.status === 'running' || app.run?.status === 'idle') drive();
  } catch (error) {
    showError(error);
  }
}

async function refreshRun() {
  if (!app.run) return;
  try {
    const data = await api('GET', `/api/runs/${app.run.id}`);
    applySnapshot(data);
    render();
  } catch (error) {
    showError(error);
  }
}

async function startRun(mode) {
  if (app.busy) return;
  app.busy = true;
  app.error = null;
  app.loop += 1;
  renderControls();
  try {
    const data = await api('POST', '/api/runs', { mode });
    applySnapshot(data);
    history.replaceState(null, '', `?run=${encodeURIComponent(data.run.id)}`);
    render();
    drive();
  } catch (error) {
    showError(error);
  } finally {
    app.busy = false;
    renderControls();
  }
}

async function drive() {
  if (!app.run) return;
  const token = ++app.loop;
  while (token === app.loop && app.run) {
    const status = app.run.status;
    if (['paused', 'blocked', 'reconcile', 'complete'].includes(status)) break;
    if (app.inFlight) break;
    let data;
    try {
      data = await api('POST', `/api/runs/${app.run.id}/tick`, {});
    } catch (error) {
      showError(error);
      break;
    }
    applySnapshot(data);
    render();
    if (data.action) {
      await performAction(data.action);
      if (app.run?.status === 'paused' || app.run?.status === 'blocked' || app.run?.status === 'reconcile') break;
      continue;
    }
    if (app.run.status === 'awaiting') break;
    if (app.run.status === 'running') await sleep(420);
  }
}

async function performAction(action) {
  app.inFlight = true;
  announce(`Fetching ${action.url} from this origin. One call is already counted.`);
  render();
  let response = null;
  let body = '';
  let httpStatus = 0;
  let contentType = '';
  let networkError = '';
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(action.timeoutMs) || 12000);
  try {
    response = await fetch(action.url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store'
    });
    httpStatus = response.status;
    contentType = response.headers.get('content-type') || '';
    body = await response.text();
    if (body.length > 160000) body = body.slice(0, 160000);
  } catch (error) {
    networkError = error?.name === 'AbortError' ? 'Request timed out after 12 seconds.' : String(error?.message || error);
  } finally {
    clearTimeout(timer);
  }
  const latencyMs = Math.round(performance.now() - started);

  try {
    const data = await api('POST', `/api/runs/${app.run.id}/observe`, {
      dispatchId: action.dispatchId,
      httpStatus,
      body,
      contentType,
      latencyMs,
      networkError
    });
    applySnapshot(data);
  } catch (error) {
    showError(error);
  } finally {
    app.inFlight = false;
    render();
  }
}

async function pauseRun() {
  if (!app.run || app.busy) return;
  app.busy = true;
  renderControls();
  try {
    const data = await api('POST', `/api/runs/${app.run.id}/pause`, {});
    applySnapshot(data);
    render();
    if (app.inFlight) announce('Pause requested. Waiting for the in-flight request to settle before stopping.');
  } catch (error) {
    showError(error);
  } finally {
    app.busy = false;
    renderControls();
  }
}

async function resumeRun() {
  if (!app.run || app.busy) return;
  app.busy = true;
  app.error = null;
  renderControls();
  try {
    const data = await api('POST', `/api/runs/${app.run.id}/resume`, {});
    applySnapshot(data);
    render();
    drive();
  } catch (error) {
    showError(error);
  } finally {
    app.busy = false;
    renderControls();
  }
}

async function retryRun() {
  if (!app.run || app.busy) return;
  app.busy = true;
  app.error = null;
  renderControls();
  try {
    const data = await api('POST', `/api/runs/${app.run.id}/retry`, {});
    applySnapshot(data);
    render();
    drive();
  } catch (error) {
    showError(error);
  } finally {
    app.busy = false;
    renderControls();
  }
}

async function skipRun() {
  if (!app.run || app.busy) return;
  app.busy = true;
  app.error = null;
  renderControls();
  try {
    const data = await api('POST', `/api/runs/${app.run.id}/skip`, {});
    applySnapshot(data);
    render();
    drive();
  } catch (error) {
    showError(error);
  } finally {
    app.busy = false;
    renderControls();
  }
}

async function reconcileRun(decision) {
  if (!app.run || app.busy) return;
  app.busy = true;
  app.error = null;
  renderControls();
  try {
    const data = await api('POST', `/api/runs/${app.run.id}/reconcile`, { decision });
    applySnapshot(data);
    render();
    if (app.run.status === 'running') drive();
  } catch (error) {
    showError(error);
  } finally {
    app.busy = false;
    renderControls();
  }
}

async function newRun() {
  app.run = null;
  app.snapshot = null;
  app.error = null;
  app.loop += 1;
  history.replaceState(null, '', location.pathname);
  render();
  await refreshRecent();
  render();
}

function renderConfig() {
  const chip = $('#config-chip');
  if (!chip) return;
  if (!app.config) {
    chip.textContent = app.configError
      ? 'config unavailable — reload to retry'
      : 'checking config…';
    const status = $('#credential-status');
    if (status) status.textContent = app.configError ? 'config unavailable' : 'checking credentials';
    return;
  }
  chip.textContent = `configured · 0 secrets · ${app.config.replayBundled ? 'replay present' : 'no replay bundled'}`;
  const status = $('#credential-status');
  if (status) {
    status.textContent = app.config.credentialsRequired ? 'credentials required' : '0 credentials';
  }
}

function render() {
  renderConfig();
  renderStatus();
  renderControls();
  renderSummary();
  renderLedger();
  renderTasks();
  renderEvents();
  renderBlocked();
  renderReconcile();
  renderPausedNote();
  renderArtifact();
  renderRecent();
  updateClock();
  $('#app-status').textContent = app.run ? `${app.run.mode} run` : 'prototype';
}

function renderStatus() {
  const chip = $('#status-chip');
  const status = app.run?.status || 'idle';
  chip.className = `status-chip status-${status}`;
  $('#status-text').textContent = STATUS_LABELS[status] || status;
}

function renderControls() {
  const hasRun = Boolean(app.run);
  const status = app.run?.status || 'none';
  const show = (selector, visible, disabled = false) => {
    const node = $(selector);
    if (!node) return;
    node.hidden = !visible;
    node.disabled = Boolean(disabled);
  };

  show('#btn-live', !hasRun, app.busy);
  show('#btn-drill', !hasRun || status === 'blocked', app.busy);
  show('#btn-pause', hasRun && ['running', 'idle', 'awaiting'].includes(status), app.busy || app.run?.pauseRequested);
  show('#btn-resume', hasRun && status === 'paused', app.busy);
  show('#btn-retry', hasRun && status === 'blocked', app.busy);
  show('#btn-skip', hasRun && status === 'blocked', app.busy);
  show('#btn-reconcile-retry', hasRun && status === 'reconcile', app.busy);
  show('#btn-reconcile-skip', hasRun && status === 'reconcile', app.busy);
  show('#btn-reconcile-abandon', hasRun && status === 'reconcile', app.busy);
  show('#btn-new', hasRun && !['running', 'awaiting', 'reconcile'].includes(status), app.busy);

  const pause = $('#btn-pause');
  if (pause) pause.textContent = app.run?.pauseRequested ? 'Pause requested…' : 'Pause at boundary';
  if (app.inFlight) {
    const resume = $('#btn-resume');
    if (resume) resume.disabled = true;
  }
}

function renderSummary() {
  const node = $('#run-summary');
  const run = app.run;
  if (!run) {
    node.textContent = app.error
      ? `${app.error.code ? `${app.error.code}: ` : ''}${app.error.message}${app.error.hint ? ` ${app.error.hint}` : ''}`
      : 'No run yet. Starting a live brief checks adapter availability only when it reaches that task. The drill never calls an adapter.';
    $('#run-id').textContent = 'no run id';
    return;
  }
  const done = run.tasks.filter((task) => task.status === 'done').length;
  const total = run.tasks.length;
  let text = '';
  switch (run.status) {
    case 'idle':
      text = 'Run created. Press Run or Resume to begin; no adapter has been called.';
      break;
    case 'running':
      text = `${done} of ${total} tasks complete. The next task starts from persisted server state.`;
      break;
    case 'awaiting':
      text = app.inFlight
        ? 'Waiting for the same-origin adapter response. This request is counted in the ledger.'
        : 'Awaiting an adapter result. If this page did not issue it, reload will mark the outcome unknown.';
      break;
    case 'paused':
      text = `Paused with ${done} of ${total} tasks complete. Reload this page; the run should restore here without repeating completed work.`;
      break;
    case 'blocked':
      text = `Stopped at ${run.blocked?.adapter || 'a task'}. No automatic retry. The ledger shows every call already spent.`;
      break;
    case 'reconcile':
      text = 'An in-flight request has an unknown outcome. Choose retry, skip the source, or abandon. Relay will not guess.';
      break;
    case 'complete':
      text = `Complete. Artifact status: ${run.artifactStatus || 'not produced'}. Total adapter calls in this run: ${totalCalls()}.`;
      break;
    default:
      text = `Run status: ${run.status}.`;
  }
  if (app.inFlight && run.status !== 'awaiting') {
    text = 'An adapter request is in flight from this page. Pause waits for it to settle before stopping.';
  }
  if (app.error) {
    text = `${app.error.code ? `${app.error.code}: ` : ''}${app.error.message}${app.error.hint ? ` ${app.error.hint}` : ''}`;
  }
  node.textContent = text;
  $('#run-id').textContent = run.id;
}

function renderLedger() {
  const run = app.run;
  const budget = app.snapshot?.budget || app.config?.budget;
  const weather = run?.ledger?.weather || 0;
  const github = run?.ledger?.github || 0;
  const formatBudget = (entry) =>
    entry && Number.isFinite(entry.usedLastHour) && Number.isFinite(entry.limit)
      ? `${entry.usedLastHour} / ${entry.limit} this hour`
      : 'not loaded';
  $('#ledger-weather').textContent = `${weather} call${weather === 1 ? '' : 's'}`;
  $('#ledger-github').textContent = `${github} call${github === 1 ? '' : 's'}`;
  $('#ledger-total').textContent = `${weather + github} call${weather + github === 1 ? '' : 's'}`;
  $('#budget-weather').textContent = formatBudget(budget?.weather);
  $('#budget-github').textContent = formatBudget(budget?.github);
}

const TASK_ICONS = {
  local: 'dot',
  weather: 'cloud',
  github: 'repo'
};

function renderTasks() {
  const list = $('#task-list');
  list.replaceChildren();
  if (!app.run) {
    append(list, el('li', 'task-empty', 'Start a run to create the task ledger.'));
    return;
  }
  app.run.tasks.forEach((task) => {
    const row = el('li', `task-row is-${task.status}`);
    const iconWrap = el('span', 'task-icon');
    const iconName = task.adapter ? TASK_ICONS[task.adapter] : TASK_ICONS.local;
    const iconNode = icon(iconName);
    iconWrap.append(...iconNode.childNodes);
    const main = el('div', 'task-main');
    append(main, el('p', 'task-title', task.title));
    if (task.detail) append(main, el('p', 'task-detail', task.detail));
    if (task.error) {
      append(main, el('p', 'task-error', `${task.error.code}: ${task.error.message}`));
    }
    const meta = el('div', 'task-meta');
    append(meta, el('span', `task-status status-${task.status}`, `${TASK_GLYPHS[task.status] || '·'} ${TASK_LABELS[task.status] || task.status}`));
    if (task.adapter) {
      append(meta, el('span', 'task-adapter', `GET /__observer/api/${task.adapter}`));
    }
    if (task.attempts > 0) {
      append(meta, el('span', 'task-adapter', `attempt ${task.attempts}`));
    }
    if (task.startedAt) {
      append(meta, el('span', 'task-adapter', `${fmtTime(task.startedAt)} → ${task.endedAt ? fmtTime(task.endedAt) : '…'}`));
    }
    append(row, iconWrap, main, meta);
    append(list, row);
  });
}

function renderEvents() {
  const wrap = $('#events-wrap');
  const list = $('#event-list');
  list.replaceChildren();
  const events = app.run?.events || [];
  $('#event-count').textContent = events.length ? `${events.length} events` : '';
  wrap.hidden = events.length === 0;
  for (const event of events.slice(-10).reverse()) {
    const item = el('li');
    append(item, el('time', 'mono', fmtTime(event.at)));
    append(item, el('span', '', event.message));
    append(list, item);
  }
}

function renderBlocked() {
  const run = app.run;
  const panel = $('#blocked-panel');
  if (!run?.blocked) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const blocked = run.blocked;
  $('#blocked-title').textContent = blocked.adapter
    ? `${blocked.adapter} adapter stopped the run`
    : 'Task stopped the run';
  $('#blocked-code').textContent = blocked.code;
  $('#blocked-message').textContent = blocked.message;
  $('#blocked-route').textContent = blocked.route ? `GET ${blocked.route}` : '';
  $('#blocked-hint').textContent = blocked.hint || '';
  $('#offline-home').hidden = !isAdapterFailure(run);
}

function renderPausedNote() {
  const note = $('#paused-note');
  if (!note) return;
  note.hidden = app.run?.status !== 'paused';
}

function renderReconcile() {
  const note = $('#reconcile-note');
  note.hidden = app.run?.status !== 'reconcile';
}

function renderRecent() {
  const wrap = $('#recent-wrap');
  const list = $('#recent-runs');
  list.replaceChildren();
  const show = !app.run && app.recent.length > 0;
  wrap.hidden = !show;
  if (!show) return;
  for (const run of app.recent.slice(0, 6)) {
    const button = el('button', 'recent-run');
    button.type = 'button';
    append(
      button,
      el('span', '', `${run.mode.toUpperCase()} · ${STATUS_LABELS[run.status] || run.status} · ${run.done}/${run.total} tasks`),
      el('span', 'mono', fmtTime(run.updatedAt))
    );
    button.addEventListener('click', () => {
      history.replaceState(null, '', `?run=${encodeURIComponent(run.id)}`);
      loadRun(run.id, true);
    });
    append(list, button);
  }
}

function badge(text, className) {
  return el('span', `artifact-badge ${className}`, text);
}

function artifactHead(title, badges, subtitle) {
  const head = el('div', 'artifact-head');
  const left = el('div');
  const badgeRow = el('div', 'artifact-badge-row');
  for (const item of badges) badgeRow.append(item);
  append(left, badgeRow, el('h2', '', title));
  if (subtitle) append(left, el('p', 'mono small', subtitle));
  append(head, left);
  return head;
}

function evidenceValue(value, label) {
  const wrap = el('div', 'evidence-value');
  append(wrap, el('strong', '', value));
  append(wrap, el('span', '', label));
  return wrap;
}

function renderWeatherEvidence(weather) {
  const card = el('article', 'evidence-card');
  const head = el('div', 'evidence-head');
  append(head, el('strong', '', 'Weather'), el('span', `evidence-mode mode-${weather.mode.toLowerCase()}`, weather.mode));
  append(card, head);
  const values = el('div', 'evidence-values');
  append(
    values,
    evidenceValue(
      `${weather.values.temperatureC}${weather.units.temperature ? ` ${weather.units.temperature}` : ''}`,
      weather.units.temperature ? 'temperature' : 'temperature · unit not reported'
    ),
    evidenceValue(
      `${weather.values.precipitationMm}${weather.units.precipitation ? ` ${weather.units.precipitation}` : ''}`,
      weather.units.precipitation ? 'precipitation' : 'precipitation · unit not reported'
    )
  );
  append(card, values);
  const meta = el('div', 'evidence-meta');
  append(meta, el('span', '', `Fetched ${fmtStamp(weather.fetchedAt)}`));
  append(meta, el('span', '', `Observation time ${weather.time || 'not reported'}`));
  append(meta, el('span', 'mono', `GET ${weather.request?.path || '/__observer/api/weather'}`));
  append(meta, el('span', '', `Response ${weather.response?.httpStatus ?? '—'} · ${weather.response?.bytes ?? '—'} bytes · sha256 ${String(weather.response?.sha256 || '').slice(0, 12)}…`));
  const source = el('a', '', 'Weather data by Open-Meteo.com');
  source.href = weather.source.url;
  source.target = '_blank';
  source.rel = 'noopener noreferrer';
  append(meta, source);
  if (weather.warnings?.length) append(meta, el('span', '', weather.warnings.join(' ')));
  append(card, meta);
  return card;
}

function renderRepoEvidence(repo) {
  const card = el('article', 'evidence-card');
  const head = el('div', 'evidence-head');
  append(head, el('strong', '', 'Repository case study'), el('span', `evidence-mode mode-${repo.mode.toLowerCase()}`, repo.mode));
  append(card, head);
  const values = el('div', 'evidence-values');
  append(
    values,
    evidenceValue(repo.stars ?? '—', 'stars'),
    evidenceValue(repo.issues ?? '—', 'open issues'),
    evidenceValue(repo.language || '—', 'language')
  );
  append(card, values);
  append(card, el('p', 'small', repo.description || 'No description returned by the API.'));
  const meta = el('div', 'evidence-meta');
  append(meta, el('span', 'mono', repo.fullName));
  append(meta, el('span', '', `Fetched ${fmtStamp(repo.fetchedAt)}`));
  const link = el('a', '', repo.htmlUrl || 'https://github.com/nodejs/node');
  link.href = repo.htmlUrl || 'https://github.com/nodejs/node';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  append(meta, link);
  append(card, meta);
  return card;
}

function verificationList(checks) {
  const list = el('ol', 'verification-list');
  for (const check of checks) {
    const item = el('li');
    append(item, el('span', `verify-icon ${check.pass ? 'pass' : 'fail'}`, check.pass ? '✓' : '×'));
    const text = el('span', '', check.label);
    if (check.detail) append(text, el('span', 'verify-detail', check.detail));
    append(item, text);
    append(list, item);
  }
  return list;
}

function renderLiveArtifact() {
  const body = $('#artifact-body');
  const run = app.run;
  const plan = run.plan;
  body.replaceChildren();
  if (!plan) {
    append(body, el('p', '', 'The run is complete but no plan was produced.'));
    return;
  }
  const evidenceModes = [plan.weather?.mode, plan.repo?.mode].filter(Boolean);
  const allLive = evidenceModes.length > 0 && evidenceModes.every((mode) => mode === 'LIVE');
  const allCached = evidenceModes.length > 0 && evidenceModes.every((mode) => mode === 'CACHED');
  const modeLabel = allLive
    ? 'LIVE evidence'
    : allCached
      ? 'CACHED evidence'
      : evidenceModes.length > 0
        ? 'Mixed evidence'
        : 'No adapter evidence';
  append(
    body,
    artifactHead(
      'Session plan',
      [
        badge(run.artifactStatus === 'VERIFIED' ? 'Verified artifact' : 'Incomplete artifact', run.artifactStatus === 'VERIFIED' ? 'badge-verified' : 'badge-incomplete'),
        badge(modeLabel, allLive ? 'badge-live' : '')
      ],
      `Run ${run.id} · external values, when present, carry a source and fetch time`
    )
  );

  if (plan.incomplete) {
    append(body, el('div', 'drill-banner', `INCOMPLETE — missing ${plan.missingSources.join(', ')}. No weather, star count, or schedule venue was invented.`));
  }

  const decision = el('div', 'decision-card');
  append(decision, el('p', 'mono label', 'Decision'));
  append(decision, el('span', 'venue', plan.venueLabel));
  append(decision, el('p', '', plan.venueReason));
  append(decision, el('p', 'rule-line', `Rule used: ${plan.rule}`));
  append(body, decision);

  const grid = el('div', 'artifact-grid');
  const scheduleCol = el('div');
  append(scheduleCol, el('p', 'mono label', '120-minute schedule'));
  const schedule = el('ol', 'schedule');
  for (const block of plan.schedule) {
    const item = el('li');
    const time = el('div', 'sched-time');
    append(time, document.createTextNode(`${fmtTime(block.startAt)}–${fmtTime(block.endAt)}`));
    append(time, el('span', '', `${block.minutes} min`));
    const detail = el('div');
    append(detail, el('strong', '', block.title));
    append(detail, el('p', '', block.detail));
    if (block.venueNote) append(detail, el('p', '', block.venueNote));
    append(item, time, detail);
    append(schedule, item);
  }
  append(scheduleCol, schedule);

  const evidenceCol = el('div');
  append(evidenceCol, el('p', 'mono label', 'Evidence'));
  if (plan.weather) append(evidenceCol, renderWeatherEvidence(plan.weather));
  if (plan.repo) append(evidenceCol, renderRepoEvidence(plan.repo));

  append(grid, scheduleCol, evidenceCol);
  append(body, grid);

  const numbers = el('div', 'artifact-block');
  append(numbers, el('p', 'mono label', 'Sourced external numbers'));
  const numberList = el('ul', 'plain-list');
  if (plan.externalNumbers.length === 0) {
    append(numberList, el('li', '', 'None recorded.'));
  }
  for (const number of plan.externalNumbers) {
    const item = el('li');
    append(item, el('span', '', `${number.label}: ${number.value}${number.unit ? ` ${number.unit}` : ' (unit not reported)'}`));
    append(item, el('span', 'small', `${number.sourceName} · ${number.mode} · fetched ${fmtStamp(number.fetchedAt)}`));
    append(numberList, item);
  }
  append(numbers, numberList);
  append(body, numbers);

  const verify = el('div', 'artifact-block');
  append(verify, el('p', 'mono label', 'Verification'));
  append(verify, verificationList(run.verification?.checks || []));
  append(body, verify);

  const caveats = el('div', 'artifact-block artifact-block-tight');
  append(caveats, el('p', 'mono label', 'Caveats'));
  const caveatList = el('ul', 'caveat-list');
  for (const caveat of plan.caveats) append(caveatList, el('li', '', caveat));
  append(caveats, caveatList);
  append(body, caveats);

  append(body, artifactActions(run));
}

function renderDrillArtifact() {
  const run = app.run;
  const artifact = run.artifact;
  const body = $('#artifact-body');
  body.replaceChildren();
  append(
    body,
    artifactHead(
      'Mechanism drill transcript',
      [badge('Drill · no external data', 'badge-drill')],
      `Run ${run.id} · local tasks only`
    )
  );
  append(body, el('div', 'drill-banner', artifact?.note || 'Drill transcript is not sealed yet.'));
  if (!artifact) {
    append(body, el('p', '', 'Resume the drill to finish the transcript.'));
    return;
  }

  const grid = el('div', 'artifact-grid');
  const casesCol = el('div');
  append(casesCol, el('p', 'mono label', 'Hypothetical rule cases'));
  const cases = el('ul', 'plain-list');
  for (const testCase of artifact.ruleCases) {
    const item = el('li');
    append(item, el('span', 'mono', testCase.label));
    append(item, el('span', 'small', `expected ${testCase.expected} · got ${testCase.actual}`));
    append(item, el('span', 'task-status status-done', testCase.matches ? 'match' : 'mismatch'));
    append(cases, item);
  }
  append(casesCol, cases);
  append(casesCol, el('p', 'small', 'These inputs are invented for arithmetic testing. They are not observations and must never be read as weather.'));

  const scheduleCol = el('div');
  append(scheduleCol, el('p', 'mono label', '120-minute skeleton'));
  const schedule = el('ol', 'schedule');
  for (const block of artifact.schedule) {
    const item = el('li');
    const time = el('div', 'sched-time');
    append(time, document.createTextNode(`${fmtTime(block.startAt)}–${fmtTime(block.endAt)}`));
    append(time, el('span', '', `${block.minutes} min`));
    const detail = el('div');
    append(detail, el('strong', '', block.title));
    append(detail, el('p', '', block.detail));
    append(item, time, detail);
    append(schedule, item);
  }
  append(scheduleCol, schedule);
  append(grid, casesCol, scheduleCol);
  append(body, grid);

  const verify = el('div', 'artifact-block');
  append(verify, el('p', 'mono label', 'Drill verification'));
  append(verify, verificationList(artifact.verification?.checks || []));
  append(body, verify);
  append(body, el('p', 'small', 'This proves server persistence, pause/reload/resume and the no-repeat ledger. It does not prove adapter availability.'));
  append(body, artifactActions(run));
}

function artifactActions(run) {
  const actions = el('div', 'artifact-actions');
  const md = el('a', 'btn btn-outline', 'Export Markdown');
  md.href = `/api/runs/${encodeURIComponent(run.id)}/export.md`;
  const json = el('a', 'btn btn-outline', 'Export JSON');
  json.href = `/api/runs/${encodeURIComponent(run.id)}/export.json`;
  append(actions, md, json);
  append(actions, el('span', 'small', 'Exports preserve LIVE / CACHED / DRILL labels and the call ledger.'));
  return actions;
}

function renderArtifact() {
  const section = $('#artifact-section');
  const run = app.run;
  if (!run || run.status !== 'complete') {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  if (run.mode === 'drill') renderDrillArtifact();
  else renderLiveArtifact();
}

document.addEventListener('DOMContentLoaded', init);
