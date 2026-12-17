import { randomBytes } from 'node:crypto';
import {
  adapterPath,
  cacheKey,
  GITHUB_SOURCE,
  hashCode,
  normalizeGithub,
  normalizeWeather,
  parseAdapterBody,
  WEATHER_SOURCE
} from './adapters.mjs';
import {
  exportJson,
  exportMarkdown,
  makeRun,
  runLocalTask,
  toIso
} from './engine.mjs';

export class ServiceError extends Error {
  constructor(code, message, status = 400, hint = null) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

function log(run, at, type, message) {
  run.events = Array.isArray(run.events) ? run.events : [];
  run.events.push({ at: toIso(at), type, message });
  if (run.events.length > 200) run.events.splice(0, run.events.length - 200);
}

function newId(prefix) {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

function hintForFailure(code) {
  if (code === 'HTTP_429') {
    return 'The adapter quota is exhausted. Wait for the rolling hour to clear; do not loop retries.';
  }
  if (code === 'HTTP_404' || code === 'HTML_RESPONSE' || code === 'NETWORK_ERROR') {
    return 'This deployment may not have the adapter mounted at this origin. See the setup panel; no credential is required. Retry spends a new call, or continue without this source.';
  }
  if (code === 'INVALID_JSON' || code === 'WEATHER_FIELDS_MISSING' || code === 'GITHUB_FIELDS_MISSING') {
    return 'The adapter response did not match the documented shape. Raw values were not used or filled in.';
  }
  return 'The run stopped at this task. Retry explicitly or continue without the source; the artifact will be marked INCOMPLETE.';
}

export class RelayService {
  constructor({
    store,
    now = () => Date.now(),
    cacheTtlMs = 10 * 60 * 1000,
    quotaPerHour = 30,
    maxAttempts = 3
  }) {
    this.store = store;
    this.now = now;
    this.cacheTtlMs = cacheTtlMs;
    this.quotaPerHour = quotaPerHour;
    this.maxAttempts = maxAttempts;
    this.locks = new Map();
  }

  withLock(id, fn) {
    const previous = this.locks.get(id) || Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    const guard = next.catch(() => {});
    this.locks.set(id, guard);
    guard.finally(() => {
      if (this.locks.get(id) === guard) this.locks.delete(id);
    });
    return next;
  }

  requireRun(id) {
    if (!/^run_[a-z0-9]{6,32}$/i.test(id)) {
      throw new ServiceError('RUN_NOT_FOUND', 'Run id is not valid.', 404);
    }
    const run = this.store.getRun(id);
    if (!run) throw new ServiceError('RUN_NOT_FOUND', 'Run not found.', 404);
    return run;
  }

  currentBudget(at = this.now()) {
    return {
      weather: { usedLastHour: this.store.countRecent('weather', at), limit: this.quotaPerHour },
      github: { usedLastHour: this.store.countRecent('github', at), limit: this.quotaPerHour }
    };
  }

  snapshot(run) {
    const at = this.now();
    return {
      run,
      serverNow: toIso(at),
      budget: {
        ...this.currentBudget(at),
        perRun: { ...run.ledger },
        maxAttemptsPerAdapter: this.maxAttempts
      },
      config: {
        cacheTtlMs: this.cacheTtlMs,
        quotaPerHour: this.quotaPerHour,
        maxAttempts: this.maxAttempts,
        replayBundled: false,
        credentialsRequired: false
      }
    };
  }

  listRuns() {
    return this.store.listRuns().map((run) => ({
      id: run.id,
      mode: run.mode,
      status: run.status,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      artifactStatus: run.artifactStatus,
      done: run.tasks.filter((task) => task.status === 'done').length,
      total: run.tasks.length
    }));
  }

  getRun(id) {
    return this.snapshot(this.requireRun(id));
  }

  createRun(mode = 'live') {
    if (mode !== 'live' && mode !== 'drill') {
      throw new ServiceError('BAD_MODE', 'Mode must be live or drill.', 400);
    }
    const at = this.now();
    const run = makeRun(mode, { id: newId('run'), at });
    this.store.createRun(run);
    return this.snapshot(run);
  }

  beginTask(run, task, at) {
    task.status = 'running';
    task.attempts += 1;
    task.startedAt = toIso(at);
    task.endedAt = null;
    task.error = null;
    log(run, at, 'task_started', `${task.title} started.`);
  }

  completeTask(run, task, at, detail) {
    task.status = 'done';
    task.endedAt = toIso(at);
    if (detail) task.detail = detail;
    log(run, at, 'task_done', `${task.title} completed.`);
  }

  block(run, task, at, code, message, extra = {}) {
    task.status = 'failed';
    task.endedAt = toIso(at);
    task.error = { code, message };
    run.pending = null;
    run.status = 'blocked';
    run.blocked = {
      taskId: task.id,
      adapter: task.adapter ?? null,
      code,
      message,
      hint: extra.hint || hintForFailure(code),
      route: extra.route || null,
      at: toIso(at)
    };
    log(run, at, 'blocked', `${task.title} blocked: ${code}. ${message}`);
  }

  async tick(id) {
    return this.withLock(id, () => {
      const run = this.requireRun(id);
      const at = this.now();

      if (run.status === 'idle') {
        run.status = 'running';
        log(run, at, 'run_started', 'Run started. Adapter calls remain zero until a fetch is dispatched.');
      }

      if (['paused', 'blocked', 'reconcile', 'complete', 'awaiting'].includes(run.status)) {
        return this.snapshot(run);
      }

      if (run.pauseRequested) {
        run.status = 'paused';
        log(run, at, 'paused', 'Paused at a task boundary. Completed work is persisted.');
        this.store.saveRun(run);
        return this.snapshot(run);
      }

      const task = run.tasks.find((candidate) => candidate.status === 'queued');
      if (!task) {
        run.status = 'complete';
        this.store.saveRun(run);
        return this.snapshot(run);
      }

      if (task.kind === 'local') {
        this.beginTask(run, task, at);
        const result = runLocalTask(run, task, at);
        task.endedAt = toIso(at);
        if (result.ok) {
          this.completeTask(run, task, at, result.detail);
          if (run.status !== 'complete') run.status = 'running';
          if (run.status === 'complete') {
            log(run, at, 'run_complete', 'All tasks completed. Artifact and verification are available.');
          }
        } else {
          this.block(run, task, at, result.code, result.message);
        }
        this.store.saveRun(run);
        return this.snapshot(run);
      }

      return this.dispatchAdapter(run, task, at);
    });
  }

  dispatchAdapter(run, task, at) {
    const adapter = task.adapter;

    if (task.attempts >= this.maxAttempts) {
      this.block(
        run,
        task,
        at,
        'ATTEMPT_LIMIT',
        `This run already attempted the ${adapter} adapter ${task.attempts} times.`
      );
      this.store.saveRun(run);
      return this.snapshot(run);
    }

    const key = cacheKey(adapter, run.brief);
    const cached = this.store.getCache(key, at);
    if (cached) {
      this.beginTask(run, task, at);
      const evidence = {
        ...cached.evidence,
        mode: 'CACHED',
        cacheHit: true,
        retrievedAt: toIso(at)
      };
      run.evidence[adapter] = evidence;
      task.status = 'done';
      task.endedAt = toIso(at);
      task.detail = `Reused evidence first fetched at ${cached.evidence.fetchedAt}. No new adapter call.`;
      log(run, at, 'cache_hit', `${task.title} reused cached evidence from ${cached.evidence.fetchedAt}; ledger unchanged.`);
      run.status = run.pauseRequested ? 'paused' : 'running';
      this.store.saveRun(run);
      return this.snapshot(run);
    }

    const used = this.store.countRecent(adapter, at);
    if (used >= this.quotaPerHour) {
      task.status = 'failed';
      task.error = {
        code: 'QUOTA_EXHAUSTED',
        message: `The ${adapter} adapter already has ${used} calls in the rolling hour (limit ${this.quotaPerHour}).`
      };
      task.endedAt = toIso(at);
      run.status = 'blocked';
      run.blocked = {
        taskId: task.id,
        adapter,
        code: 'QUOTA_EXHAUSTED',
        message: task.error.message,
        hint: 'Wait for the rolling hour to clear. No call was dispatched and the ledger was not incremented.',
        route: adapterPath(adapter, run.brief),
        at: toIso(at)
      };
      log(run, at, 'blocked', `${task.title} blocked before dispatch: shared hourly quota exhausted.`);
      this.store.saveRun(run);
      return this.snapshot(run);
    }

    this.beginTask(run, task, at);
    task.status = 'awaiting';
    const path = adapterPath(adapter, run.brief);
    const pending = {
      dispatchId: newId('dispatch'),
      taskId: task.id,
      adapter,
      method: 'GET',
      url: path,
      dispatchedAt: toIso(at),
      uncertain: false
    };

    run.pending = pending;
    run.status = 'awaiting';
    run.ledger[adapter] = (run.ledger[adapter] || 0) + 1;
    this.store.recordCall(adapter, at);
    log(run, at, 'adapter_dispatched', `${task.title}: GET ${path}. Call counted before dispatch.`);
    this.store.saveRun(run);

    return {
      ...this.snapshot(run),
      action: {
        type: 'fetch',
        adapter,
        taskId: task.id,
        dispatchId: pending.dispatchId,
        method: 'GET',
        url: path,
        accept: 'application/json',
        timeoutMs: 12000
      }
    };
  }

  async observe(id, payload = {}) {
    return this.withLock(id, () => {
      const run = this.requireRun(id);
      const at = this.now();
      const pending = run.pending;

      if (!pending) {
        throw new ServiceError('NO_PENDING_DISPATCH', 'There is no pending adapter request for this run.', 409);
      }
      if (payload.dispatchId !== pending.dispatchId) {
        throw new ServiceError('DISPATCH_MISMATCH', 'The dispatch id does not match the pending request.', 409);
      }
      if (!['awaiting', 'reconcile'].includes(run.status)) {
        throw new ServiceError('RUN_NOT_AWAITING', `The run is ${run.status}, not awaiting an adapter result.`, 409);
      }

      const task = run.tasks.find((candidate) => candidate.id === pending.taskId);
      if (!task) {
        throw new ServiceError('TASK_NOT_FOUND', 'The pending task no longer exists.', 409);
      }

      const httpStatus = Number(payload.httpStatus);
      const body = typeof payload.body === 'string' ? payload.body : '';
      const contentType = typeof payload.contentType === 'string' ? payload.contentType.slice(0, 160) : '';
      const latencyMs = Number.isFinite(Number(payload.latencyMs))
        ? Math.max(0, Math.round(Number(payload.latencyMs)))
        : null;

      let failure = null;
      let normalized = null;

      if (!Number.isInteger(httpStatus) || httpStatus <= 0) {
        failure = {
          code: 'NETWORK_ERROR',
          message: payload.networkError
            ? `The browser could not complete the adapter request: ${String(payload.networkError).slice(0, 200)}`
            : 'The browser could not complete the adapter request.'
        };
      } else if (httpStatus < 200 || httpStatus >= 300) {
        failure = {
          code: `HTTP_${httpStatus}`,
          message:
            httpStatus === 404
              ? 'The adapter route returned 404. It is probably not mounted at this origin.'
              : `The adapter returned HTTP ${httpStatus}.`
        };
      } else {
        const parsed = parseAdapterBody(body, contentType);
        if (!parsed.ok) {
          failure = { code: parsed.code, message: parsed.message };
        } else {
          normalized =
            pending.adapter === 'weather'
              ? normalizeWeather(parsed.value)
              : normalizeGithub(parsed.value);
          if (!normalized.ok) {
            failure = { code: normalized.code, message: normalized.message };
          }
        }
      }

      if (failure) {
        this.block(run, task, at, failure.code, failure.message, { route: pending.url });
        this.store.saveRun(run);
        return this.snapshot(run);
      }

      const baseEvidence = {
        adapter: pending.adapter,
        mode: 'LIVE',
        fetchedAt: toIso(at),
        requestedAt: pending.dispatchedAt,
        request: { method: 'GET', path: pending.url },
        response: {
          httpStatus,
          contentType,
          bytes: Buffer.byteLength(body, 'utf8'),
          sha256: hashCode(body),
          latencyMs
        },
        warnings: normalized.warnings
      };

      const evidence =
        pending.adapter === 'weather'
          ? {
              ...baseEvidence,
              values: normalized.values,
              units: normalized.units,
              time: normalized.time,
              comparable: normalized.comparable,
              source: WEATHER_SOURCE
            }
          : {
              ...baseEvidence,
              values: normalized.values,
              source: GITHUB_SOURCE
            };

      run.evidence[pending.adapter] = evidence;
      const key = cacheKey(pending.adapter, run.brief);
      this.store.setCache(key, { evidence, now: at, ttlMs: this.cacheTtlMs });

      this.completeTask(
        run,
        task,
        at,
        pending.adapter === 'weather'
          ? `${normalized.values.temperatureC}${normalized.units.temperature ? ` ${normalized.units.temperature}` : ' (unit not reported)'} · precipitation ${normalized.values.precipitationMm}${normalized.units.precipitation ? ` ${normalized.units.precipitation}` : ' (unit not reported)'} · snapshot ${normalized.time ?? 'time not reported'}`
          : `${normalized.values.name} · ${normalized.values.stars ?? 'stars not reported'} stars · ${normalized.values.issues ?? 'issues not reported'} open issues`
      );

      run.pending = null;
      if (run.pauseRequested) {
        run.status = 'paused';
        log(run, at, 'paused', 'In-flight request settled and was persisted; run paused at the next boundary.');
      } else {
        run.status = 'running';
      }
      this.store.saveRun(run);
      return this.snapshot(run);
    });
  }

  async pause(id) {
    return this.withLock(id, () => {
      const run = this.requireRun(id);
      const at = this.now();
      if (run.status === 'complete' || run.status === 'blocked') {
        return this.snapshot(run);
      }
      run.pauseRequested = true;
      if (run.pending && (run.status === 'awaiting' || run.status === 'reconcile')) {
        log(run, at, 'pause_requested', 'Pause requested; waiting for the in-flight request to settle before stopping.');
      } else {
        run.status = 'paused';
        log(run, at, 'paused', 'Paused at a task boundary. Completed work is persisted.');
      }
      this.store.saveRun(run);
      return this.snapshot(run);
    });
  }

  async resume(id) {
    return this.withLock(id, () => {
      const run = this.requireRun(id);
      const at = this.now();
      if (run.status === 'reconcile') {
        throw new ServiceError(
          'RECONCILE_REQUIRED',
          'An interrupted adapter request must be reconciled explicitly.',
          409,
          'Choose retry (a new call), continue without the source, or abandon the run.'
        );
      }
      if (run.status === 'blocked') {
        throw new ServiceError(
          'RUN_BLOCKED',
          'A blocked run must be retried or continued without the failed source.',
          409
        );
      }
      if (run.status === 'complete') return this.snapshot(run);
      run.resumeMarkers = Array.isArray(run.resumeMarkers) ? run.resumeMarkers : [];
      run.resumeMarkers.push({
        at: toIso(at),
        completed: run.tasks
          .filter((task) => task.status === 'done')
          .map((task) => ({ id: task.id, endedAt: task.endedAt, attempts: task.attempts }))
      });
      if (run.resumeMarkers.length > 50) {
        run.resumeMarkers.splice(0, run.resumeMarkers.length - 50);
      }
      run.pauseRequested = false;
      if (run.status !== 'awaiting') run.status = 'running';
      log(run, at, 'resumed', 'Resumed. Completed tasks will not run again.');
      this.store.saveRun(run);
      return this.snapshot(run);
    });
  }

  async retry(id) {
    return this.withLock(id, () => {
      const run = this.requireRun(id);
      const at = this.now();
      if (run.status !== 'blocked' || !run.blocked) {
        throw new ServiceError('NOT_BLOCKED', 'Only a blocked run can be retried.', 409);
      }
      const task = run.tasks.find((candidate) => candidate.id === run.blocked.taskId);
      if (!task || task.kind !== 'adapter') {
        throw new ServiceError('NOT_RETRYABLE', 'The blocked task is not an adapter task.', 409);
      }
      if (task.attempts >= this.maxAttempts) {
        throw new ServiceError(
          'ATTEMPT_LIMIT',
          `The ${task.adapter} adapter already used ${task.attempts} attempts in this run.`,
          409,
          'Continue without this source or start a new run.'
        );
      }
      task.status = 'queued';
      task.error = null;
      task.endedAt = null;
      run.blocked = null;
      run.pauseRequested = false;
      run.status = 'running';
      log(run, at, 'retry', `Explicit retry queued for ${task.title}. It will spend one new adapter call.`);
      this.store.saveRun(run);
      return this.snapshot(run);
    });
  }

  async skip(id) {
    return this.withLock(id, () => {
      const run = this.requireRun(id);
      const at = this.now();
      if (run.status !== 'blocked' || !run.blocked) {
        throw new ServiceError('NOT_BLOCKED', 'Only a blocked run can continue without a source.', 409);
      }
      const task = run.tasks.find((candidate) => candidate.id === run.blocked.taskId);
      if (!task || task.kind !== 'adapter') {
        throw new ServiceError('NOT_SKIPPABLE', 'The blocked task is not an adapter task.', 409);
      }
      task.status = 'skipped';
      if (task.adapter && !run.incompleteSources.includes(task.adapter)) {
        run.incompleteSources.push(task.adapter);
      }
      run.blocked = null;
      run.pauseRequested = false;
      run.status = 'running';
      log(run, at, 'source_skipped', `Continuing without ${task.adapter}. The artifact will be marked INCOMPLETE.`);
      this.store.saveRun(run);
      return this.snapshot(run);
    });
  }

  async reconcile(id, decision) {
    return this.withLock(id, () => {
      const run = this.requireRun(id);
      const at = this.now();
      if (run.status !== 'reconcile' || !run.pending) {
        throw new ServiceError('NOT_RECONCILABLE', 'There is no interrupted request to reconcile.', 409);
      }
      const pending = run.pending;
      const task = run.tasks.find((candidate) => candidate.id === pending.taskId);
      if (!task) throw new ServiceError('TASK_NOT_FOUND', 'The interrupted task no longer exists.', 409);

      if (decision === 'retry') {
        if (task.attempts >= this.maxAttempts) {
          throw new ServiceError('ATTEMPT_LIMIT', 'The attempt limit for this adapter has been reached.', 409);
        }
        task.status = 'queued';
        task.error = null;
        task.endedAt = null;
        run.pending = null;
        run.blocked = null;
        run.pauseRequested = false;
        run.status = 'running';
        log(run, at, 'reconciled_retry', 'Interrupted request reconciled by explicit retry. The earlier attempt remains counted.');
      } else if (decision === 'skip') {
        task.status = 'skipped';
        if (!run.incompleteSources.includes(pending.adapter)) {
          run.incompleteSources.push(pending.adapter);
        }
        run.pending = null;
        run.blocked = null;
        run.pauseRequested = false;
        run.status = 'running';
        log(run, at, 'reconciled_skip', `Interrupted request reconciled by continuing without ${pending.adapter}. Artifact will be INCOMPLETE.`);
      } else if (decision === 'abandon') {
        task.status = 'failed';
        task.error = { code: 'INTERRUPTED', message: 'The in-flight adapter request was never reconciled.' };
        task.endedAt = toIso(at);
        run.pending = null;
        run.status = 'blocked';
        run.blocked = {
          taskId: task.id,
          adapter: pending.adapter,
          code: 'INTERRUPTED',
          message: 'The in-flight adapter request was abandoned without a recorded result.',
          hint: 'Start a new run if you want a fresh attempt.',
          route: pending.url,
          at: toIso(at)
        };
        log(run, at, 'reconciled_abandon', 'Interrupted request abandoned. No result was recorded.');
      } else {
        throw new ServiceError('BAD_DECISION', 'Decision must be retry, skip, or abandon.', 400);
      }
      this.store.saveRun(run);
      return this.snapshot(run);
    });
  }

  async detach(id) {
    return this.withLock(id, () => {
      const run = this.requireRun(id);
      const at = this.now();
      if (!run.pending || run.status !== 'awaiting') return this.snapshot(run);
      run.pending.uncertain = true;
      run.status = 'reconcile';
      log(run, at, 'detached', 'The page left while a request was in flight. Outcome marked unknown; no automatic retry.');
      this.store.saveRun(run);
      return this.snapshot(run);
    });
  }

  exportMarkdown(id) {
    return exportMarkdown(this.requireRun(id));
  }

  exportJson(id) {
    return exportJson(this.requireRun(id), this.now());
  }
}
