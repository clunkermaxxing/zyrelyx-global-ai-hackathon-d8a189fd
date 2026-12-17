import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSchedule,
  composeLivePlan,
  decideVenue,
  exportMarkdown,
  makeRun,
  scheduleSummary,
  TASK_DEFINITIONS,
  validateBrief,
  verifyLivePlan
} from '../lib/engine.mjs';

const AT = Date.parse('2026-12-14T06:30:00.000Z');

function weatherEvidence(overrides = {}) {
  return {
    adapter: 'weather',
    mode: 'LIVE',
    fetchedAt: '2026-12-14T06:31:00.000Z',
    time: '2026-12-14T12:00',
    values: { temperatureC: 18.4, precipitationMm: 0 },
    units: { temperature: '°C', precipitation: 'mm' },
    comparable: true,
    request: { method: 'GET', path: '/__observer/api/weather?latitude=29.85&longitude=77.89' },
    source: {
      name: 'Open-Meteo',
      url: 'https://open-meteo.com/',
      attribution: 'Weather data by Open-Meteo.com',
      licence: 'CC BY 4.0'
    },
    ...overrides
  };
}

function githubEvidence(overrides = {}) {
  return {
    adapter: 'github',
    mode: 'LIVE',
    fetchedAt: '2026-12-14T06:32:00.000Z',
    values: {
      name: 'node',
      fullName: 'nodejs/node',
      description: 'Node.js JavaScript runtime',
      stars: 112000,
      language: 'JavaScript',
      issues: 2100,
      htmlUrl: 'https://github.com/nodejs/node'
    },
    source: { name: 'GitHub REST API', url: 'https://docs.github.com/en/rest/repos/repos' },
    ...overrides
  };
}

function liveRunWithEvidence() {
  const run = makeRun('live', { id: 'run_abcdef123456', at: AT });
  run.evidence.weather = weatherEvidence();
  run.evidence.github = githubEvidence();
  run.plan = composeLivePlan(run, AT);
  return run;
}

test('fixed brief validates and tampering is rejected', () => {
  const run = makeRun('live', { id: 'run_abcdef123456', at: AT });
  assert.equal(validateBrief(run.brief).ok, true);

  const tampered = { ...run.brief, students: 11 };
  const result = validateBrief(tampered);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /12/);
});

test('decision rule uses inclusive thresholds and an uncertain fallback', () => {
  assert.equal(decideVenue({ temperatureC: 35, precipitationMm: 0 }).venue, 'outdoors');
  assert.equal(decideVenue({ temperatureC: 35.01, precipitationMm: 0 }).venue, 'indoors');
  assert.equal(decideVenue({ temperatureC: 18, precipitationMm: 0.01 }).venue, 'indoors');
  assert.equal(decideVenue({ temperatureC: 18, precipitationMm: 0, comparable: false }).venue, 'undetermined');
  assert.equal(decideVenue({ temperatureC: null, precipitationMm: 0 }).venue, 'undetermined');
});

test('schedule is five contiguous blocks totalling 120 minutes', () => {
  const schedule = buildSchedule('2026-12-14T06:30:00.000Z', 'outdoors');
  const totals = scheduleSummary(schedule);
  assert.equal(schedule.length, 5);
  assert.equal(totals.totalMinutes, 120);
  assert.equal(totals.contiguous, true);
  assert.equal(totals.validTimes, true);
  assert.equal(schedule[4].endAt, '2026-12-14T08:30:00.000Z');
});

test('composed live plan decides outdoors and verifies all checks', () => {
  const run = liveRunWithEvidence();
  assert.equal(run.plan.venue, 'outdoors');
  assert.equal(run.plan.incomplete, false);
  assert.equal(run.plan.externalNumbers.length, 4);
  assert.ok(run.plan.caveats.some((caveat) => /anchored to the run creation time/.test(caveat)));

  const result = verifyLivePlan(run, AT);
  assert.equal(result.passed, true);
  assert.equal(run.artifactStatus, 'VERIFIED');
  assert.ok(run.verification.checks.every((check) => check.pass));
});

