const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const express = require('express');
const { mountFrontend, resolveFrontendDist } = require('../dist/utils/frontendStatic.js');

function fixture() {
    const dir = mkdtempSync(path.join(tmpdir(), 'plantlog-dist-'));
    mkdirSync(path.join(dir, 'assets'));
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
    writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
    return dir;
}

test('FRONTEND_DIST_DIR is optional and must hold a built index.html', () => {
    assert.equal(resolveFrontendDist(undefined), undefined);
    assert.equal(resolveFrontendDist('  '), undefined);
    const empty = mkdtempSync(path.join(tmpdir(), 'plantlog-empty-'));
    try {
        assert.throws(() => resolveFrontendDist(empty), /built index\.html/);
    } finally { rmSync(empty, { recursive: true, force: true }); }
});

test('app shell and assets are served; API paths never get the shell', async (t) => {
    const dir = fixture();
    const app = express();
    app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
    mountFrontend(app, resolveFrontendDist(dir));
    app.use((req, res) => res.status(404).json({ message: 'Not found' }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const html = { headers: { Accept: 'text/html' } };

    const shell = await fetch(base + '/dashboard', html);
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /id="root"/);
    assert.equal(shell.headers.get('cache-control'), 'no-cache');

    const asset = await fetch(base + '/assets/index-abc123.js');
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('cache-control'), /immutable/);

    assert.equal((await fetch(base + '/api/health')).status, 200);
    const unknownApi = await fetch(base + '/api/unknown', html);
    assert.equal(unknownApi.status, 404);
    assert.match(unknownApi.headers.get('content-type'), /json/);
    assert.equal((await fetch(base + '/api', html)).status, 404);
    // Traversal outside the dist folder is not served.
    assert.notEqual((await fetch(base + '/..%2f..%2fetc%2fpasswd')).status, 500);
    const traversal = await fetch(base + '/assets/..%2f..%2findex.html', { headers: { Accept: 'application/json' } });
    assert.equal(traversal.status, 404);
});
