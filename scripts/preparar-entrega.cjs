'use strict';

/*
 * Genera documentación/evidencias, no modifica la lógica ni los datos de la app.
 * Usa pruebas reales y conserva sus salidas; nunca fabrica resultados exitosos.
 * Requiere npm ci y Google Chrome, o VAULT_BROWSER_PATH con otro ejecutable.
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright');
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
  // --pdf-only permite completar el nombre y reimprimir sin repetir las pruebas.
  // Requiere una ejecución completa anterior con manifest y evidencias válidos.
  if (!process.argv.includes('--pdf-only')) {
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
  <ul><li><a href="documento-tecnico.pdf">Documento técnico (5 páginas, PDF)</a> ·
  <a href="documento-tecnico.html">Fuente editable HTML</a></li>
  <li>Video de demostración:
  <a href="https://drive.google.com/drive/folders/1g8-0BHQ8_tMMHows_cp8poqVilHDZlIG?usp=sharing">Google Drive</a></li>
  <li><a href="guia-demostracion.md">Guion, preguntas y lista de entrega</a></li>
  <li><a href="guia-proyecto.pdf">Guía de estudio: carpetas y archivos</a> ·
  <a href="guia-proyecto.html">Versión navegable</a></li>
  <li><a href="pruebas-unitarias.txt">Salida real de pruebas unitarias</a> ·
  <a href="prueba-navegador.txt">Salida real de integración</a></li>
  <li><a href="evidencias/manifest.json">Procedencia, hashes y resultados</a></li></ul>
  <p class="note">Revisa tus datos personales en el documento antes de entregar.
  Estas evidencias se obtuvieron con una copia temporal del proyecto y persistencia real.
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
  <p>Las capturas no sustituyen la demostración individual ni el video.</p></body></html>`;
  fs.writeFileSync(path.join(output, 'index.html'), gallery);

  const browser = await chromium.launch(process.env.VAULT_BROWSER_PATH
    ? { executablePath: process.env.VAULT_BROWSER_PATH }
    : { channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
    await page.goto(pathToFileURL(path.join(output, 'documento-tecnico.html')).href);
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({
      path: path.join(output, 'documento-tecnico.pdf'),
      preferCSSPageSize: true,
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font:9px Arial;width:100%;text-align:center;color:#596579">Vic’s Vault · Documento técnico · <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    // Chrome escribe los nodos /Page sin comprimir: contamos páginas reales,
    // no solo el número de secciones de HTML.
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
    assert.equal(pages, 5, `El documento debe tener 5 páginas y produjo ${pages}`);

    // Vistas de revisión fuera del repositorio: no saturan los entregables.
    const review = path.join(process.env.LOCALAPPDATA || output, 'Temp', 'opencode', 'vault-report-review');
    fs.mkdirSync(review, { recursive: true });
    for (let i = 0; i < 5; i++) {
      await page.locator('section').nth(i).screenshot({ path: path.join(review, `pagina-${i + 1}.png`) });
    }
    fs.writeFileSync(path.join(output, 'validacion-documento.json'), JSON.stringify({
      generatedAt: new Date().toISOString(), pages, format: 'A4',
      source: 'documento-tecnico.html', reviewDirectory: review,
    }, null, 2));
    console.log(`PDF verificado: ${pages} páginas. Entrega: ${output}`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