test('missing repository evidence produces an incomplete plan, never invented counts', () => {
  const run = makeRun('live', { id: 'run_abcdef123456', at: AT });
  run.evidence.weather = weatherEvidence();
  run.plan = composeLivePlan(run, AT);
  const result = verifyLivePlan(run, AT);

  assert.equal(run.plan.incomplete, true);
  assert.equal(run.plan.repo, null);
  assert.equal(run.plan.externalNumbers.some((number) => number.label === 'Stars'), false);
  assert.equal(result.passed, false);
  assert.equal(run.artifactStatus, 'INCOMPLETE');
  assert.match(run.plan.missingSources.join(' '), /repository/);
});

test('missing units are not inferred and leave the venue undetermined', () => {
  const run = makeRun('live', { id: 'run_abcdef123456', at: AT });
  run.evidence.weather = weatherEvidence({
    units: { temperature: null, precipitation: null },
    comparable: false,
    time: null
  });
  run.evidence.github = githubEvidence();
  run.plan = composeLivePlan(run, AT);
  const result = verifyLivePlan(run, AT);

  assert.equal(run.plan.venue, 'undetermined');
  assert.equal(result.passed, false);
  assert.ok(run.verification.checks.find((check) => check.id === 'weather-units').pass === false);
  assert.match(exportMarkdown(run), /unit not reported/i);
});

test('markdown export preserves labels, source timestamps and the forecast caveat', () => {
  const run = liveRunWithEvidence();
  verifyLivePlan(run, AT);
  const markdown = exportMarkdown(run);

  assert.match(markdown, /Relay run run_abcdef123456/);
  assert.match(markdown, /ADAPTER RUN/);
  assert.match(markdown, /Weather — LIVE/);
  assert.match(markdown, /Fetched:/);
  assert.match(markdown, /Open-Meteo/);
  assert.match(markdown, /not a forecast/i);
  assert.match(markdown, /CACHED|LIVE/);
  assert.doesNotMatch(markdown, /undefined/);
});

test('replay label is preserved and never rewritten to live', () => {
  const run = makeRun('live', { id: 'run_abcdef123456', at: AT });
  run.evidence.weather = weatherEvidence({ mode: 'REPLAY', fetchedAt: '2026-12-10T06:00:00.000Z' });
  run.evidence.github = githubEvidence();
  run.plan = composeLivePlan(run, AT);
  verifyLivePlan(run, AT);
  const markdown = exportMarkdown(run);
  assert.match(markdown, /Weather — REPLAY/);
  assert.doesNotMatch(markdown, /Weather — LIVE/);
  assert.match(markdown, /REPLAY/);
});

test('drill has no adapter tasks and its artifact declares no external data', () => {
  assert.ok(TASK_DEFINITIONS.drill.every((task) => task.kind === 'local'));
  const run = makeRun('drill', { id: 'run_abcdef123456', at: AT });
  assert.equal(run.tasks.some((task) => task.kind === 'adapter'), false);
  assert.equal(run.ledger.weather + run.ledger.github, 0);
});

test('resume checkpoints prove completed tasks were not re-executed', () => {
  const run = liveRunWithEvidence();
  const briefTask = run.tasks.find((task) => task.id === 'brief.validate');
  briefTask.status = 'done';
  briefTask.attempts = 1;
  briefTask.endedAt = '2026-12-14T06:30:30.000Z';
  run.resumeMarkers = [
    {
      at: '2026-12-14T06:30:40.000Z',
      completed: [{ id: briefTask.id, endedAt: briefTask.endedAt, attempts: 1 }]
    }
  ];

  const first = verifyLivePlan(run, AT);
  assert.equal(first.passed, true);
  assert.equal(run.verification.checks.find((check) => check.id === 'resume').pass, true);

  briefTask.endedAt = '2026-12-14T06:31:30.000Z';
  const second = verifyLivePlan(run, AT);
  assert.equal(second.passed, false);
  assert.equal(run.artifactStatus, 'INCOMPLETE');
  assert.equal(run.verification.checks.find((check) => check.id === 'resume').pass, false);
});

test('a resume with no completed tasks does not add a false green check', () => {
  const run = liveRunWithEvidence();
  run.resumeMarkers = [{ at: '2026-12-14T06:30:40.000Z', completed: [] }];
  verifyLivePlan(run, AT);
  assert.equal(run.verification.checks.some((check) => check.id === 'resume'), false);
});
