const MINUTE = 60_000;

export const APP_NAME = 'Relay';

export const FIXED_BRIEF = Object.freeze({
  id: 'roorkee-oss-field-session-v1',
  title: 'Two-hour student open-source field session',
  city: 'Roorkee, India',
  latitude: 29.85,
  longitude: 77.89,
  students: 12,
  durationMinutes: 120,
  starts: 'now',
  decisionRule: Object.freeze({
    precipitationMaxMm: 0,
    temperatureMaxC: 35,
    text: 'Outdoors only when current precipitation is 0 mm and current temperature is at most 35 °C. Otherwise indoors.'
  }),
  repo: Object.freeze({
    owner: 'nodejs',
    name: 'node',
    url: 'https://github.com/nodejs/node'
  })
});

export const TASK_DEFINITIONS = Object.freeze({
  live: Object.freeze([
    {
      key: 'brief.validate',
      title: 'Validate the brief',
      kind: 'local',
      detail: 'Check the fixed schema, 12 students, 120 minutes, coordinates and decision rule.'
    },
    {
      key: 'weather.fetch',
      title: 'Fetch current weather',
      kind: 'adapter',
      adapter: 'weather',
      detail: 'Roorkee · 29.85, 77.89 · current snapshot, not a forecast.'
    },
    {
      key: 'github.fetch',
      title: 'Fetch public repository metadata',
      kind: 'adapter',
      adapter: 'github',
      detail: 'nodejs/node · name, description, stars, language and open issues.'
    },
    {
      key: 'plan.compose',
      title: 'Compose the 120-minute plan',
      kind: 'local',
      detail: 'Deterministic local planner. No model or network call runs here.'
    },
    {
      key: 'plan.verify',
      title: 'Verify rule, duration and citations',
      kind: 'local',
      detail: 'Check the venue rule, contiguous schedule, source timestamps and gaps.'
    }
  ]),
  drill: Object.freeze([
    {
      key: 'brief.validate',
      title: 'Validate the drill brief',
      kind: 'local',
      detail: 'Same fixed brief, local only.'
    },
    {
      key: 'rule.check',
      title: 'Check decision-rule boundaries',
      kind: 'local',
      detail: 'Hypothetical inputs only. These are not weather observations.'
    },
    {
      key: 'schedule.build',
      title: 'Build the 120-minute skeleton',
      kind: 'local',
      detail: 'Venue deliberately left unset. No weather is implied.'
    },
    {
      key: 'rule.verify',
      title: 'Verify drill arithmetic',
      kind: 'local',
      detail: 'Boundary cases and schedule total.'
    },
    {
      key: 'drill.finish',
      title: 'Seal the drill transcript',
      kind: 'local',
      detail: 'Mark the run as a drill with no external data.'
    }
  ])
});

export function toIso(ms) {
  return new Date(ms).toISOString();
}

export function validateBrief(brief) {
  const errors = [];
  if (!brief || typeof brief !== 'object') {
    return { ok: false, errors: ['Brief is missing.'] };
  }
  if (brief.id !== FIXED_BRIEF.id) errors.push('Brief id does not match the fixed scenario.');
  if (brief.students !== FIXED_BRIEF.students) errors.push('Student count must be 12 in this prototype.');
  if (brief.durationMinutes !== FIXED_BRIEF.durationMinutes) errors.push('Duration must be 120 minutes.');
  if (brief.latitude !== FIXED_BRIEF.latitude) errors.push('Latitude is fixed at 29.85.');
  if (brief.longitude !== FIXED_BRIEF.longitude) errors.push('Longitude is fixed at 77.89.');
  if (!brief.repo || brief.repo.owner !== FIXED_BRIEF.repo.owner || brief.repo.name !== FIXED_BRIEF.repo.name) {
    errors.push('Repository is fixed at nodejs/node.');
  }
  if (!brief.startAt || Number.isNaN(Date.parse(brief.startAt))) {
    errors.push('A valid start time is required.');
  }
  if (!brief.decisionRule || brief.decisionRule.precipitationMaxMm !== 0 || brief.decisionRule.temperatureMaxC !== 35) {
    errors.push('Decision thresholds must remain 0 mm and 35 °C.');
  }
  return { ok: errors.length === 0, errors };
}

