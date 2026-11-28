'use strict';

// Exportación de la guía de estudio. No regenera el informe de cinco páginas
// ni ejecuta pruebas que cambien las evidencias ya existentes.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');

async function main() {
  const output = path.join(__dirname, '..', 'entrega');
  const browser = await chromium.launch(process.env.VAULT_BROWSER_PATH
    ? { executablePath: process.env.VAULT_BROWSER_PATH }
    : { channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
    await page.goto(pathToFileURL(path.join(output, 'guia-proyecto.html')).href);
    const check = await page.evaluate(() => ({
      chapters: document.querySelectorAll('.chapter').length,
      broken: [...document.querySelectorAll('a[href^="#"]')]
        .filter((a) => !document.getElementById(a.getAttribute('href').slice(1)))
        .map((a) => a.getAttribute('href')),
      overflow: document.documentElement.scrollWidth > innerWidth,
    }));
    assert.deepEqual(check.broken, [], 'El índice debe llevar a secciones reales');
    assert.equal(check.overflow, false, 'La guía no debe desbordarse horizontalmente');
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({
      path: path.join(output, 'guia-proyecto.pdf'),
      preferCSSPageSize: true,
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font:9px Arial;width:100%;text-align:center;color:#596579">Vic’s Vault · Guía de estudio · <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
    assert.ok(pages > 0);
    fs.writeFileSync(path.join(output, 'validacion-guia.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      source: 'guia-proyecto.html', pages, chapters: check.chapters,
      brokenAnchors: check.broken, horizontalOverflow: check.overflow,
    }, null, 2));
    console.log(`Guía exportada: ${pages} páginas; ${check.chapters} secciones; índice válido.`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
