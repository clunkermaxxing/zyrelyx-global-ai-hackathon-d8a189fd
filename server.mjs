import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RelayService, ServiceError } from './lib/service.mjs';
import { Store } from './lib/store.mjs';
import { APP_NAME, FIXED_BRIEF } from './lib/engine.mjs';
import { githubPath, weatherPath } from './lib/adapters.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4173);
const HOST = '0.0.0.0';

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=()'
};

const STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/styles.css', 'styles.css']
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8'
};

function sendJson(res, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders
  });
  res.end(body);
}

function sendText(res, status, body, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders
  });
  res.end(body);
}

async function readJson(req, limit = 256 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw new ServiceError('BODY_TOO_LARGE', 'Request body is too large.', 413);
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new ServiceError('BAD_JSON', 'Request body must be valid JSON.', 400);
  }
}

function serveStatic(req, res, pathname) {
  const file = STATIC_FILES.get(pathname);
  if (!file) return false;
  const resolved = path.join(ROOT, file);
  if (!resolved.startsWith(ROOT + path.sep)) return false;
  let body;
  try {
    body = fs.readFileSync(resolved);
  } catch {
    sendJson(res, 404, { error: true, code: 'STATIC_NOT_FOUND', message: 'Static asset not found.' });
    return true;
  }
  const extension = path.extname(resolved);
  res.writeHead(200, {
    'Content-Type': MIME[extension] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    ...SECURITY_HEADERS
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
  return true;
}

function configPayload(budget) {
  return {
    app: APP_NAME,
    status: 'prototype',
    brief: FIXED_BRIEF,
    budget,
    adapters: {
      weather: {
        path: weatherPath(FIXED_BRIEF),
        source: 'Open-Meteo',
        attribution: 'Weather data by Open-Meteo.com',
        attributionUrl: 'https://open-meteo.com/',
        licence: 'CC BY 4.0',
        note: 'Current conditions, not a forecast. Noncommercial use only.'
      },
      github: {
        path: githubPath(FIXED_BRIEF),
        source: 'GitHub REST API',
        attribution: 'Repository metadata via the public GitHub REST API'
      }
    },
    quotaPerHour: 30,
    cacheTtlMs: 10 * 60 * 1000,
    replayBundled: false,
    credentialsRequired: false
  };
}

export function createRelayServer(options = {}) {
  const now = options.now || (() => Date.now());
  const store = new Store({
    dataDir: options.dataDir,
    appRoot: options.appRoot || ROOT,
    now
  });
  const service = new RelayService({
    store,
    now,
    cacheTtlMs: options.cacheTtlMs,
    quotaPerHour: options.quotaPerHour,
    maxAttempts: options.maxAttempts
  });

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      const method = req.method || 'GET';

      if (pathname === '/api/config' && method === 'GET') {
        sendJson(res, 200, configPayload(service.currentBudget()));
        return;
      }

      if (pathname === '/api/runs' && method === 'GET') {
        sendJson(res, 200, { runs: service.listRuns() });
        return;
      }

      if (pathname === '/api/runs' && method === 'POST') {
        const body = await readJson(req);
        sendJson(res, 201, service.createRun(body?.mode || 'live'));
        return;
      }

      const match = pathname.match(/^\/api\/runs\/(run_[a-z0-9]{6,32})(?:\/([a-z.]+))?$/i);
      if (match) {
        const id = match[1];
        const action = match[2] || '';
        if (!action && method === 'GET') {
          sendJson(res, 200, service.getRun(id));
          return;
        }
        if (method === 'POST' && action === 'tick') {
          await readJson(req);
          sendJson(res, 200, await service.tick(id));
          return;
        }
        if (method === 'POST' && action === 'observe') {
          const body = await readJson(req);
          sendJson(res, 200, await service.observe(id, body));
          return;
        }
        if (method === 'POST' && action === 'pause') {
          await readJson(req);
          sendJson(res, 200, await service.pause(id));
          return;
        }
        if (method === 'POST' && action === 'resume') {
          await readJson(req);
          sendJson(res, 200, await service.resume(id));
          return;
        }
        if (method === 'POST' && action === 'retry') {
          await readJson(req);
          sendJson(res, 200, await service.retry(id));
          return;
        }
        if (method === 'POST' && action === 'skip') {
          await readJson(req);
          sendJson(res, 200, await service.skip(id));
          return;
        }
        if (method === 'POST' && action === 'reconcile') {
          const body = await readJson(req);
          sendJson(res, 200, await service.reconcile(id, body?.decision));
          return;
        }
        if (method === 'POST' && action === 'detach') {
          await readJson(req);
          sendJson(res, 200, await service.detach(id));
          return;
        }
        if (method === 'GET' && action === 'export.md') {
          sendText(
            res,
            200,
            service.exportMarkdown(id),
            'text/markdown; charset=utf-8',
            { 'Content-Disposition': `attachment; filename="relay-${id}.md"` }
          );
          return;
        }
        if (method === 'GET' && action === 'export.json') {
          sendJson(res, 200, service.exportJson(id), {
            'Content-Disposition': `attachment; filename="relay-${id}.json"`
          });
          return;
        }
      }

      if (pathname.startsWith('/__observer/api/')) {
        const adapter = pathname.includes('weather')
          ? 'weather'
          : pathname.includes('github')
            ? 'github'
            : 'unknown';
        sendJson(res, 404, {
          error: true,
          code: 'ADAPTER_ROUTE_MISSING',
          adapter,
          path: pathname,
          message:
            'No platform adapter is mounted at this origin. Relay never substitutes recorded data for a failed live call.'
        });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: true, code: 'NOT_FOUND', message: 'API route not found.' });
        return;
      }

      if (pathname === '/' && (method === 'GET' || method === 'HEAD')) {
        if (serveStatic(req, res, pathname)) return;
      }

      if (method === 'GET' || method === 'HEAD') {
        if (serveStatic(req, res, pathname)) return;
      }

      sendJson(res, 404, { error: true, code: 'NOT_FOUND', message: 'Not found.' });
    } catch (error) {
      if (error instanceof ServiceError) {
        sendJson(res, error.status, {
          error: true,
          code: error.code,
          message: error.message,
          ...(error.hint ? { hint: error.hint } : {})
        });
        return;
      }
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: true,
          code: 'INTERNAL_ERROR',
          message: 'The server could not complete the request.'
        });
      } else {
        res.end();
      }
      console.error('[relay] request failed:', error instanceof Error ? error.message : error);
    }
  };

  const server = http.createServer((req, res) => {
    handler(req, res);
  });

  return { handler, server, store, service };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { server, store } = createRelayServer();
  server.listen(PORT, HOST, () => {
    console.log(`[relay] listening on http://${HOST}:${PORT}`);
    console.log(`[relay] state directory: ${store.dataDir}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
    });
  }
}