export function makeRun(mode, { id, at }) {
  if (!TASK_DEFINITIONS[mode]) throw new Error(`Unknown run mode: ${mode}`);
  const brief = JSON.parse(JSON.stringify(FIXED_BRIEF));
  brief.startAt = toIso(at);

  return {
    id,
    mode,
    status: 'idle',
    createdAt: toIso(at),
    updatedAt: toIso(at),
    revision: 0,
    brief,
    tasks: TASK_DEFINITIONS[mode].map((definition) => ({
      id: definition.key,
      key: definition.key,
      title: definition.title,
      kind: definition.kind,
      ...(definition.adapter ? { adapter: definition.adapter } : {}),
      detail: definition.detail,
      status: 'queued',
      attempts: 0,
      startedAt: null,
      endedAt: null,
      error: null
    })),
    evidence: { weather: null, github: null },
    ledger: { weather: 0, github: 0 },
    pending: null,
    pauseRequested: false,
    resumeMarkers: [],
    blocked: null,
    incompleteSources: [],
    drill: null,
    plan: null,
    verification: null,
    artifactStatus: null,
    events: [
      {
        at: toIso(at),
        type: 'run_created',
        message:
          mode === 'drill'
            ? 'Drill run created. No adapter will be called.'
            : 'Live run created. No adapter was called on page load.'
      }
    ]
  };
}

export function decideVenue({ temperatureC, precipitationMm, comparable = true } = {}) {
  if (!comparable || !Number.isFinite(temperatureC) || !Number.isFinite(precipitationMm)) {
    return {
      venue: 'undetermined',
      reason: 'Weather values or comparable °C / mm units are missing, so the fixed rule cannot be applied.'
    };
  }
  const precipitationAbove = precipitationMm > FIXED_BRIEF.decisionRule.precipitationMaxMm;
  const temperatureAbove = temperatureC > FIXED_BRIEF.decisionRule.temperatureMaxC;
  if (!precipitationAbove && !temperatureAbove) {
    return {
      venue: 'outdoors',
      reason: `Precipitation ${precipitationMm} mm is not above 0 mm and temperature ${temperatureC} °C is not above 35 °C.`
    };
  }
  const reasons = [];
  if (precipitationAbove) reasons.push(`precipitation ${precipitationMm} mm is above 0 mm`);
  if (temperatureAbove) reasons.push(`temperature ${temperatureC} °C is above 35 °C`);
  return {
    venue: 'indoors',
    reason: `${reasons.join(' and ')}; the fixed rule selects indoors.`
  };
}

const SCHEDULE_BLOCKS = Object.freeze([
  { minutes: 15, title: 'Welcome, setup, and contribution etiquette', detail: 'Contribution guide, code of conduct, and a two-minute partner check-in.' },
  { minutes: 45, title: 'Guided issue triage sprint', detail: 'Read open issues and pick two documentation-sized candidates. Record issue numbers.' },
  { minutes: 35, title: 'Pair review and patch rehearsal', detail: 'Draft a small change locally and review it with a partner. Do not publish during the session.' },
  { minutes: 20, title: 'Demo, credit, and publish notes', detail: 'Show the draft, credit sources, and write the next-step note.' },
  { minutes: 5, title: 'Close and next-step commitments', detail: 'Assign follow-ups and confirm the next session.' }
]);

export function buildSchedule(startAt, venue) {
  const startMs = Date.parse(startAt);
  if (!Number.isFinite(startMs)) throw new Error('Cannot build a schedule without a valid start time.');
  let cursor = startMs;
  return SCHEDULE_BLOCKS.map((block, index) => {
    const blockStart = cursor;
    cursor += block.minutes * MINUTE;
    return {
      index: index + 1,
      startAt: toIso(blockStart),
      endAt: toIso(cursor),
      minutes: block.minutes,
      title: block.title,
      detail: block.detail,
      ...(venue === 'undetermined'
        ? { venueNote: 'Venue to be confirmed — required weather evidence is missing.' }
        : {})
    };
  });
}

export function scheduleSummary(schedule) {
  if (!Array.isArray(schedule) || schedule.length === 0) {
    return { totalMinutes: 0, contiguous: false, validTimes: false };
  }
  let contiguous = true;
  let validTimes = true;
  for (let index = 0; index < schedule.length; index += 1) {
    const block = schedule[index];
    const start = Date.parse(block.startAt);
    const end = Date.parse(block.endAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) validTimes = false;
    if (index > 0 && block.startAt !== schedule[index - 1].endAt) contiguous = false;
  }
  const totalMinutes = schedule.reduce((sum, block) => sum + block.minutes, 0);
  return { totalMinutes, contiguous, validTimes };
}

