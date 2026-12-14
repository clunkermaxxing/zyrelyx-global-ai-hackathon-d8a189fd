import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function makeTempTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-'));
  const appRoot = path.join(root, 'app');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(appRoot, { recursive: true });
  return { root, appRoot, dataDir };
}

export function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

export function fakeWeatherPayload() {
  return {
    latitude: 29.85,
    longitude: 77.89,
    current_units: { temperature_2m: '°C', precipitation: 'mm' },
    current: {
      time: '2026-12-14T12:00',
      interval: 900,
      temperature_2m: 18.4,
      precipitation: 0
    }
  };
}

export function fakeGithubPayload() {
  return {
    name: 'node',
    full_name: 'nodejs/node',
    description: 'Node.js JavaScript runtime',
    stargazers_count: 112000,
    language: 'JavaScript',
    open_issues_count: 2100,
    html_url: 'https://github.com/nodejs/node'
  };
}
