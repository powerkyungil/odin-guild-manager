const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');

const { createStaticAssets, IMMUTABLE, REVALIDATE } = require('../static-assets');

const repoRoot = path.resolve(__dirname, '..');
const hashOf = (filePath) =>
  crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 12);

const startApp = (rootDir) => new Promise((resolve) => {
  const assets = createStaticAssets(rootDir);
  const app = express();
  app.use(assets.htmlMiddleware);
  app.use(express.static(rootDir, { setHeaders: assets.setStaticHeaders }));
  app.get('/page-route', (req, res) => assets.sendHtml(req, res, path.join(rootDir, 'page.html'), 503));
  const server = app.listen(0, '127.0.0.1', () => {
    resolve({ server, base: `http://127.0.0.1:${server.address().port}`, assets });
  });
});

(async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'odin-static-cache-'));
  fs.mkdirSync(path.join(fixture, 'sub'));
  fs.writeFileSync(path.join(fixture, 'app.js'), 'console.log("v1");\n');
  fs.writeFileSync(path.join(fixture, 'theme.css'), 'body{}\n');
  fs.writeFileSync(path.join(fixture, 'sub', 'local.js'), 'console.log("sub");\n');
  fs.writeFileSync(path.join(fixture, 'page.html'), [
    '<link rel="stylesheet" href="theme.css?v=15">',
    '<script src="app.js?v=20"></script>',
    "<script src='/app.js'></script>",
    '<script src="https://cdn.example.com/lib.js"></script>',
    '<script src="missing.js?v=3"></script>',
    '<a href="#top">top</a>'
  ].join('\n'));
  fs.writeFileSync(path.join(fixture, 'sub', 'nested.html'), '<script src="local.js"></script><script src="../app.js"></script>');
  fs.writeFileSync(path.join(fixture, 'secret.html'), 'outside');

  const { server, base } = await startApp(fixture);
  try {
    const appHash = hashOf(path.join(fixture, 'app.js'));
    const themeHash = hashOf(path.join(fixture, 'theme.css'));

    // HTML: always revalidated, local JS/CSS URLs carry content hashes.
    const page = await fetch(`${base}/page.html`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), REVALIDATE);
    assert.match(page.headers.get('content-type'), /text\/html/);
    const html = await page.text();
    assert.ok(html.includes(`href="theme.css?v=${themeHash}"`), html);
    assert.ok(html.includes(`src="app.js?v=${appHash}"`), html);
    assert.ok(html.includes(`src='/app.js?v=${appHash}'`), html);
    assert.ok(html.includes('src="https://cdn.example.com/lib.js"'), 'external URLs stay untouched');
    assert.ok(html.includes('src="missing.js?v=3"'), 'unknown files keep their reference');
    assert.ok(html.includes('href="#top"'));

    // A fresh conditional request gets 304 thanks to the ETag.
    const etag = page.headers.get('etag');
    assert.ok(etag, 'HTML response has an ETag');
    // (fetch adds Cache-Control: no-cache to conditional requests, so use http.)
    const notModifiedStatus = await new Promise((resolve, reject) => {
      http.get(`${base}/page.html`, { headers: { 'If-None-Match': etag } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(notModifiedStatus, 304);

    // Nested pages resolve relative asset paths from their own directory.
    const nested = await (await fetch(`${base}/sub/nested.html`)).text();
    assert.ok(nested.includes(`src="local.js?v=${hashOf(path.join(fixture, 'sub', 'local.js'))}"`), nested);
    assert.ok(nested.includes(`src="../app.js?v=${appHash}"`), nested);

    // Route-served pages (maintenance, login fallback) get the same treatment and status.
    const routed = await fetch(`${base}/page-route`);
    assert.equal(routed.status, 503);
    assert.equal(routed.headers.get('cache-control'), REVALIDATE);
    assert.ok((await routed.text()).includes(`app.js?v=${appHash}`));

    // JS/CSS: long cache only for the current hash; anything else revalidates.
    const current = await fetch(`${base}/app.js?v=${appHash}`);
    assert.equal(current.status, 200);
    assert.equal(current.headers.get('cache-control'), IMMUTABLE);
    for (const url of [`${base}/app.js?v=20`, `${base}/app.js`, `${base}/theme.css?v=old`]) {
      const response = await fetch(url);
      assert.equal(response.status, 200, url);
      assert.equal(response.headers.get('cache-control'), REVALIDATE, url);
    }

    // A deploy changes the content, hence the URL in the HTML and the cache policy.
    fs.writeFileSync(path.join(fixture, 'app.js'), 'console.log("v2 with guild dungeon");\n');
    const newHash = hashOf(path.join(fixture, 'app.js'));
    assert.notEqual(newHash, appHash);
    const redeployed = await (await fetch(`${base}/page.html`)).text();
    assert.ok(redeployed.includes(`src="app.js?v=${newHash}"`), redeployed);
    assert.equal((await fetch(`${base}/app.js?v=${appHash}`)).headers.get('cache-control'), REVALIDATE);
    assert.equal((await fetch(`${base}/app.js?v=${newHash}`)).headers.get('cache-control'), IMMUTABLE);

    // Path traversal never reaches files outside the root.
    const traversal = await fetch(`${base}/sub/..%2F..%2Fsecret.html`);
    assert.notEqual(await traversal.text(), 'outside');
  } finally {
    server.close();
    fs.rmSync(fixture, { recursive: true, force: true });
  }

  // Real pages: every local script/style in every HTML file gets a content hash.
  const repoAssets = createStaticAssets(repoRoot);
  const pages = fs.readdirSync(repoRoot).filter((name) => name.endsWith('.html'));
  for (const name of pages) {
    const rewritten = repoAssets.rewriteHtml(fs.readFileSync(path.join(repoRoot, name), 'utf8'), `/${name}`);
    const localRefs = [...rewritten.matchAll(/\b(?:src|href)=["'](?![a-z][a-z0-9+.-]*:|\/\/)([^"'?#]+\.(?:js|css))(\?[^"'#]*)?["']/gi)];
    for (const [, assetPath, query] of localRefs) {
      const expected = hashOf(path.join(repoRoot, assetPath));
      assert.equal(query, `?v=${expected}`, `${name} -> ${assetPath}`);
    }
  }
  const schedulePage = repoAssets.rewriteHtml(fs.readFileSync(path.join(repoRoot, 'boss_schedule.html'), 'utf8'), '/boss_schedule.html');
  assert.ok(schedulePage.includes(`app.js?v=${hashOf(path.join(repoRoot, 'app.js'))}`));
  const menuPage = repoAssets.rewriteHtml(fs.readFileSync(path.join(repoRoot, 'menu.html'), 'utf8'), '/menu.html');
  assert.ok(menuPage.includes(`home.js?v=${hashOf(path.join(repoRoot, 'home.js'))}`));

  console.log(`static cache policy checks passed (${pages.length} pages)`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