export function composeLivePlan(run, at) {
  const weather = run.evidence.weather;
  const github = run.evidence.github;
  const missing = [];

  if (!weather) missing.push('weather evidence');
  if (weather && !weather.comparable) missing.push('comparable weather units');
  if (weather && !weather.time) missing.push('weather observation time');
  if (!github) missing.push('repository evidence');

  const venueInfo =
    weather && weather.comparable
      ? decideVenue({
          temperatureC: weather.values.temperatureC,
          precipitationMm: weather.values.precipitationMm,
          comparable: true
        })
      : { venue: 'undetermined', reason: 'Required weather evidence is missing, so no venue is asserted.' };

  const schedule = buildSchedule(run.brief.startAt, venueInfo.venue);
  const externalNumbers = [];

  if (weather) {
    externalNumbers.push({
      label: 'Temperature',
      value: weather.values.temperatureC,
      unit: weather.units?.temperature ?? null,
      sourceName: weather.source.name,
      sourceUrl: weather.source.url,
      fetchedAt: weather.fetchedAt,
      mode: weather.mode
    });
    externalNumbers.push({
      label: 'Precipitation',
      value: weather.values.precipitationMm,
      unit: weather.units?.precipitation ?? null,
      sourceName: weather.source.name,
      sourceUrl: weather.source.url,
      fetchedAt: weather.fetchedAt,
      mode: weather.mode
    });
  }

  if (github) {
    if (Number.isFinite(github.values.stars)) {
      externalNumbers.push({
        label: 'Stars',
        value: github.values.stars,
        unit: null,
        sourceName: github.source.name,
        sourceUrl: github.source.url,
        fetchedAt: github.fetchedAt,
        mode: github.mode
      });
    }
    if (Number.isFinite(github.values.issues)) {
      externalNumbers.push({
        label: 'Open issues',
        value: github.values.issues,
        unit: null,
        sourceName: github.source.name,
        sourceUrl: github.source.url,
        fetchedAt: github.fetchedAt,
        mode: github.mode
      });
    }
  }

  const caveats = [
    'Weather is a current conditions snapshot, not a forecast for the next two hours.',
    'The 120-minute schedule is anchored to the run creation time; verification does not shift it forward.',
    'Planning and verification run as deterministic local code. No model is called at runtime.',
    'Weather data by Open-Meteo.com (CC BY 4.0). Repository metadata via the GitHub REST API.',
    'Repository star and issue counts are a point-in-time snapshot and may change.'
  ];
  if (missing.length > 0) {
    caveats.push(`Required evidence missing: ${missing.join(', ')}. Nothing was invented to fill the gap.`);
  }

  const plan = {
    kind: 'live',
    title: run.brief.title,
    runId: run.id,
    createdAt: toIso(at),
    startsAt: run.brief.startAt,
    venue: venueInfo.venue,
    venueLabel:
      venueInfo.venue === 'outdoors' ? 'Outdoors' : venueInfo.venue === 'indoors' ? 'Indoors' : 'Undetermined',
    venueReason: venueInfo.reason,
    rule: run.brief.decisionRule.text,
    rules: {
      precipitationMaxMm: run.brief.decisionRule.precipitationMaxMm,
      temperatureMaxC: run.brief.decisionRule.temperatureMaxC
    },
    schedule,
    weather: weather
      ? {
          mode: weather.mode,
          fetchedAt: weather.fetchedAt,
          time: weather.time,
          values: weather.values,
          units: weather.units,
          comparable: weather.comparable,
          source: weather.source,
          request: weather.request,
          response: weather.response,
          warnings: weather.warnings || []
        }
      : null,
    repo: github
      ? {
          mode: github.mode,
          fetchedAt: github.fetchedAt,
          name: github.values.name,
          fullName: github.values.fullName,
          description: github.values.description,
          stars: github.values.stars,
          language: github.values.language,
          issues: github.values.issues,
          htmlUrl: github.values.htmlUrl || run.brief.repo.url,
          source: github.source
        }
      : null,
    externalNumbers,
    caveats,
    incomplete: missing.length > 0,
    missingSources: missing
  };

  return plan;
}

function pass(id, label, ok, detail) {
  return { id, label, pass: Boolean(ok), detail };
}

