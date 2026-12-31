import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { analyse } from './sources.js';
import { audit, LockfileError } from './audit.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, 'web');
const PORT = Number(process.env.PORT) || 8788;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_UPLOAD = 12_000_000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const SECURITY = {
  'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
};

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function serveStatic(res, relPath) {
  const safe = path.normalize(relPath).replace(/^([/\\]|\.\.[/\\])+/, '');
  const file = path.join(WEB, safe);
  if (!file.startsWith(WEB)) return json(res, 403, { error: 'forbidden' });
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      ...SECURITY,
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'content-length': data.length,
      'cache-control': path.extname(file) === '.html' ? 'no-cache' : 'public, max-age=86400',
    });
    res.end(data);
  } catch {
    json(res, 404, { error: 'not found' });
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Upload too large. Limit is 12 MB.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Run an audit and shape the HTTP response. */
async function runAudit(res, text, filename, progress) {
  try {
    const report = await audit(text, filename, progress ? (done, total, target) => progress(res, done, total, target) : undefined);
    return json(res, 200, report);
  } catch (err) {
    const status = err instanceof LockfileError ? 400 : 502;
    return json(res, status, { error: err.message });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return json(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
  }

  if (req.method === 'GET' && url.pathname === '/api/radius') {
    const name = url.searchParams.get('package') ?? '';
    if (!name) return json(res, 400, { error: 'package query parameter is required' });
    try {
      const report = await analyse(name, { force: url.searchParams.get('force') === '1' });
      return json(res, 200, report);
    } catch (err) {
      const status = /valid npm package/.test(err.message) ? 400 : /No such package/.test(err.message) ? 404 : 502;
      return json(res, status, { error: err.message });
    }
  }

  // Upload a lockfile as the raw body. The filename comes from a header.
  if (req.method === 'POST' && url.pathname === '/api/audit') {
    const filename = String(req.headers['x-filename'] || 'package-lock.json');
    let text;
    try {
      text = await readBody(req, MAX_UPLOAD);
    } catch (err) {
      return json(res, 413, { error: err.message });
    }
    return runAudit(res, text, filename, false);
  }

  // Audit a lockfile already on this machine, by absolute path.
  if (req.method === 'GET' && url.pathname === '/api/audit-path') {
    const file = url.searchParams.get('path') ?? '';
    if (!file) return json(res, 400, { error: 'path query parameter is required' });
    try {
      const text = await readFile(path.resolve(file), 'utf8');
      return runAudit(res, text, path.basename(file), false);
    } catch (err) {
      return json(res, 400, { error: `Cannot read ${file}: ${err.message}` });
    }
  }

  if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });

  const rel = url.pathname === '/' ? 'index.html' : url.pathname;
  return serveStatic(res, rel);
});

server.listen(PORT, HOST, () => {
  console.log(`cascade listening on http://${HOST}:${PORT}`);
});