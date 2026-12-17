import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function read(relativePath) {
  return fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('browser code calls only same-origin APIs and keeps state server-side', () => {
  const app = read('../app.js');
  assert.match(app, /\/api\/runs/);
  assert.doesNotMatch(app, /api\.open-meteo\.com/);
  assert.doesNotMatch(app, /api\.github\.com/);
  assert.doesNotMatch(app, /Authorization\s*:/i);
  assert.doesNotMatch(app, /localStorage|sessionStorage/);
});

test('HTML loads no external assets and documents the offline setup path', () => {
  const html = read('../index.html');
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i);
  assert.doesNotMatch(html, /<link[^>]+href=["']https?:[^"']+\.css/i);
  assert.match(html, /Offline home/);
  assert.match(html, /No credentials/);
  assert.match(html, /npm test/);
  assert.match(html, /__observer\/api\/weather/);
  assert.match(html, /__observer\/api\/github/);
});
