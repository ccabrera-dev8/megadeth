'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const root = path.join(__dirname, '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function serverHarness() {
  let db = {
    albums: [{ id: 'album', songs: [{ id: 'one' }, { id: 'two' }] }],
    ratings: {},
    setlist: [],
  };
  let handler;
  let temporary;
  const reads = [];
  const fakeFs = {
    readFileSync: () => JSON.stringify(db),
    // Simulamos también el rename atómico: write solo prepara el archivo.
    writeFileSync: (_, text) => { temporary = JSON.parse(text); },
    renameSync: () => { db = temporary; },
    readFile: (file, callback) => {
      reads.push(file);
      callback(new Error('Missing file'));
    },
  };
  vm.runInNewContext(source('server.js'), {
    require: (id) => {
      if (id === 'fs') return fakeFs;
      if (id === 'http') return {
        createServer: (fn) => {
          handler = fn;
          return { listen() {} };
        },
      };
      return require(id);
    },
    __dirname: root,
    process: { env: {} },
    Buffer,
    console: { log() {}, error() {} },
  });
  function start(method, url) {
    const req = Object.assign(new EventEmitter(), { method, url, destroy() {} });
    const res = {
      headersSent: false,
      writeHead(status) { this.status = status; this.headersSent = true; },
      end(body) { this.body = body; },
    };
    const done = handler(req, res);
    return {
      res,
      done,
      async finish(body) {
        req.emit('data', JSON.stringify(body));
        req.emit('end');
        await done;
        return res;
      },
    };
  }
  return { start, reads, get db() { return db; } };
}

test('Concurrent writes preserve ratings, setlist additions and unrelated data', async () => {
  const h = serverHarness();
  const a = h.start('PUT', '/api/ratings/one');
  const b = h.start('PUT', '/api/ratings/two');
  await a.finish({ score: 4 });
  await b.finish({ score: 5 });
  assert.deepEqual(h.db.ratings, { one: 4, two: 5 });

  const c = h.start('POST', '/api/setlist');
  const d = h.start('POST', '/api/setlist');
  await c.finish({ songId: 'one' });
  await d.finish({ songId: 'two' });
  assert.deepEqual(h.db.setlist, ['one', 'two']);

  const clear = h.start('PUT', '/api/setlist');
  await h.start('PUT', '/api/ratings/one').finish({ score: 2 });
  await clear.finish({ clear: true });
  assert.deepEqual(h.db.ratings, { one: 2, two: 5 });
  assert.deepEqual(h.db.setlist, []);
});

test('Concurrent duplicate additions still return 409', async () => {
  const h = serverHarness();
  const a = h.start('POST', '/api/setlist');
  const b = h.start('POST', '/api/setlist');
  assert.equal((await a.finish({ songId: 'one' })).status, 201);
  assert.equal((await b.finish({ songId: 'one' })).status, 409);
  assert.deepEqual(h.db.setlist, ['one']);
});

test('Existing rating and setlist operations keep their API behavior', async () => {
  const h = serverHarness();
  const send = (method, url, body) => h.start(method, url).finish(body);
  assert.equal((await send('PUT', '/api/ratings/one', { score: 5 })).status, 200);
  assert.equal((await send('PUT', '/api/ratings/one', { score: 0 })).status, 200);
  assert.deepEqual(h.db.ratings, {});
  assert.equal((await send('PUT', '/api/ratings/one', { score: 6 })).status, 400);
  assert.equal((await send('PUT', '/api/ratings/missing', { score: 1 })).status, 404);
  for (const songId of ['one', 'two']) {
    assert.equal((await send('POST', '/api/setlist', { songId })).status, 201);
  }
  assert.equal((await send('PUT', '/api/setlist', { order: ['two', 'one'] })).status, 200);
  assert.deepEqual(h.db.setlist, ['two', 'one']);
  assert.equal((await send('PUT', '/api/setlist', { order: ['one', 'one'] })).status, 400);
  assert.equal((await send('PUT', '/api/setlist', { order: ['missing'] })).status, 400);
  assert.equal((await send('DELETE', '/api/setlist/two', {})).status, 200);
  assert.deepEqual(h.db.setlist, ['one']);
  assert.equal((await send('DELETE', '/api/setlist/two', {})).status, 404);
});

test('Non-object bodies and malformed URLs return 400', async () => {
  const h = serverHarness();
  for (const [method, url] of [
    ['PUT', '/api/ratings/one'],
    ['POST', '/api/setlist'],
    ['PUT', '/api/setlist'],
  ]) {
    for (const body of [null, [], 42, 'text', true]) {
      assert.equal((await h.start(method, url).finish(body)).status, 400);
    }
  }
  for (const url of ['/bad%ZZ', '/api/ratings/%ZZ']) {
    const request = h.start('GET', url);
    await request.done;
    assert.equal(request.res.status, 400);
  }
});

test('Static paths cannot escape into a directory sharing the public prefix', async () => {
  const h = serverHarness();
  for (const url of ['/../public-private/secret.txt', '/%2e%2e/server.js']) {
    const request = h.start('GET', url);
    await request.done;
    assert.equal(request.res.status, 403);
  }
  assert.equal(h.reads.length, 0);
  const request = h.start('GET', '/index.html');
  await request.done;
  assert.deepEqual(h.reads, [path.join(root, 'public', 'index.html')]);
});

