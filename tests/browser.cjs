'use strict';

/*
 * Prueba de integración con Chrome REAL e IndexedDB REAL.
 * Copiamos el proyecto a un directorio temporal y arrancamos su backend real:
 * apagarlo, reiniciarlo y leer su db.json no altera los datos del estudiante.
 * Ejecutar: npm run test:browser (requiere Chrome instalado).
 */
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function main() {
  const root = path.join(__dirname, '..');
  // Opcional: guardar evidencia reproducible, sin añadir pantallas a la app.
  const evidenceDir = process.env.VAULT_EVIDENCE_DIR && path.resolve(process.env.VAULT_EVIDENCE_DIR);
  const evidence = [];
  const originalDB = fs.readFileSync(path.join(root, 'data', 'db.json'));
  if (evidenceDir) fs.mkdirSync(evidenceDir, { recursive: true });
  const temp = fs.mkdtempSync(path.join(process.env.TEMP || os.tmpdir(), 'vault-offline-'));
  for (const file of ['server.js', 'public', 'data']) {
    fs.cpSync(path.join(root, file), path.join(temp, file), { recursive: true });
  }
  const dbPath = path.join(temp, 'data', 'db.json');
  const seed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  seed.ratings = {};
  seed.setlist = [];
  delete seed.syncReceipts;
  fs.writeFileSync(dbPath, JSON.stringify(seed));
  const songId = seed.albums[0].songs[0].id;
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  let backend;
  let browser;
  async function start() {
    backend = spawn(process.execPath, ['server.js'], {
      cwd: temp, env: { ...process.env, PORT: String(port) }, stdio: 'ignore',
    });
    for (let attempt = 0; attempt < 100; attempt++) {
      try { if ((await fetch(`${origin}/api/albums`)).ok) return; } catch {}
      await delay(50);
    }
    throw new Error('El servidor de prueba no arrancó');
  }
  async function stop() {
    if (!backend || backend.exitCode !== null) return;
    const closed = new Promise((resolve) => backend.once('exit', resolve));
    backend.kill();
    await closed;
  }
  try {
    await start();
    const launchOptions = process.env.VAULT_BROWSER_PATH
      ? { executablePath: process.env.VAULT_BROWSER_PATH }
      : { channel: 'chrome' };
    launchOptions.viewport = { width: 1440, height: 1050 };
    const profile = path.join(temp, 'chrome-profile');
    browser = await chromium.launchPersistentContext(profile, launchOptions);
    let context = browser;
    let page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin);
    await page.waitForFunction(() => document.querySelectorAll('.album-card').length === 16);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.album-card').length === 16);

    const local = () => page.evaluate(async (id) => {
      return (await VaultDB.read()).records.find((record) => record.songId === id);
    }, songId);
    // IndexedDB devuelve promesas: comprobamos el resultado resuelto en cada
    // vuelta, no la veracidad de un objeto Promise dentro del sondeo del DOM.
    const waitStatus = async (status, score) => {
      for (let attempt = 0; attempt < 300; attempt++) {
        const record = await local();
        if (record?.status === status && record.score === score) return;
        await delay(50);
      }
      throw new Error(`No se alcanzó ${status}/${score}: ${JSON.stringify(await local())}`);
    };
    const selectScore = async (score) => {
      const wasOpen = await page.locator('#album-modal').evaluate((el) => el.open);
      if (!wasOpen) {
        await page.locator('.album-card').first().click();
      }
      await page.locator(`[data-song="${songId}"][data-score="${score}"]`).click();
    };
    async function capture(name, title) {
      if (!evidenceDir) return;
      // La primera imagen es una captura directa de la aplicación sin inyectar UI.
      const wasOpen = await page.locator('#album-modal').evaluate((el) => el.open);
      if (!wasOpen) {
        await page.locator('.album-card').first().click();
      }
      await page.waitForFunction(() => document.querySelector('.sync-status'));
      const localData = await page.evaluate(() => VaultDB.read());
      const serverData = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      const capturedAt = new Date().toISOString();
      fs.writeFileSync(path.join(evidenceDir, `${name}-indexeddb.json`), JSON.stringify(localData, null, 2));
      fs.writeFileSync(path.join(evidenceDir, `${name}-servidor.json`), JSON.stringify(serverData, null, 2));
      await page.screenshot({ path: path.join(evidenceDir, `${name}-app.png`) });

      // Esta segunda vista NO se presenta como DevTools: es un visor de los
      // JSON exportados de IDB y del archivo real, con procedencia explícita.
      const escape = (value) => String(value).replace(/[&<>"']/g, (c) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const inspection = `<!doctype html><html lang="es"><meta charset="utf-8">
        <title>${escape(title)}</title><style>
        body{font:17px Arial,sans-serif;margin:38px;color:#152135;background:#f2f5fa}
        h1{font-size:28px} p{line-height:1.5} .grid{display:grid;grid-template-columns:1fr 1fr;gap:22px}
        article{background:white;border:1px solid #cad4e0;border-radius:8px;padding:20px}
        h2{font-size:21px}pre{font:15px/1.5 Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
        small{color:#43546b}code{overflow-wrap:anywhere}
        </style><h1>${escape(title)}</h1>
        <p>Exportación de datos reales · ${escape(capturedAt)}<br>
        Origen de prueba: <code>${escape(origin)}</code></p>
        <div class="grid"><article><h2>IndexedDB · VicsVaultDB / ratings</h2>
        <small>Lectura directa: (await VaultDB.read()).records</small>
        <pre>${escape(JSON.stringify(localData.records, null, 2))}</pre></article>
        <article><h2>Persistencia del backend · db.json</h2>
        <small>Archivo leído con fs.readFileSync; no se sustituyó el backend.</small>
        <pre>${escape(JSON.stringify({ ratings: serverData.ratings, syncReceipts: serverData.syncReceipts || {} }, null, 2))}</pre>
        </article></div>
        <p><small>Visor técnico generado a partir de las lecturas. No es una captura
        del panel DevTools ni una pantalla añadida al proyecto.
        Se incluyen los JSON completos de esta fase para verificar los valores.</small></p></html>`;
      fs.writeFileSync(path.join(evidenceDir, `${name}-inspeccion.html`), inspection);
      const inspector = await context.newPage();
      await inspector.setContent(inspection);
      await inspector.screenshot({ path: path.join(evidenceDir, `${name}-datos.png`), fullPage: true });
      await inspector.close();
      if (!wasOpen) await page.locator('#modal-close').click();
      evidence.push({ name, title, capturedAt, local: localData.records, remoteRatings: serverData.ratings });
    }

    // RF01/04/05: crear y editar offline, recargar, conservar una sola fila.
    await stop();
    await context.setOffline(true);
    await selectScore(3);
    await waitStatus('pending', 3);
    await capture('01-create-offline', 'CREATE offline: score 3 pendiente, todavía no existe en el servidor');
    await selectScore(5);
    await waitStatus('pending', 5);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.album-card').length === 16);
    assert.equal((await local()).score, 5);
    assert.equal((await local()).status, 'pending');
    // RF01 también exige cerrar y volver a abrir el navegador, no solo recargar.
    await browser.close();
    browser = await chromium.launchPersistentContext(profile, launchOptions);
    context = browser;
    await context.setOffline(true);
    page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin);
    await page.waitForFunction(() => document.querySelectorAll('.album-card').length === 16);
    assert.equal((await local()).score, 5);
    assert.equal((await local()).status, 'pending');
    await capture('02-persistencia', 'CREATE + UPDATE: score 5 conservado después de cerrar y reabrir Chrome');
    console.log('PASS: CREATE + UPDATE offline; persistencia tras recargar y cerrar/reabrir Chrome');

    // RF06: restablecer el backend real y observar db.json, no una simulación.
    await start();
    await context.setOffline(false);
    await page.locator('#btn-sync').click();
    await waitStatus('synced', 5);
    let remote = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.equal(remote.ratings[songId], 5);
    assert.equal(Object.keys(remote.ratings).length, 1);
    console.log('PASS: CREATE sincronizado y persistido en db.json');
    await capture('03-create-synced', 'CREATE confirmado: score 5 sincronizado con el backend');

    // RF05: UPDATE de la misma fila mientras el backend no existe.
    await stop();
    await context.setOffline(true);
    await selectScore(2);
    await waitStatus('pending', 2);
    await capture('04-update-offline', 'UPDATE offline: mismo songId, score 2 pendiente; servidor conserva 5');
    await page.locator('#modal-close').click();
    await start();
    await context.setOffline(false);
    await page.locator('#btn-sync').click();
    await waitStatus('synced', 2);
    remote = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.equal(remote.ratings[songId], 2);
    assert.equal(Object.keys(remote.ratings).length, 1);
    console.log('PASS: UPDATE offline actualiza el mismo registro remoto');
    await capture('05-update-synced', 'UPDATE confirmado: misma clave con score 2 en el servidor');

    // RF07/08: el servidor guarda pero perdemos la respuesta en la red.
    let lostBody;
    let routeFailure;
    await page.route(`**/api/ratings/${songId}`, async (route) => {
      lostBody = route.request().postDataJSON();
      try {
        await route.fetch({ timeout: 5000 }); // Ejecutar persistencia real.
      } catch (error) {
        routeFailure = error.message;
      }
      await route.abort('failed').catch(() => {}); // El cliente nunca recibe el ACK.
    });
    await selectScore(4);
    await waitStatus('error', 4);
    assert.equal(routeFailure, undefined);
    assert.equal(JSON.parse(fs.readFileSync(dbPath, 'utf8')).ratings[songId], 4);
    assert.equal((await local()).operation.id, lostBody.operationId);
    await capture('06-respuesta-perdida', 'Respuesta perdida: cliente en error, pero el servidor ya guardó score 4');
    await page.locator('#modal-close').click();
    await page.unroute(`**/api/ratings/${songId}`);
    await page.locator('#btn-sync').click();
    await waitStatus('synced', 4);
    await page.locator('#btn-sync').click();
    await waitStatus('synced', 4);
    remote = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    assert.equal(remote.ratings[songId], 4);
    assert.equal(Object.keys(remote.ratings).length, 1);
    assert.equal(Object.keys(remote.syncReceipts).length, 3);
    console.log('PASS: respuesta perdida, reintento real y ausencia de duplicados');
    await capture('07-reintento-sin-duplicados', 'Reintento confirmado: un registro y tres recibos, sin copias adicionales');
    if (await page.locator('#album-modal').evaluate((el) => el.open)) {
      await page.locator('#modal-close').click();
    }

    // RF10: el setlist conserva su comportamiento original.
    await page.locator('.album-card').first().click();
    await page.locator(`[data-add="${songId}"]`).click();
    await page.waitForFunction(() => document.querySelector('#setlist-count').textContent === '1');
    await page.locator('#modal-close').click();
    await page.locator('[data-tab="setlist"]').click();
    await page.locator(`[data-remove="${songId}"]`).click();
    await page.waitForFunction(() => document.querySelector('#setlist-count').textContent === '0');
    assert.deepEqual(errors, []);
    console.log('PASS: setlist original operativo; sin errores JavaScript');
    console.log(`Base de datos de prueba: ${dbPath}`);
    assert.equal(Buffer.compare(originalDB, fs.readFileSync(path.join(root, 'data', 'db.json'))), 0);
    if (evidenceDir) {
      fs.writeFileSync(path.join(evidenceDir, 'manifest.json'), JSON.stringify({
        generatedAt: new Date().toISOString(),
        node: process.version,
        browser: browser.browser().version(),
        testOrigin: origin,
        temporaryDB: dbPath,
        originalDBUnchanged: true,
        originalDBSHA256: createHash('sha256').update(originalDB).digest('hex'),
        sourceSHA256: Object.fromEntries(
          ['server.js', 'public/js/app.js', 'public/js/db.js', 'public/js/sync.js', 'public/sw.js']
            .map((file) => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')])
        ),
        result: 'PASS',
        evidence,
      }, null, 2));
    }
  } finally {
    if (browser) await browser.close();
    await stop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
