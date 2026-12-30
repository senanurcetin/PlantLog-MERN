const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const contents = (file) => readFileSync(path.join(root, file), 'utf8');
const officialSources = [
    ['src/assets/nexusena-logo.svg', '8dc9b07958e30bae37672d9e3de22f82b018182e69b0823628e6e6f3fd26c8d8'],
    ['src/assets/nexusena-mark.svg', 'dee79f9dc80fc41333eba8066dab07dfae54cc97c289e3b48bda812647b6ce77'],
    ['src/assets/nexusena-midnight.svg', 'a9484455fdb854977bd62c84a583573f61e5a9875ebc864c95aafe3f662d0317'],
    ['public/nexusena-mark.svg', 'dee79f9dc80fc41333eba8066dab07dfae54cc97c289e3b48bda812647b6ce77'],
];

test('official NEXUSENA 2.0 Drive-exported SVG identity is unmodified', () => {
    for (const [file, hash] of officialSources) {
        // Git on Windows may check out SVG text as CRLF. Compare the
        // canonical LF representation so legitimate line-ending conversion
        // does not invalidate the original approved Drive content.
        const canonical = readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
        const digest = createHash('sha256').update(canonical, 'utf8').digest('hex');
        assert.equal(digest, hash, file + ' must match the approved Drive SVG');
    }
});

test('NEXUSENA logo and product name are available in demo and authenticated screens', () => {
    const brand = contents('src/components/NexusenaBrand.tsx');
    const shell = contents('src/components/Layout.tsx');
    const demo = contents('src/pages/Demo.tsx');
    const login = contents('src/pages/Login.tsx');
    const register = contents('src/pages/Register.tsx');
    assert.match(brand, /nexusena-logo\.svg/);
    assert.match(brand, /nexusena-mark\.svg/);
    assert.match(brand, /PlantLog/);
    for (const source of [shell, demo, login, register]) {
        assert.match(source, /<NexusenaBrand/);
    }
    assert.doesNotMatch(shell, /IND E-LOGBOOK/);
    assert.match(contents('index.html'), /href="\/nexusena-mark\.svg"/);
    assert.match(contents('index.html'), /NEXUSENA \/ PlantLog/);
});

test('approved palette is exposed as central design tokens', () => {
    const theme = contents('tailwind.config.js');
    const css = contents('src/index.css');
    for (const color of ['#0B0F19', '#061524', '#00E0FF',
        '#4EA8FF', '#8F9BFF', '#6E55C6', '#B9C5CE']) {
        assert.ok(theme.includes(color), color + ' missing from Tailwind theme');
        assert.ok(css.includes(color), color + ' missing from base CSS');
    }
});

test('guest-only production deployment cannot expose nonfunctional authentication routes', () => {
    const app = contents('src/App.tsx');
    const demo = contents('src/pages/Demo.tsx');
    assert.match(app, /VITE_PUBLIC_DEMO_ONLY/);
    assert.match(app, /<Route path="\/demo" element={<Demo \/>} \/>/);
    assert.match(app, /<Route path="\*" element={<Navigate to="\/demo" replace \/>} \/>/);
    assert.match(demo, /publicDemoOnly/);
    assert.match(demo, /View source on GitHub/);
    assert.match(demo, /Inspect project code/);
});