test('WHATWG parsing preserves query handling, invalid URL errors and traversal protection', async () => {
  const h = serverHarness();
  for (const url of ['/api/albums?sort=year', 'http://localhost/api/albums?sort=year']) {
    const request = h.start('GET', url);
    await request.done;
    assert.equal(request.res.status, 200);
    assert.equal(JSON.parse(request.res.body).albums[0].id, 'album');
  }
  const invalid = h.start('GET', 'http://[invalid');
  await invalid.done;
  assert.equal(invalid.res.status, 400);
  const traversal = h.start('GET', '/%2e%2e/public-private/secret.txt?download=1');
  await traversal.done;
  assert.equal(traversal.res.status, 403);
  assert.equal(h.reads.length, 0);
});

function workerHarness() {
  const listeners = {};
  const puts = [];
  const deleted = [];
  let network = async () => new Response('ok');
  let cached;
  let failCache = false;
  vm.runInNewContext(source('public/sw.js'), {
    URL,
    Response,
    console: { log() {}, warn() {} },
    self: {
      location: { origin: 'http://localhost' },
      addEventListener: (name, listener) => { listeners[name] = listener; },
      skipWaiting() {},
      clients: { claim() {} },
    },
    caches: {
      open: async () => ({
        put: async (req, res) => {
          if (failCache) throw new Error('Quota exceeded');
          puts.push({ url: req.url, body: await res.text() });
        },
      }),
      match: async () => cached,
      keys: async () => ['megadeth-v1', 'megadeth-v2', 'megadeth-v3', 'megadeth-v4', 'other-app-cache'],
      delete: async (name) => { deleted.push(name); },
    },
    fetch: (...args) => network(...args),
  });
  return {
    puts, deleted,
    set network(fn) { network = fn; },
    set cached(value) { cached = value; },
    set failCache(value) { failCache = value; },
    async activate() {
      let done;
      listeners.activate({ waitUntil: (p) => { done = p; } });
      await done;
    },
    async fetch(url, method = 'GET', headers = {}) {
      const pending = [];
      let response;
      listeners.fetch({
        request: { url, method, headers: new Headers(headers) },
        waitUntil: (p) => pending.push(p),
        respondWith: (p) => { response = p; },
      });
      const result = await response;
      await Promise.all(pending);
      return result;
    },
  };
}

test('Worker caches successful API and static responses, but not errors', async () => {
  const h = workerHarness();
  for (const pathname of ['/api/ratings', '/img/albums/cover.jpg']) {
    const response = await h.fetch('http://localhost' + pathname);
    assert.equal(await response.text(), 'ok');
  }
  assert.equal(h.puts.length, 2);
  h.network = async () => new Response('error', { status: 500 });
  assert.equal((await h.fetch('http://localhost/api/ratings')).status, 500);
  assert.equal(h.puts.length, 2);
});

test('Worker serves cached data offline and handles a missing fallback', async () => {
  const h = workerHarness();
  h.network = async () => { throw new Error('Offline'); };
  h.cached = new Response('cached');
  assert.equal(await (await h.fetch('http://localhost/api/ratings')).text(), 'cached');
  h.cached = undefined;
  assert.equal((await h.fetch('http://localhost/api/ratings')).type, 'error');
});

test('Cache failures do not discard successful network responses', async () => {
  const h = workerHarness();
  h.failCache = true;
  assert.equal(await (await h.fetch('http://localhost/api/ratings')).text(), 'ok');
});

test('Worker ignores mutations and other origins; cleanup preserves unrelated caches', async () => {
  const h = workerHarness();
  assert.equal(await h.fetch('http://localhost/api/setlist', 'POST'), undefined);
  assert.equal(await h.fetch('http://localhost/index.html', 'POST'), undefined);
  assert.equal(await h.fetch('https://example.com/api/albums'), undefined);
  assert.equal(await h.fetch('http://localhost/api/ratings', 'GET', { 'X-Vault-Network': '1' }), undefined);
  await h.activate();
  assert.deepEqual(h.deleted, ['megadeth-v1', 'megadeth-v2', 'megadeth-v3']);
});

test('Lost ACK retries do not duplicate or roll back later updates', async () => {
  const h = serverHarness();
  const first = { score: 3, operationId: 'ad715145-ccfe-489c-aebd-b8bc50bb1b4a' };
  const second = { score: 5, operationId: 'ad715145-ccfe-489c-aebd-b8bc50bb1b4b' };
  const send = (body) => h.start('PUT', '/api/ratings/one').finish(body);
  assert.equal((await send(first)).status, 200); // Suponemos que este ACK se pierde.
  assert.equal((await send(first)).status, 200);
  assert.deepEqual(h.db.ratings, { one: 3 });
  assert.equal((await send(second)).status, 200);
  const retry = await send(first);
  assert.equal(retry.status, 200);
  assert.equal(JSON.parse(retry.body).operationId, first.operationId);
  assert.deepEqual(h.db.ratings, { one: 5 }); // Reintento viejo no revierte UPDATE.
  assert.equal(Object.keys(h.db.syncReceipts).length, 2);
  assert.equal((await send({ ...first, score: 1 })).status, 409);
  assert.equal((await send({ score: 4, operationId: '__proto__' })).status, 400);
});