function resumeCheck(run) {
  const markers = Array.isArray(run.resumeMarkers) ? run.resumeMarkers : [];
  if (markers.length === 0) return null;
  const completedSnapshots = markers.reduce(
    (sum, marker) => sum + (Array.isArray(marker.completed) ? marker.completed.length : 0),
    0
  );
  if (completedSnapshots === 0) return null;
  const preserved = markers.every((marker) =>
    (Array.isArray(marker.completed) ? marker.completed : []).every((snapshot) => {
      const task = run.tasks.find((candidate) => candidate.id === snapshot.id);
      return Boolean(
        task &&
          task.status === 'done' &&
          task.endedAt === snapshot.endedAt &&
          task.attempts === snapshot.attempts
      );
    })
  );
  return pass(
    'resume',
    'Completed tasks survived every resume without being re-executed',
    preserved,
    `${markers.length} resume checkpoint(s) · ${completedSnapshots} completed task snapshot(s) compared.`
  );
}

export function verifyLivePlan(run, at) {
  const plan = run.plan || composeLivePlan(run, at);
  const weather = run.evidence.weather;
  const github = run.evidence.github;
  const briefCheck = validateBrief(run.brief);
  const totals = scheduleSummary(plan.schedule);
  const recomputed = weather && weather.comparable
    ? decideVenue({
        temperatureC: weather.values.temperatureC,
        precipitationMm: weather.values.precipitationMm,
        comparable: true
      })
    : { venue: 'undetermined' };

  const checks = [
    pass('brief', 'Brief matches the fixed schema', briefCheck.ok, briefCheck.errors.join(' ') || 'Fixed brief unchanged.'),
    pass(
      'weather-evidence',
      'Weather evidence has a labelled mode, fetch time and source',
      Boolean(weather && weather.mode && weather.fetchedAt && weather.source && weather.source.name),
      weather ? `${weather.mode} · ${weather.fetchedAt}` : 'No weather evidence.'
    ),
    pass(
      'weather-units',
      'Weather units are reported and comparable to the °C / mm rule',
      Boolean(weather && weather.comparable && weather.units?.temperature && weather.units?.precipitation),
      weather ? `${weather.units?.temperature ?? 'unit not reported'} / ${weather.units?.precipitation ?? 'unit not reported'}` : 'No weather units.'
    ),
    pass(
      'weather-time',
      'Weather observation time is present',
      Boolean(weather && weather.time),
      weather?.time ?? 'No observation time.'
    ),
    pass(
      'venue',
      'Venue is determined rather than assumed',
      plan.venue !== 'undetermined',
      plan.venue === 'undetermined' ? 'No venue asserted without evidence.' : plan.venue
    ),
    pass(
      'repo',
      'Repository metadata includes a name, star count and open issue count',
      Boolean(
        github &&
          github.values.name &&
          Number.isFinite(github.values.stars) &&
          Number.isFinite(github.values.issues)
      ),
      github
        ? `${github.values.name} · ${github.values.stars ?? 'stars missing'} · ${github.values.issues ?? 'issues missing'}`
        : 'No repository evidence.'
    ),
    pass(
      'duration',
      'Five contiguous schedule blocks total exactly 120 minutes',
      plan.schedule.length === 5 && totals.totalMinutes === 120 && totals.contiguous && totals.validTimes,
      `${totals.totalMinutes} minutes · contiguous: ${totals.contiguous ? 'yes' : 'no'}`
    ),
    pass(
      'rule',
      'Venue decision matches the stated rule and fetched values',
      plan.venue !== 'undetermined' && plan.venue === recomputed.venue,
      plan.venue === 'undetermined' ? 'Rule not applied.' : plan.venueReason
    ),
    pass(
      'numbers',
      'Every external number carries a source and fetch time',
      plan.externalNumbers.length > 0 &&
        plan.externalNumbers.every((number) => number.sourceName && number.fetchedAt),
      `${plan.externalNumbers.length} sourced number(s).`
    ),
    pass(
      'caveat',
      'Artifact states that this is a current snapshot, not a forecast',
      plan.caveats.some((caveat) => /not a forecast/i.test(caveat)),
      'Caveat present.'
    )
  ];

  const resumeCheckpoint = resumeCheck(run);
  if (resumeCheckpoint) checks.push(resumeCheckpoint);

  const passed = checks.every((check) => check.pass);
  run.verification = {
    checks,
    passed,
    checkedAt: toIso(at),
    policy: 'Deterministic local checks only; no external judge and no model.'
  };
  run.artifactStatus = passed ? 'VERIFIED' : 'INCOMPLETE';
  return { ok: true, passed, detail: passed ? 'All checks passed.' : 'One or more checks failed; the artifact is INCOMPLETE.' };
}

