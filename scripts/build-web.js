#!/usr/bin/env node
'use strict';

// Builds the static release served by nginx on hanul-on.site.
//
//   node scripts/build-web.js [--out build/web] [--archive build/web-release.tgz]
//
// - Takes the tracked files (git ls-files) minus repository-only files
//   (dot files, *.md, package*.json, scripts/, ops/, server.js).
// - Prepends the same-origin API line to api-config.js.
// - Rewrites local JS/CSS references in HTML to ?v=<hash of the built file>,
//   so every deploy that changes a script or stylesheet changes its URL.
// - Writes .sha256sums (checked and removed by the server entry point) and
//   packs everything into a tar.gz. Source files are never modified.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const API_ORIGIN_LINE = 'window.ODIN_API_ORIGIN = window.location.origin;\n';
const MANIFEST = '.sha256sums';
const HASH_LENGTH = 12;
// Pages and scripts the server refuses to activate a release without.
const REQUIRED_FILES = ['login.html', 'menu.html', 'boss_schedule.html', 'privacy.html', 'delete-account.html', 'api-config.js', 'app.js'];
// src="app.js", href="theme.css?v=15", src='./nav.js': local files only.
const ASSET_REFERENCE = /(\b(?:src|href)\s*=\s*)(["'])(?![a-z][a-z0-9+.-]*:|\/\/|#)([^"'?#\s]+\.(?:js|css))(?:\?[^"'#]*)?(#[^"']*)?\2/gi;

const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex');

const isDeployable = (file) => {
  const segments = file.split('/');
  if (segments.some((segment) => segment.startsWith('.'))) return false;
  if (/\.md$/i.test(file)) return false;
  if (['package.json', 'package-lock.json', 'server.js'].includes(file)) return false;
  if (['scripts', 'ops'].includes(segments[0])) return false;
  return true;
};

const listDeployableFiles = (repoRoot) => execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)
  .filter(isDeployable)
  .sort();

// hashFor(urlPath) returns the asset hash for a root-relative path like
// "/app.js", or null when the file is not part of the release.
const rewriteHtml = (html, htmlUrlPath, hashFor) => {
  const baseDir = path.posix.dirname(htmlUrlPath);
  return html.replace(ASSET_REFERENCE, (match, attribute, quote, assetPath, fragment = '') => {
    // Resolved like a browser would: "../" never climbs above the web root.
    const urlPath = path.posix.normalize(assetPath.startsWith('/') ? assetPath : path.posix.join(baseDir, assetPath));
    const hash = hashFor(urlPath);
    if (!hash) return match;
    return `${attribute}${quote}${assetPath}?v=${hash}${fragment}${quote}`;
  });
};

const transformSource = (file, content) => {
  if (file !== 'api-config.js') return content;
  const source = content.toString('utf8');
  if (source.startsWith(API_ORIGIN_LINE)) return content;
  return Buffer.from(API_ORIGIN_LINE + source, 'utf8');
};

const buildWeb = ({ repoRoot, outDir, archivePath }) => {
  const root = path.resolve(repoRoot);
  const out = path.resolve(outDir);
  if (root === out || root.startsWith(`${out}${path.sep}`)) {
    throw new Error(`Refusing to build into ${out}: it contains the repository.`);
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const files = listDeployableFiles(root);
  for (const required of REQUIRED_FILES) {
    if (!files.includes(required)) throw new Error(`Required file missing from the release: ${required}`);
  }

  const contents = new Map();
  for (const file of files) contents.set(file, transformSource(file, fs.readFileSync(path.join(root, file))));

  const assetHashes = new Map();
  for (const [file, content] of contents) {
    if (/\.(?:js|css)$/i.test(file)) assetHashes.set(`/${file}`, sha256(content).slice(0, HASH_LENGTH));
  }
  const hashFor = (urlPath) => assetHashes.get(urlPath) || null;
  for (const [file, content] of contents) {
    if (/\.html$/i.test(file)) contents.set(file, Buffer.from(rewriteHtml(content.toString('utf8'), `/${file}`, hashFor), 'utf8'));
  }

  const manifest = [];
  for (const [file, content] of contents) {
    const target = path.join(out, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    manifest.push(`${sha256(content)}  ${file}`);
  }
  fs.writeFileSync(path.join(out, MANIFEST), `${manifest.join('\n')}\n`);

  if (archivePath) {
    const archive = path.resolve(archivePath);
    fs.mkdirSync(path.dirname(archive), { recursive: true });
    fs.rmSync(archive, { force: true });
    // List files explicitly: no directory entries, no ./ prefix, no extended
    // attributes or macOS metadata (COPYFILE_DISABLE).
    execFileSync('tar', ['--no-xattrs', '-czf', archive, '-C', out, '--', MANIFEST, ...files], {
      env: { ...process.env, COPYFILE_DISABLE: '1' }
    });
  }
  return { files, assetHashes, outDir: out, archivePath: archivePath ? path.resolve(archivePath) : null };
};

module.exports = { API_ORIGIN_LINE, MANIFEST, REQUIRED_FILES, isDeployable, listDeployableFiles, rewriteHtml, buildWeb };

if (require.main === module) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  const repoRoot = path.resolve(__dirname, '..');
  const result = buildWeb({
    repoRoot,
    outDir: option('--out', path.join(repoRoot, 'build', 'web')),
    archivePath: option('--archive', path.join(repoRoot, 'build', 'web-release.tgz'))
  });
  console.log(`Built ${result.files.length} files into ${path.relative(repoRoot, result.outDir) || '.'}`);
  if (result.archivePath) console.log(`Archive: ${path.relative(repoRoot, result.archivePath)}`);
}
