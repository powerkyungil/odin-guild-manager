'use strict';

// Cache policy for the web pages served by server.js.
//
// - HTML is always revalidated (Cache-Control: no-cache), so a deploy is seen
//   on the next page load.
// - Local JS/CSS references inside HTML are rewritten to ?v=<content hash> at
//   serve time. A changed file gets a new URL automatically; nobody has to bump
//   a version by hand.
// - A JS/CSS request whose v matches the file's current hash may be cached for
//   a year (the URL changes when the content does). Any other JS/CSS request is
//   revalidated, so an old or missing version can never pin stale code.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const HASHED_ASSET = /\.(?:js|css)$/i;
const HTML_FILE = /\.html$/i;
// src="app.js", href="theme.css?v=15", src='./nav.js' — local files only.
const ASSET_REFERENCE = /(\b(?:src|href)\s*=\s*)(["'])(?![a-z][a-z0-9+.-]*:|\/\/|#)([^"'?#\s]+\.(?:js|css))(?:\?[^"'#]*)?(#[^"']*)?\2/gi;

const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';

const createStaticAssets = (rootDir) => {
    const root = path.resolve(rootDir);
    const hashCache = new Map();

    const resolveInsideRoot = (relativePath) => {
        const absolute = path.resolve(root, `.${path.posix.sep}${relativePath.replace(/^\/+/, '')}`);
        return absolute === root || absolute.startsWith(`${root}${path.sep}`) ? absolute : null;
    };

    const hashFile = (absolutePath) => {
        let stat;
        try {
            stat = fs.statSync(absolutePath);
        } catch (error) {
            return null;
        }
        if (!stat.isFile()) return null;
        const cached = hashCache.get(absolutePath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.hash;
        const hash = crypto.createHash('sha256').update(fs.readFileSync(absolutePath)).digest('hex').slice(0, 12);
        hashCache.set(absolutePath, { mtimeMs: stat.mtimeMs, size: stat.size, hash });
        return hash;
    };

    // htmlUrlPath is the request path of the page, e.g. /boss_schedule.html.
    const rewriteHtml = (html, htmlUrlPath = '/') => {
        const baseDir = path.posix.dirname(htmlUrlPath);
        return html.replace(ASSET_REFERENCE, (match, attribute, quote, assetPath, fragment = '') => {
            const urlPath = assetPath.startsWith('/') ? assetPath : path.posix.join(baseDir, assetPath);
            const absolute = resolveInsideRoot(urlPath);
            const hash = absolute && hashFile(absolute);
            if (!hash) return match;
            return `${attribute}${quote}${assetPath}?v=${hash}${fragment}${quote}`;
        });
    };

    const sendHtml = (req, res, absolutePath, status = 200) => {
        let html;
        try {
            html = fs.readFileSync(absolutePath, 'utf8');
        } catch (error) {
            return false;
        }
        const urlPath = `/${path.relative(root, absolutePath).split(path.sep).join('/')}`;
        res.status(status);
        res.set('Cache-Control', REVALIDATE);
        res.type('html');
        // res.send adds an ETag and answers 304 for a fresh conditional GET.
        res.send(rewriteHtml(html, urlPath));
        return true;
    };

    // Serves *.html through the rewriter; everything else goes to express.static.
    const htmlMiddleware = (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        let decodedPath;
        try {
            decodedPath = decodeURIComponent(req.path);
        } catch (error) {
            return next();
        }
        if (!HTML_FILE.test(decodedPath)) return next();
        if (decodedPath.split('/').some(segment => segment.startsWith('.'))) return next();
        const absolute = resolveInsideRoot(decodedPath);
        if (!absolute || !fs.existsSync(absolute)) return next();
        if (!sendHtml(req, res, absolute)) return next();
    };

    // For express.static's setHeaders option.
    const setStaticHeaders = (res, filePath) => {
        if (HTML_FILE.test(filePath)) {
            res.setHeader('Cache-Control', REVALIDATE);
            return;
        }
        if (!HASHED_ASSET.test(filePath)) return;
        const requestedVersion = res.req && res.req.query ? res.req.query.v : undefined;
        const currentHash = hashFile(filePath);
        res.setHeader(
            'Cache-Control',
            currentHash && requestedVersion === currentHash ? IMMUTABLE : REVALIDATE
        );
    };

    return { rewriteHtml, sendHtml, htmlMiddleware, setStaticHeaders, hashFile };
};

module.exports = { createStaticAssets, IMMUTABLE, REVALIDATE };