export function runLocalTask(run, task, at) {
  switch (task.key) {
    case 'brief.validate': {
      const result = validateBrief(run.brief);
      if (!result.ok) {
        return { ok: false, code: 'BRIEF_INVALID', message: result.errors.join(' ') };
      }
      task.detail = `Fixed brief validated: ${run.brief.students} students, ${run.brief.durationMinutes} minutes, ${run.brief.latitude}, ${run.brief.longitude}.`;
      return { ok: true, detail: task.detail };
    }
    case 'rule.check': {
      const cases = [
        { label: '0 mm, 35 °C', temperatureC: 35, precipitationMm: 0, expected: 'outdoors' },
        { label: '0.1 mm, 22 °C', temperatureC: 22, precipitationMm: 0.1, expected: 'indoors' },
        { label: '0 mm, 35.1 °C', temperatureC: 35.1, precipitationMm: 0, expected: 'indoors' },
        { label: '0 mm, 18 °C', temperatureC: 18, precipitationMm: 0, expected: 'outdoors' }
      ].map((testCase) => {
        const decision = decideVenue(testCase);
        return { ...testCase, actual: decision.venue, matches: decision.venue === testCase.expected };
      });
      run.drill = {
        kind: 'drill',
        note: 'DRILL — contains no external data and makes no live claims.',
        ruleCases: cases,
        schedule: null,
        startedAt: run.brief.startAt
      };
      const failed = cases.filter((testCase) => !testCase.matches).length;
      task.detail = `${cases.length - failed}/${cases.length} hypothetical boundary cases matched. These are not weather observations.`;
      return { ok: true, detail: task.detail };
    }
    case 'schedule.build': {
      const schedule = buildSchedule(run.brief.startAt, 'undetermined');
      run.drill.schedule = schedule;
      task.detail = '120-minute skeleton built. Venue intentionally unset.';
      return { ok: true, detail: task.detail };
    }
    case 'rule.verify': {
      const cases = run.drill?.ruleCases ?? [];
      const allMatch = cases.length === 4 && cases.every((testCase) => testCase.matches);
      const totals = scheduleSummary(run.drill?.schedule ?? []);
      const drillResumeCheck = resumeCheck(run);
      const valid =
        allMatch &&
        totals.totalMinutes === 120 &&
        totals.contiguous &&
        totals.validTimes &&
        (!drillResumeCheck || drillResumeCheck.pass);
      if (!valid) {
        return {
          ok: false,
          code: 'DRILL_CHECK_FAILED',
          message: 'The drill boundary cases, schedule totals or resume checkpoint did not verify.'
        };
      }
      const checks = [
        pass('drill-cases', 'All four hypothetical boundary cases match the rule', allMatch, `${cases.length} cases.`),
        pass('drill-duration', 'Skeleton totals 120 contiguous minutes', totals.totalMinutes === 120 && totals.contiguous, `${totals.totalMinutes} minutes.`)
      ];
      if (drillResumeCheck) checks.push(drillResumeCheck);
      run.verification = {
        checks,
        passed: true,
        checkedAt: toIso(at),
        policy: 'Drill-only arithmetic; no external data.'
      };
      task.detail = 'Drill arithmetic verified locally.';
      return { ok: true, detail: task.detail };
    }
    case 'drill.finish': {
      run.artifactStatus = 'DRILL';
      run.artifact = {
        kind: 'drill',
        title: 'Mechanism drill transcript',
        runId: run.id,
        note: 'DRILL — local persistence and transition test. Contains no external data and makes no live claims.',
        ruleCases: run.drill.ruleCases,
        schedule: run.drill.schedule,
        verification: run.verification,
        startedAt: run.brief.startAt,
        finishedAt: toIso(at)
      };
      run.status = 'complete';
      task.detail = 'Drill transcript sealed. No adapter was called.';
      return { ok: true, detail: task.detail };
    }
    case 'plan.compose': {
      run.plan = composeLivePlan(run, at);
      task.detail = run.plan.incomplete
        ? `Plan built as INCOMPLETE. Missing: ${run.plan.missingSources.join(', ')}.`
        : `Plan built for ${run.plan.venueLabel.toLowerCase()} conditions.`;
      return { ok: true, detail: task.detail };
    }
    case 'plan.verify': {
      const result = verifyLivePlan(run, at);
      task.detail = result.detail;
      run.status = 'complete';
      return { ok: true, detail: result.detail };
    }
    default:
      return { ok: false, code: 'UNKNOWN_TASK', message: `No local executor for ${task.key}.` };
  }
}

