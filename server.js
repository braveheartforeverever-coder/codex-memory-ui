const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');

const { createMemoryService } = require('./lib/memory');

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const service = createMemoryService({ cwd: process.cwd() });

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/api/files' && req.method === 'GET') {
    return sendJson(res, service.getAllData());
  }
  if (url.pathname === '/api/changes' && req.method === 'GET') {
    return sendJson(res, { fingerprint: service.getFingerprint() });
  }
  if (url.pathname === '/api/export' && req.method === 'GET') {
    res.setHeader('Content-Disposition', 'attachment; filename=codex-memory-export.json');
    return sendJson(res, service.exportData());
  }
  if (url.pathname.startsWith('/api/file/') && req.method === 'GET') {
    return handle(() => sendJson(res, service.getFile(decodeURIComponent(url.pathname.slice(10)))), res);
  }
  if (url.pathname === '/api/save' && req.method === 'POST') {
    return readBody(req, res, (body) => {
      handle(() => {
        const payload = JSON.parse(body || '{}');
        return sendJson(res, service.saveFile(payload.id, payload.content));
      }, res);
    });
  }

  return serveStatic(url.pathname, res);
});

function serveStatic(requestPath, res) {
  const cleanPath = requestPath === '/' ? '/index.html' : requestPath;
  const target = path.resolve(PUBLIC_DIR, `.${decodeURIComponent(cleanPath)}`);
  const relative = path.relative(PUBLIC_DIR, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return sendJson(res, { error: 'Forbidden' }, 403);
  }

  fs.readFile(target, (err, data) => {
    if (err) return sendJson(res, { error: 'Not found' }, 404);
    res.writeHead(200, { 'Content-Type': mimeTypes[path.extname(target)] || 'application/octet-stream' });
    res.end(data);
  });
}

function readBody(req, res, callback) {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 2 * 1024 * 1024) {
      req.destroy();
      sendJson(res, { error: 'Request too large' }, 413);
    }
  });
  req.on('end', () => callback(body));
}

function handle(fn, res) {
  try {
    return fn();
  } catch (error) {
    return sendJson(res, { error: error.message }, error.status || 500);
  }
}

function sendJson(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

server.listen(PORT, HOST, () => {
  const data = service.getAllData();
  console.log(`Codex Memory UI running at http://localhost:${PORT}`);
  console.log(`Files: ${data.summary.totalFiles}`);
  console.log(`Codex: ${data.meta.codexDir}`);
  console.log(`Project: ${data.meta.projectDir}`);
});
