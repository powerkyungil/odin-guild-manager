const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { API_ORIGIN_LINE, MANIFEST, REQUIRED_FILES, isDeployable, rewriteHtml, buildWeb } = require('./build-web');

const repoRoot = path.resolve(__dirname, '..');
const hash12 = (content) => crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);

// --- rewriteHtml: which references change and how ---
const hashes = new Map([['/app.js', 'aaaaaaaaaaaa'], ['/theme.css', 'bbbbbbbbbbbb'], ['/sub/local.js', 'cccccccccccc']]);
const hashFor = (urlPath) => hashes.get(urlPath) || null;
const page = rewriteHtml([
  '<link rel="stylesheet" href="theme.css?v=15">',
  '<script src="app.js?v=20"></script>',
  "<script src='/app.js'></script>",
  '<script src="./app.js#x"></script>',
  '<script src="https://cdn.example.com/app.js"></script>',
  '<script src="//cdn.example.com/app.js"></script>',
  '<script src="missing.js?v=3"></script>',
  '<script src="../app.js"></script>',
  '<a href="#top">top</a>'
].join('\n'), '/page.html', hashFor);
assert.ok(page.includes('href="theme.css?v=bbbbbbbbbbbb"'), page);
assert.ok(page.includes('src="app.js?v=aaaaaaaaaaaa"'), 'manual versions are replaced');
assert.ok(page.includes("src='/app.js?v=aaaaaaaaaaaa'"), 'single quotes and absolute paths');
assert.ok(page.includes('src="./app.js?v=aaaaaaaaaaaa#x"'), 'fragments are kept');
assert.ok(page.includes('src="https://cdn.example.com/app.js"'), 'external URLs stay untouched');
assert.ok(page.includes('src="//cdn.example.com/app.js"'), 'protocol-relative URLs stay untouched');
assert.ok(page.includes('src="missing.js?v=3"'), 'unknown files keep their reference');
assert.ok(page.includes('src="../app.js?v=aaaaaaaaaaaa"'), '../ at the root resolves to /app.js, as in browsers');
assert.ok(page.includes('href="#top"'));
const nested = rewriteHtml('<script src="local.js"></script><script src="../app.js"></script>', '/sub/nested.html', hashFor);
assert.equal(nested, '<script src="local.js?v=cccccccccccc"></script><script src="../app.js?v=aaaaaaaaaaaa"></script>');

// --- which repository files are published ---
for (const file of ['.github/workflows/web.yml', '.gitignore', 'README.md', 'package.json', 'package-lock.json',
  'server.js', 'scripts/build-web.js', 'ops/deploy-web.sh', 'ops/nginx/hanulon-web-cache.conf', 'icons/.keep']) {
  assert.equal(isDeployable(file), false, file);
}
for (const file of ['app.js', 'login.html', 'theme.css', 'icons/favicon-32.png']) assert.equal(isDeployable(file), true, file);

// --- full build of this repository ---
const sourceStatus = execFileSync('git', ['status', '--porcelain', '--', '*.html', 'api-config.js'], { cwd: repoRoot, encoding: 'utf8' });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'odin-web-build-'));
try {
  const outDir = path.join(work, 'web');
  const archivePath = path.join(work, 'web-release.tgz');
  const { files } = buildWeb({ repoRoot, outDir, archivePath });

  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.deepEqual(files, tracked.filter(isDeployable).sort());
  for (const required of REQUIRED_FILES) assert.ok(files.includes(required), required);
  assert.equal(files.filter((file) => file.endsWith('.html')).length, 20, 'all 20 pages are published');

  // api-config.js: the same-origin line, then the untouched source.
  const apiConfig = fs.readFileSync(path.join(outDir, 'api-config.js'), 'utf8');
  assert.equal(apiConfig, API_ORIGIN_LINE + fs.readFileSync(path.join(repoRoot, 'api-config.js'), 'utf8'));

  // Every local script/style in every page points at the hash of the built file,
  // and stripping the queries gives back the source page.
  const stripQuery = (html) => html.replace(/(\b(?:src|href)\s*=\s*["'][^"'?#\s]+\.(?:js|css))\?[^"'#]*/gi, '$1');
  for (const name of files.filter((file) => file.endsWith('.html'))) {
    const built = fs.readFileSync(path.join(outDir, name), 'utf8');
    const refs = [...built.matchAll(/\b(?:src|href)=["'](?![a-z][a-z0-9+.-]*:|\/\/)([^"'?#]+\.(?:js|css))(\?[^"'#]*)?["']/gi)];
    assert.ok(refs.length > 0, `${name} loads local assets`);
    for (const [, assetPath, query] of refs) {
      assert.equal(query, `?v=${hash12(fs.readFileSync(path.join(outDir, assetPath)))}`, `${name} -> ${assetPath}`);
    }
    assert.equal(stripQuery(built), stripQuery(fs.readFileSync(path.join(repoRoot, name), 'utf8')), `${name} only gains hash queries`);
  }
  const schedule = fs.readFileSync(path.join(outDir, 'boss_schedule.html'), 'utf8');
  assert.ok(schedule.includes(`app.js?v=${hash12(fs.readFileSync(path.join(outDir, 'app.js')))}`));
  assert.ok(schedule.includes(`api-config.js?v=${hash12(apiConfig)}`), 'hash covers the patched api-config.js');
  assert.ok(fs.readFileSync(path.join(outDir, 'menu.html'), 'utf8').includes('home.js?v='));

  // Manifest: sha256sum format for every file, nothing else.
  const manifest = fs.readFileSync(path.join(outDir, MANIFEST), 'utf8').trim().split('\n');
  assert.deepEqual(manifest.map((line) => line.slice(66)), files);
  for (const line of manifest) {
    const [digest, file] = [line.slice(0, 64), line.slice(66)];
    assert.equal(digest, crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, file))).digest('hex'), file);
  }

  // Archive: exactly the manifest and the files, relative paths, regular files only.
  const entries = execFileSync('tar', ['-tzf', archivePath], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(entries, [MANIFEST, ...files]);
  assert.ok(entries.every((entry) => !entry.startsWith('/') && !entry.split('/').includes('..')));

  // The build never touches source files.
  assert.equal(execFileSync('git', ['status', '--porcelain', '--', '*.html', 'api-config.js'], { cwd: repoRoot, encoding: 'utf8' }), sourceStatus);
  assert.throws(() => buildWeb({ repoRoot, outDir: repoRoot }), /contains the repository/);

  console.log(`web build checks passed (${files.length} files)`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
