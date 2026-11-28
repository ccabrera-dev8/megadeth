'use strict';

/*
 * Pruebas automatizadas aisladas: fake-indexeddb solo es una dependencia de
 * desarrollo. La aplicación usa el IndexedDB real del navegador y Node puro.
 * Nunca escribimos calificaciones de prueba en data/db.json.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { IDBFactory } = require('fake-indexeddb');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function browserHarness(indexedDB = new IDBFactory()) {
  const events = new EventTarget();
  const timers = new Map();
  let timerId = 0;
  const calls = [];
  let network = async (url, options) => {
    const body = JSON.parse(options.body);
    return Response.json({
      ok: true,
      songId: decodeURIComponent(url.split('/').pop()),
      operationId: body.operationId,
      score: body.score,
    });
  };
  const browser = {
    indexedDB,
    crypto: { randomUUID },
    console,
    AbortController,
    CustomEvent,
    navigator: {},
    document: { addEventListener() {}, visibilityState: 'visible' },
    setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval() {},
    dispatchEvent: events.dispatchEvent.bind(events),
    addEventListener: events.addEventListener.bind(events),
    fetch: async (...args) => { calls.push(args); return network(...args); },
  };
  browser.window = browser;
  const context = vm.createContext(browser);
  for (const file of ['db.js', 'sync.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', file), 'utf8'), context);
  }
  return {
    db: browser.VaultDB,
    sync: browser.VaultSync,
    calls,
    timers,
    set network(fn) { network = fn; },
  };
}

async function record(h, id = 'one') {
  return (await h.db.read()).records.find((item) => item.songId === id);
}

test('RF01/04: offline CREATE persists after reopening IndexedDB', async () => {
  const storage = new IDBFactory();
  const first = browserHarness(storage);
  await first.db.mergeRemote([{ id: 'album' }], {}, ['one']);
  await first.db.rate('one', 3);
  const reopened = browserHarness(storage);
  const local = await reopened.db.read();
  assert.equal(local.albums[0].id, 'album');
  assert.deepEqual(local.setlist, ['one']);
  assert.equal(local.records.length, 1);
  assert.equal(local.records[0].score, 3);
  assert.equal(local.records[0].status, 'pending');
  assert.equal(first.calls.length, 0);
});

test('RF05: CREATE + UPDATE coalesces into one record with its latest score', async () => {
  const h = browserHarness();
  await h.db.rate('one', 3);
  await h.db.rate('one', 5);
  const operation = await h.db.prepare('one');
  assert.equal(operation.type, 'CREATE');
  assert.equal(operation.score, 5);
  assert.equal((await h.db.read()).records.length, 1);
  await h.db.settle('one', operation);
  assert.equal((await record(h)).status, 'synced');
  await h.db.rate('one', 4);
  assert.equal((await h.db.prepare('one')).type, 'UPDATE');
});

test('RF05/06: editing during an in-flight request remains pending after the old ACK', async () => {
  const h = browserHarness();
  await h.db.rate('one', 2);
  const old = await h.db.prepare('one');
  await h.db.rate('one', 5);
  assert.equal((await h.db.prepare('one')).id, old.id);
  assert.equal((await h.db.prepare('one')).score, 2);
  await h.db.settle('one', old);
  assert.equal((await record(h)).status, 'pending');
  assert.equal((await record(h)).score, 5);
  const latest = await h.db.prepare('one');
  assert.notEqual(latest.id, old.id);
  assert.equal(latest.type, 'UPDATE');
  assert.equal(latest.score, 5);
  await h.db.settle('one', latest);
  assert.equal((await record(h)).status, 'synced');
});

test('Remote refresh never overwrites pending/error records or newer synced edits', async () => {
  const h = browserHarness();
  await h.db.mergeRemote([], { one: 2 }, []);
  const baseline = await h.db.read();
  await h.db.rate('one', 4);
  await h.db.mergeRemote([], { one: 1 }, []);
  assert.equal((await record(h)).score, 4);
  const operation = await h.db.prepare('one');
  await h.db.settle('one', operation, 'Offline');
  const pendingBaseline = await h.db.read();
  await h.db.mergeRemote([], { one: 1 }, []);
  assert.equal((await record(h)).status, 'error');
  await h.db.settle('one', operation);
  await h.db.mergeRemote([], { one: 1 }, [], pendingBaseline);
  assert.equal((await record(h)).score, 4);
  await h.db.saveSetlist(['two']);
  // Este GET empezó cuando el score era 2 y el setlist estaba vacío.
  await h.db.mergeRemote([], { one: 2 }, [], baseline);
  assert.equal((await record(h)).score, 4);
  assert.deepEqual((await h.db.read()).setlist, ['two']);
});

test('RF07: HTTP errors retain the operation, expose error and schedule a retry', async () => {
  const h = browserHarness();
  await h.db.rate('one', 3);
  h.network = async () => Response.json({ error: 'Servidor ocupado' }, { status: 503 });
  await h.sync.sync();
  const failed = await record(h);
  assert.equal(failed.status, 'error');
  assert.equal(failed.error, 'Servidor ocupado');
  assert.equal(failed.score, 3);
  assert.equal([...h.timers.values()][0].delay, 2000);
  const id = failed.operation.id;
  h.network = async () => Response.json({ ok: true, operationId: id, songId: 'one', score: 3 });
  await h.sync.sync(true);
  assert.equal((await record(h)).status, 'synced');
  assert.equal(h.timers.size, 0);
});

test('RF06/08: lost server response retries the same UUID and does not create copies', async () => {
  const h = browserHarness();
  const receipts = new Map();
  const remote = new Map();
  let loseResponse = true;
  h.network = async (_, options) => {
    const { operationId, score } = JSON.parse(options.body);
    if (!receipts.has(operationId)) {
      remote.set('one', score);
      receipts.set(operationId, score);
    }
    if (loseResponse) { loseResponse = false; throw new Error('Respuesta perdida'); }
    return Response.json({ ok: true, operationId, songId: 'one', score });
  };
  await h.db.rate('one', 5);
  await h.sync.sync();
  assert.equal((await record(h)).status, 'error');
  assert.equal(remote.get('one'), 5);
  await h.sync.sync(true);
  await h.sync.sync(true);
  assert.equal((await record(h)).status, 'synced');
  assert.equal(receipts.size, 1);
  assert.equal(remote.size, 1);
  assert.equal(h.calls.length, 2);
  assert.equal(JSON.parse(h.calls[0][1].body).operationId, JSON.parse(h.calls[1][1].body).operationId);
});

test('Only one sync cycle runs per tab, and edits made during fetch are subsequently sent', async () => {
  const h = browserHarness();
  await h.db.rate('one', 2);
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  h.network = async (_, options) => {
    const body = JSON.parse(options.body);
    if (h.calls.length === 1) { started(); await barrier; }
    return Response.json({ ok: true, operationId: body.operationId, songId: 'one', score: body.score });
  };
  const first = h.sync.sync();
  assert.equal(h.sync.sync(), first);
  await ready;
  await h.db.rate('one', 5);
  release();
  await first;
  assert.equal(h.calls.length, 2);
  assert.equal((await record(h)).score, 5);
  assert.equal((await record(h)).status, 'synced');
});

test('Malformed ACKs and backend outages never mark a record synced', async () => {
  const h = browserHarness();
  await h.db.rate('one', 4);
  h.network = async () => Response.json({ ok: true });
  await h.sync.sync();
  assert.equal((await record(h)).status, 'error');
  h.network = async () => { throw new Error('Failed to fetch'); };
  await h.sync.sync(true);
  assert.equal((await record(h)).score, 4);
  assert.equal((await record(h)).status, 'error');
});

test('Removing a rating retains the existing zero-score behavior without losing pending state', async () => {
  const h = browserHarness();
  await h.db.mergeRemote([], { one: 5 }, []);
  await h.db.rate('one', 5); // Misma calavera: quitar calificación.
  assert.equal((await record(h)).score, 0);
  assert.equal((await record(h)).status, 'pending');
  await h.sync.sync();
  assert.equal((await record(h)).status, 'synced');
  assert.equal(JSON.parse(h.calls[0][1].body).score, 0);
});
