'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_PATH = path.join(__dirname, 'data', 'db.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function loadDB() {
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}

function saveDB(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

function sendJSON(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        reject(new Error('payload demasiado grande'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        const body = JSON.parse(raw);
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return reject(new Error('El body debe ser un objeto JSON'));
        }
        resolve(body);
      } catch {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

function findSong(db, songId) {
  for (const album of db.albums) {
    const song = album.songs.find((s) => s.id === songId);
    if (song) return { album, song };
  }
  return null;
}

async function handleAPI(req, res, pathname, query) {
  let db = loadDB();

  // GET /api/albums
  if (req.method === 'GET' && pathname === '/api/albums') {
    return sendJSON(res, 200, { albums: db.albums });
  }

  // GET /api/ratings
  if (req.method === 'GET' && pathname === '/api/ratings') {
    return sendJSON(res, 200, { ratings: db.ratings });
  }

  // PUT /api/ratings/:songId
  const ratingMatch = pathname.match(/^\/api\/ratings\/([^/]+)$/);
  if (req.method === 'PUT' && ratingMatch) {
    const songId = decodeURIComponent(ratingMatch[1]);
    if (!findSong(db, songId)) return sendJSON(res, 404, { error: 'Canción no encontrada' });
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return sendJSON(res, 400, { error: e.message });
    }
    const score = body.score;
    if (!Number.isInteger(score) || score < 0 || score > 5) {
      return sendJSON(res, 400, { error: 'El score debe ser un entero de 0 a 5' });
    }
    db = loadDB();
    if (score === 0) delete db.ratings[songId];
    else db.ratings[songId] = score;
    saveDB(db);
    return sendJSON(res, 200, { ok: true, ratings: db.ratings });
  }

  // GET /api/setlist
  if (req.method === 'GET' && pathname === '/api/setlist') {
    const items = db.setlist
      .map((id) => {
        const found = findSong(db, id);
        if (!found) return null;
        return {
          songId: id,
          title: found.song.title,
          length: found.song.length,
          albumId: found.album.id,
          albumTitle: found.album.title,
          albumYear: found.album.year,
          cover: found.album.cover,
        };
      })
      .filter(Boolean);
    return sendJSON(res, 200, { setlist: items });
  }

  // POST /api/setlist  { songId }
  if (req.method === 'POST' && pathname === '/api/setlist') {
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return sendJSON(res, 400, { error: e.message });
    }
    const songId = body.songId;
    if (typeof songId !== 'string' || !findSong(db, songId)) {
      return sendJSON(res, 400, { error: 'Canción no válida' });
    }
    db = loadDB();
    if (db.setlist.includes(songId)) {
      return sendJSON(res, 409, { error: 'La canción ya está en el setlist' });
    }
    db.setlist.push(songId);
    saveDB(db);
    return sendJSON(res, 201, { ok: true, setlist: db.setlist });
  }

  // PUT /api/setlist  { order: [songId, ...] }  o  { clear: true }
  if (req.method === 'PUT' && pathname === '/api/setlist') {
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return sendJSON(res, 400, { error: e.message });
    }
    db = loadDB();
    if (body.clear === true) {
      db.setlist = [];
      saveDB(db);
      return sendJSON(res, 200, { ok: true, setlist: [] });
    }
    if (!Array.isArray(body.order) || !body.order.every((id) => typeof id === 'string' && findSong(db, id))) {
      return sendJSON(res, 400, { error: 'order debe ser un arreglo de songIds válidos' });
    }
    if (new Set(body.order).size !== body.order.length) {
      return sendJSON(res, 400, { error: 'order contiene IDs duplicados' });
    }
    db.setlist = body.order;
    saveDB(db);
    return sendJSON(res, 200, { ok: true, setlist: db.setlist });
  }

  // DELETE /api/setlist/:songId
  const delMatch = pathname.match(/^\/api\/setlist\/([^/]+)$/);
  if (req.method === 'DELETE' && delMatch) {
    const songId = decodeURIComponent(delMatch[1]);
    const idx = db.setlist.indexOf(songId);
    if (idx === -1) return sendJSON(res, 404, { error: 'La canción no está en el setlist' });
    db.setlist.splice(idx, 1);
    saveDB(db);
    return sendJSON(res, 200, { ok: true, setlist: db.setlist });
  }

  return sendJSON(res, 404, { error: 'Ruta API no encontrada' });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';

  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  const relative = path.relative(PUBLIC_DIR, filePath);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('403 Prohibido');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 No encontrado');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const parsed = url.parse(req.url, true);
    const pathname = parsed.pathname;
    try {
      decodeURIComponent(pathname);
    } catch {
      return sendJSON(res, 400, { error: 'URL inválida' });
    }
    if (pathname.startsWith('/api/')) {
      await handleAPI(req, res, pathname, parsed.query);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (e) {
    console.error('Error:', e);
    if (!res.headersSent) sendJSON(res, 500, { error: 'Error interno del servidor' });
  }
});

server.listen(PORT, () => {
  console.log(`Vic's Vault escuchando en http://localhost:${PORT}`);
});
