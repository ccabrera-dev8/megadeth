'use strict';

/*
 * Genera documentación/evidencias, no modifica la lógica ni los datos de la app.
 * Usa pruebas reales y conserva sus salidas; nunca fabrica resultados exitosos.
 * Requiere npm ci y Google Chrome, o VAULT_BROWSER_PATH con otro ejecutable.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const output = path.join(root, 'entrega');
const evidenceDir = path.join(output, 'evidencias');

function run(args, log, extraEnv = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    timeout: 180000,
  });
  const text = (result.stdout || '') + (result.stderr || '');
  fs.writeFileSync(path.join(output, log), text);
  process.stdout.write(text);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `Falló la prueba; consulta ${log}`);
}

async function main() {
  fs.mkdirSync(evidenceDir, { recursive: true });
  const tests = fs.readdirSync(path.join(root, 'tests'))
    .filter((file) => file.endsWith('.test.js'))
    .map((file) => path.join('tests', file));
  // --gallery-only regenera la galería sin repetir las pruebas.
  // Requiere una ejecución completa anterior con manifest y evidencias válidos.
  if (!process.argv.includes('--gallery-only')) {
    run(['--test', ...tests], 'pruebas-unitarias.txt');
    run(['tests/browser.cjs'], 'prueba-navegador.txt', { VAULT_EVIDENCE_DIR: evidenceDir });
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(evidenceDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.result, 'PASS');
  assert.equal(manifest.evidence.length, 7);
  const escape = (value) => String(value).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const gallery = `<!doctype html><html lang="es"><head><meta charset="utf-8">
  <title>Vic's Vault · Entregables y evidencias</title><style>
  body{font:16px/1.55 Arial,sans-serif;background:#f2f4f8;color:#182438;max-width:1120px;margin:35px auto;padding:0 20px}
  h1,h2{color:#850c20}a{color:#174e99}article{background:white;padding:24px;margin:24px 0;border-radius:9px;border:1px solid #d2d9e4}
  img{width:100%;border:1px solid #ccd4df;margin-top:15px}code{overflow-wrap:anywhere}
  .note{background:#fff3d8;padding:15px;border-left:4px solid #bd8625}
  </style></head><body><h1>Vic's Vault · Entregables y evidencias</h1>
  <p>Pruebas ejecutadas: ${escape(manifest.generatedAt)} · ${escape(manifest.node)} · Chrome ${escape(manifest.browser)}.</p>
  <ul><li><a href="documento-tecnico.pdf">Documento técnico (PDF)</a> ·
  <a href="documento-tecnico.docx">Versión Word</a></li>
  <li>Video de demostración:
  <a href="https://drive.google.com/drive/folders/1g8-0BHQ8_tMMHows_cp8poqVilHDZlIG?usp=sharing">Google Drive</a></li>
  <li><a href="pruebas-unitarias.txt">Salida real de pruebas unitarias</a> ·
  <a href="prueba-navegador.txt">Salida real de integración</a></li>
  <li><a href="evidencias/manifest.json">Procedencia, hashes y resultados</a></li></ul>
  <p class="note">Estas evidencias se obtuvieron con una copia temporal del proyecto y persistencia real.
  Los visores de datos muestran exportaciones directas: no se hacen pasar por DevTools.
  La base original quedó intacta.</p>
  ${manifest.evidence.map((item) => `<article><h2>${escape(item.title)}</h2>
    <p>${escape(item.capturedAt)} · origen <code>${escape(manifest.testOrigin)}</code></p>
    <p><a href="evidencias/${item.name}-app.png">Captura de la aplicación</a> ·
    <a href="evidencias/${item.name}-datos.png">Captura de exportaciones reales</a> ·
    <a href="evidencias/${item.name}-inspeccion.html">Visor técnico</a><br>
    <a href="evidencias/${item.name}-indexeddb.json">IndexedDB exportado</a> ·
    <a href="evidencias/${item.name}-servidor.json">db.json del servidor</a></p>
    <img loading="lazy" src="evidencias/${item.name}-app.png" alt="Captura directa de la aplicación: ${escape(item.title)}">
    </article>`).join('\n')}
  ${fs.existsSync(path.join(evidenceDir, 'devtools-01-pending.png')) ? `<h2>Chrome DevTools: Application → IndexedDB → VicsVaultDB → ratings</h2>
  <article><h2>Calificación pendiente (sin conexión)</h2>
    <p>Panel real de DevTools junto a la app: <code>status: "pending"</code>, <code>confirmedScore: 0</code>.</p>
    <img loading="lazy" src="evidencias/devtools-01-pending.png" alt="DevTools mostrando la calificación pendiente en IndexedDB"></article>
  <article><h2>Calificación sincronizada</h2>
    <p>Tras restablecer la conexión: <code>status: "synced"</code>, <code>confirmedScore: 3</code>.
    <a href="evidencias/devtools-servidor.json">db.json del servidor</a> con la misma calificación.</p>
    <img loading="lazy" src="evidencias/devtools-02-synced.png" alt="DevTools mostrando la calificación sincronizada en IndexedDB"></article>` : ''}
  </body></html>`;
  fs.writeFileSync(path.join(output, 'index.html'), gallery);
  // El documento técnico se edita en Word (documento-tecnico.docx) y su PDF se exporta desde Word.
  console.log(`Evidencias y galería actualizadas. Entrega: ${output}`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
