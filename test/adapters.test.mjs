import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cacheKey,
  githubPath,
  normalizeGithub,
  normalizeWeather,
  parseAdapterBody,
  weatherPath
} from '../lib/adapters.mjs';

const brief = {
  latitude: 29.85,
  longitude: 77.89,
  repo: { owner: 'nodejs', name: 'node' }
};

test('Open-Meteo current shape normalizes with reported units', () => {
  const result = normalizeWeather({
    latitude: 29.85,
    longitude: 77.89,
    current_units: { temperature_2m: '°C', precipitation: 'mm' },
    current: {
      time: '2026-12-14T12:00',
      interval: 900,
      temperature_2m: 18.4,
      precipitation: 0
    }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.values, { temperatureC: 18.4, precipitationMm: 0 });
  assert.equal(result.units.temperature, '°C');
  assert.equal(result.comparable, true);
  assert.equal(result.time, '2026-12-14T12:00');
});

test('flat weather aliases are accepted but missing units are not inferred', () => {
  const result = normalizeWeather({ temperature_2m: 31, precipitation: 0.2 });
  assert.equal(result.ok, true);
  assert.equal(result.comparable, false);
  assert.equal(result.units.temperature, null);
  assert.ok(result.warnings.some((warning) => /unit/i.test(warning)));
});

test('weather with a missing required value fails instead of filling it in', () => {
  const result = normalizeWeather({
    current: { temperature_2m: 18.4 },
    current_units: { temperature_2m: '°C', precipitation: 'mm' }
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'WEATHER_FIELDS_MISSING');
});

test('non-metric weather units are not treated as comparable', () => {
  const result = normalizeWeather({
    current_units: { temperature_2m: '°F', precipitation: 'inch' },
    current: { temperature_2m: 65, precipitation: 0 }
  });
  assert.equal(result.ok, true);
  assert.equal(result.comparable, false);
  assert.ok(result.warnings.some((warning) => /°C \/ mm/.test(warning)));
});

test('GitHub payload normalizes documented fields and nullable values', () => {
  const result = normalizeGithub({
    name: 'node',
    full_name: 'nodejs/node',
    description: null,
    stargazers_count: 112000,
    language: null,
    open_issues_count: 2100,
    html_url: 'https://github.com/nodejs/node'
  });
  assert.equal(result.ok, true);
  assert.equal(result.values.name, 'node');
  assert.equal(result.values.stars, 112000);
  assert.equal(result.values.issues, 2100);
  assert.equal(result.values.description, null);
  assert.equal(result.values.language, null);
  assert.equal(result.values.htmlUrl, 'https://github.com/nodejs/node');
});

test('GitHub missing name fails while missing counts are warned, not invented', () => {
  const missingName = normalizeGithub({ stargazers_count: 5 });
  assert.equal(missingName.ok, false);
  assert.equal(missingName.code, 'GITHUB_FIELDS_MISSING');

  const missingCounts = normalizeGithub({ name: 'node' });
  assert.equal(missingCounts.ok, true);
  assert.equal(missingCounts.values.stars, null);
  assert.equal(missingCounts.values.issues, null);
  assert.equal(missingCounts.warnings.length, 2);
});

test('the documented platform GitHub fields stars and issues are accepted', () => {
  const result = normalizeGithub({
    name: 'node',
    description: 'Node.js JavaScript runtime',
    stars: 112000,
    language: 'JavaScript',
    issues: 2100
  });
  assert.equal(result.ok, true);
  assert.equal(result.values.stars, 112000);
  assert.equal(result.values.issues, 2100);
  assert.equal(result.values.language, 'JavaScript');
  assert.equal(result.values.description, 'Node.js JavaScript runtime');
  assert.equal(result.warnings.length, 0);
});

test('HTML and malformed adapter bodies fail visibly', () => {
  const html = parseAdapterBody('<!doctype html><title>App</title>', 'text/html');
  assert.equal(html.ok, false);
  assert.equal(html.code, 'HTML_RESPONSE');

  const invalid = parseAdapterBody('{"current":', 'application/json');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'INVALID_JSON');

  const adapterError = parseAdapterBody(
    JSON.stringify({ error: true, reason: 'Latitude is invalid' }),
    'application/json'
  );
  assert.equal(adapterError.ok, false);
  assert.equal(adapterError.code, 'ADAPTER_ERROR');
  assert.match(adapterError.message, /Latitude/);
});

test('adapter paths are fixed and parameterized without arbitrary URLs', () => {
  assert.equal(
    weatherPath(brief),
    '/__observer/api/weather?latitude=29.85&longitude=77.89'
  );
  assert.equal(
    githubPath(brief),
    '/__observer/api/github?owner=nodejs&repo=node'
  );
  assert.equal(cacheKey('weather', brief), 'weather:29.85,77.89');
  assert.equal(cacheKey('github', brief), 'github:nodejs/node');
});
