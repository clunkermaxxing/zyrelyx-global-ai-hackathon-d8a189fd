import { createHash } from 'node:crypto';

export const WEATHER_SOURCE = Object.freeze({
  name: 'Open-Meteo',
  url: 'https://open-meteo.com/',
  attribution: 'Weather data by Open-Meteo.com',
  licence: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
  note: 'Current conditions, not a forecast. Noncommercial use only.'
});

export const GITHUB_SOURCE = Object.freeze({
  name: 'GitHub REST API',
  url: 'https://docs.github.com/en/rest/repos/repos#get-a-repository',
  attribution: 'Repository metadata via the public GitHub REST API',
  note: 'Public repository metadata only; no token or private data is sent.'
});

export function weatherPath(brief) {
  const params = new URLSearchParams({
    latitude: String(brief.latitude),
    longitude: String(brief.longitude)
  });
  return `/__observer/api/weather?${params.toString()}`;
}

export function githubPath(brief) {
  const params = new URLSearchParams({
    owner: brief.repo.owner,
    repo: brief.repo.name
  });
  return `/__observer/api/github?${params.toString()}`;
}

export function adapterPath(adapter, brief) {
  if (adapter === 'weather') return weatherPath(brief);
  if (adapter === 'github') return githubPath(brief);
  throw new Error(`Unknown adapter: ${adapter}`);
}

export function cacheKey(adapter, brief) {
  if (adapter === 'weather') return `weather:${brief.latitude},${brief.longitude}`;
  if (adapter === 'github') return `github:${brief.repo.owner}/${brief.repo.name}`;
  throw new Error(`Unknown adapter: ${adapter}`);
}

export function hashCode(body) {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

export function parseAdapterBody(body, contentType = '') {
  if (typeof body !== 'string') {
    return { ok: false, code: 'EMPTY_BODY', message: 'The adapter returned no body.' };
  }
  const trimmed = body.trim();
  if (!trimmed) {
    return { ok: false, code: 'EMPTY_BODY', message: 'The adapter returned an empty body.' };
  }
  if (/text\/html/i.test(contentType) || /^</.test(trimmed)) {
    return {
      ok: false,
      code: 'HTML_RESPONSE',
      message: 'The adapter returned HTML instead of JSON. The route is probably not mounted at this origin.'
    };
  }
  let value;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      code: 'INVALID_JSON',
      message: 'The adapter returned a body that is not valid JSON.'
    };
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && value.error === true) {
    const reason = typeof value.reason === 'string' ? value.reason : 'The adapter reported an error.';
    return { ok: false, code: 'ADAPTER_ERROR', message: reason.slice(0, 300) };
  }
  return { ok: true, value };
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null);
}

function normaliseUnit(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function celsiusUnit(unit) {
  return unit !== null && /^(°c|c|celsius)$/i.test(unit);
}

function millimetreUnit(unit) {
  return unit !== null && /^(mm|millimetre|millimeter)$/i.test(unit);
}

export function normalizeWeather(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      ok: false,
      code: 'WEATHER_SHAPE',
      message: 'Weather payload is not a JSON object.'
    };
  }

  const current =
    payload.current && typeof payload.current === 'object'
      ? payload.current
      : payload.current_weather && typeof payload.current_weather === 'object'
        ? payload.current_weather
        : payload;

  const temperatureC = firstDefined(
    current.temperature_2m,
    current.temperature,
    payload.temperature_2m
  );
  const precipitationMm = firstDefined(
    current.precipitation,
    payload.precipitation
  );

  if (!isFiniteNumber(temperatureC) || !isFiniteNumber(precipitationMm)) {
    return {
      ok: false,
      code: 'WEATHER_FIELDS_MISSING',
      message:
        'Expected numeric temperature_2m and precipitation in the weather payload. Nothing was substituted.'
    };
  }

  const units = payload.current_units && typeof payload.current_units === 'object'
    ? payload.current_units
    : payload.units && typeof payload.units === 'object'
      ? payload.units
      : {};

  const temperatureUnit = normaliseUnit(
    firstDefined(units.temperature_2m, units.temperature, current.temperature_unit)
  );
  const precipitationUnit = normaliseUnit(
    firstDefined(units.precipitation, current.precipitation_unit)
  );

  const comparable = celsiusUnit(temperatureUnit) && millimetreUnit(precipitationUnit);
  const warnings = [];
  if (!temperatureUnit || !precipitationUnit) {
    warnings.push('The adapter did not report both units. Values are shown without inferred units and the decision rule is not applied.');
  } else if (!comparable) {
    warnings.push(`Units ${temperatureUnit} / ${precipitationUnit} are not the °C / mm pair the fixed rule expects. The decision rule is not applied.`);
  }

  const time = firstDefined(current.time, payload.time);
  const observationTime = typeof time === 'string' && time.trim() ? time.trim() : null;
  if (!observationTime) {
    warnings.push('The adapter did not report an observation time.');
  }

  return {
    ok: true,
    values: { temperatureC, precipitationMm },
    units: { temperature: temperatureUnit, precipitation: precipitationUnit },
    time: observationTime,
    comparable,
    warnings
  };
}

function nullableNumber(name, value) {
  if (isFiniteNumber(value)) return value;
  return { error: `${name} was missing or not numeric.` };
}

export function normalizeGithub(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      ok: false,
      code: 'GITHUB_SHAPE',
      message: 'Repository payload is not a JSON object.'
    };
  }

  const name = firstDefined(payload.name, payload.full_name);
  if (typeof name !== 'string' || !name.trim()) {
    return {
      ok: false,
      code: 'GITHUB_FIELDS_MISSING',
      message: 'Expected a repository name in the GitHub payload. Nothing was substituted.'
    };
  }

  const stars = nullableNumber('Star count', firstDefined(payload.stargazers_count, payload.stars));
  const issues = nullableNumber(
    'Open issue count',
    firstDefined(payload.open_issues_count, payload.open_issues, payload.issues)
  );
  const warnings = [];
  if (typeof stars === 'object') warnings.push(stars.error);
  if (typeof issues === 'object') warnings.push(issues.error);

  const description = typeof payload.description === 'string' ? payload.description : null;
  const language = typeof payload.language === 'string' ? payload.language : null;
  const htmlUrl =
    typeof payload.html_url === 'string' && /^https:\/\/github\.com\//.test(payload.html_url)
      ? payload.html_url
      : null;

  return {
    ok: true,
    values: {
      name: name.trim(),
      fullName: typeof payload.full_name === 'string' ? payload.full_name : name.trim(),
      description,
      stars: typeof stars === 'number' ? stars : null,
      language,
      issues: typeof issues === 'number' ? issues : null,
      htmlUrl
    },
    warnings
  };
}