function formatIst(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date)} IST`;
}

function mdNumber(number) {
  if (!Number.isFinite(number.value)) return 'not reported';
  const unit = number.unit ? ` ${number.unit}` : ' (unit not reported)';
  return `${number.value}${unit}`;
}

export function exportMarkdown(run) {
  const lines = [];
  lines.push(`# Relay run ${run.id}`);
  lines.push('');
  if (run.mode === 'drill') {
    lines.push('> **DRILL — local mechanism test only. Contains no external data and makes no live claims.**');
  } else {
    lines.push('> **ADAPTER RUN — every external value below is labelled LIVE, CACHED or REPLAY with a fetch time.**');
  }
  lines.push('');
  lines.push(`- Status: **${run.status}**`);
  lines.push(`- Mode: **${run.mode.toUpperCase()}**`);
  lines.push(`- Artifact: **${run.artifactStatus ?? 'not produced'}**`);
  lines.push(`- Created: ${formatIst(run.createdAt)}`);
  lines.push(`- Brief: ${run.brief.title} · ${run.brief.city} · ${run.brief.students} students · ${run.brief.durationMinutes} minutes`);
  lines.push(`- Fixed rule: ${run.brief.decisionRule.text}`);
  lines.push(`- Repository: ${run.brief.repo.owner}/${run.brief.repo.name}`);
  lines.push('');

  if (run.mode === 'live') {
    lines.push('## Evidence');
    lines.push('');
    const weather = run.evidence.weather;
    if (weather) {
      lines.push(`### Weather — ${weather.mode}`);
      lines.push('');
      lines.push(`- Fetched: ${formatIst(weather.fetchedAt)}`);
      lines.push(`- Observation time: ${weather.time ?? 'not reported'}`);
      lines.push(`- Temperature: ${weather.values.temperatureC}${weather.units?.temperature ? ` ${weather.units.temperature}` : ' (unit not reported)'}`);
      lines.push(`- Precipitation: ${weather.values.precipitationMm}${weather.units?.precipitation ? ` ${weather.units.precipitation}` : ' (unit not reported)'}`);
      lines.push(`- Request: GET ${weather.request?.path ?? '/__observer/api/weather'}`);
      lines.push(`- Source: [Open-Meteo](${weather.source.url}) · ${weather.source.licence}`);
      lines.push('');
    } else {
      lines.push('### Weather — MISSING');
      lines.push('');
      lines.push('No weather evidence was recorded. No value was invented.');
      lines.push('');
    }

    const github = run.evidence.github;
    if (github) {
      lines.push(`### Repository — ${github.mode}`);
      lines.push('');
      lines.push(`- Repository: ${github.values.fullName} (${github.values.name})`);
      lines.push(`- Description: ${github.values.description ?? 'No description returned by the API.'}`);
      lines.push(`- Stars: ${github.values.stars ?? 'not reported'}`);
      lines.push(`- Language: ${github.values.language ?? 'not reported'}`);
      lines.push(`- Open issues: ${github.values.issues ?? 'not reported'}`);
      lines.push(`- Fetched: ${formatIst(github.fetchedAt)}`);
      lines.push(`- Source: [GitHub REST API](${github.source.url})`);
      lines.push('');
    } else {
      lines.push('### Repository — MISSING');
      lines.push('');
      lines.push('No repository evidence was recorded. No value was invented.');
      lines.push('');
    }

    lines.push('## Plan');
    lines.push('');
    if (run.plan) {
      lines.push(`**Decision: ${run.plan.venueLabel}.** ${run.plan.venueReason}`);
      lines.push('');
      if (run.plan.incomplete) {
        lines.push(`**INCOMPLETE.** Missing: ${run.plan.missingSources.join(', ')}.`);
        lines.push('');
      }
      lines.push('| Start | Min | Block |');
      lines.push('| --- | --- | --- |');
      for (const block of run.plan.schedule) {
        lines.push(`| ${formatIst(block.startAt)} | ${block.minutes} | ${block.title} |`);
      }
      lines.push('');
      lines.push(`Rule used: ${run.plan.rule}`);
      lines.push('');
      lines.push('### Sourced external numbers');
      lines.push('');
      if (run.plan.externalNumbers.length === 0) {
        lines.push('None recorded.');
      } else {
        for (const number of run.plan.externalNumbers) {
          lines.push(`- ${number.label}: ${mdNumber(number)} — ${number.sourceName}, ${number.mode}, fetched ${formatIst(number.fetchedAt)}.`);
        }
      }
      lines.push('');
      lines.push('### Caveats');
      lines.push('');
      for (const caveat of run.plan.caveats) lines.push(`- ${caveat}`);
      lines.push('');
    } else {
      lines.push(`No plan was produced. Status: ${run.status}.`);
      lines.push('');
    }

    lines.push('## Verification');
    lines.push('');
    if (run.verification) {
      for (const check of run.verification.checks) {
        lines.push(`- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? ` — ${check.detail}` : ''}`);
      }
      lines.push('');
      lines.push(`Policy: ${run.verification.policy}`);
    } else {
      lines.push('Verification has not run.');
    }
    lines.push('');
    if (run.blocked) {
      lines.push('## Blocker');
      lines.push('');
      lines.push(`- Code: ${run.blocked.code}`);
      lines.push(`- Message: ${run.blocked.message}`);
      if (run.blocked.route) lines.push(`- Route: GET ${run.blocked.route}`);
      if (run.blocked.hint) lines.push(`- Hint: ${run.blocked.hint}`);
      lines.push('');
    }
  } else {
    lines.push('## Drill transcript');
    lines.push('');
    if (run.artifact) {
      lines.push(run.artifact.note);
      lines.push('');
      lines.push('### Hypothetical rule cases');
      lines.push('');
      lines.push('| Input (hypothetical) | Expected | Actual | Match |');
      lines.push('| --- | --- | --- | --- |');
      for (const testCase of run.artifact.ruleCases) {
        lines.push(`| ${testCase.label} | ${testCase.expected} | ${testCase.actual} | ${testCase.matches ? 'yes' : 'no'} |`);
      }
      lines.push('');
      lines.push('### 120-minute skeleton');
      lines.push('');
      for (const block of run.artifact.schedule) {
        lines.push(`- ${formatIst(block.startAt)} · ${block.minutes} min · ${block.title}`);
      }
      lines.push('');
      const drillVerification = run.verification || run.artifact.verification;
      if (drillVerification) {
        lines.push('### Drill verification');
        lines.push('');
        for (const check of drillVerification.checks) {
          lines.push(`- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? ` — ${check.detail}` : ''}`);
        }
        lines.push('');
        lines.push(`Policy: ${drillVerification.policy}`);
        lines.push('');
      }
      lines.push('Venue is unset by design. This drill does not prove adapter availability.');
    } else {
      lines.push('The drill transcript is not sealed yet.');
    }
    lines.push('');
  }

  lines.push('## Adapter call ledger');
  lines.push('');
  lines.push(`- Weather: ${run.ledger.weather} call(s) in this run`);
  lines.push(`- GitHub: ${run.ledger.github} call(s) in this run`);
  lines.push(`- Total: ${run.ledger.weather + run.ledger.github} call(s)`);
  lines.push('- Calls are counted before dispatch, including failed or interrupted requests.');
  lines.push('- A cache hit reuses evidence and does not increment this ledger.');
  lines.push('');

  lines.push('## Provenance and limits');
  lines.push('');
  lines.push('- App: Relay prototype. Deterministic local planning and verification; no runtime model calls.');
  lines.push('- Weather: Open-Meteo current conditions, CC BY 4.0. Noncommercial use only. Not a forecast.');
  lines.push('- Repository metadata: public GitHub REST API. Counts are a point-in-time snapshot.');
  lines.push('- Replay: no recorded capture is bundled in this prototype. The app never relabels a replay as live.');
  lines.push('- Recorded build evidence: not yet captured in this artifact. No benchmark or demo result is claimed.');
  lines.push('');

  return `${lines.join('\n')}\n`;
}

export function exportJson(run, at = Date.now()) {
  return {
    app: APP_NAME,
    exportedAt: toIso(at),
    note: 'Prototype artifact. External values are labelled LIVE or CACHED with a fetch time. Drill runs contain no external data.',
    run
  };
}
