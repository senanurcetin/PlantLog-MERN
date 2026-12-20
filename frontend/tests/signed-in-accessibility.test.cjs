const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const path = require('node:path');
const { mkdirSync, writeFileSync } = require('node:fs');
const { chromium } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

const repoRoot = path.resolve(__dirname, '..', '..');
const backendRoot = path.join(repoRoot, 'backend');
const frontendRoot = path.join(repoRoot, 'frontend');
const artifactDir = path.join(frontendRoot, 'test-artifacts');
const mongoose = require(path.join(backendRoot, 'node_modules', 'mongoose'));
const frontendUrl = 'http://localhost:5173';
const apiUrl = 'http://127.0.0.1:5000/api/health';
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function waitForService(url) {
    for (let i = 0; i < 150; i++) {
        try {
            const response = await fetch(url);
            if (response.ok) return;
        } catch { /* Starting up */ }
        await sleep(200);
    }
    throw new Error('Service never became healthy: ' + url);
}

// Signed-in screens against a disposable local API and MongoDB: axe WCAG 2.0/2.1
// A/AA on every authenticated view, both dialogs and both viewports, plus the
// keyboard behaviour axe cannot see (skip link, dialog focus, Escape, return focus).
test('signed-in PlantLog screens: no serious/critical WCAG A/AA findings and working keyboard paths',
    { timeout: 180000 }, async (t) => {
        const database = 'plantlog_a11y_' + randomUUID().replaceAll('-', '');
        const mongoURI = 'mongodb://127.0.0.1:27017/' + database;
        const backend = spawn(process.execPath, [path.join(backendRoot, 'dist', 'server.js')], {
            cwd: backendRoot, stdio: 'ignore',
            env: { ...process.env, PORT: '5000', MONGO_URI: mongoURI,
                JWT_SECRET: randomBytes(48).toString('hex') },
        });
        const vite = spawn(process.execPath, [
            path.join(frontendRoot, 'node_modules', 'vite', 'bin', 'vite.js'),
            'preview', '--host', 'localhost', '--port', '5173', '--strictPort',
        ], { cwd: frontendRoot, stdio: 'ignore' });
        let browser;
        t.after(async () => {
            if (browser) await browser.close();
            vite.kill();
            backend.kill();
            const cleanup = await mongoose.createConnection(mongoURI, { serverSelectionTimeoutMS: 5000 }).asPromise();
            try { await cleanup.dropDatabase(); } finally { await cleanup.close(); }
        });

        await Promise.all([waitForService(apiUrl), waitForService(frontendUrl + '/login')]);
        browser = await chromium.launch({
            headless: true,
            ...(process.env.PLANTLOG_BROWSER_CHANNEL ? { channel: process.env.PLANTLOG_BROWSER_CHANNEL } : {}),
        });
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        const page = await context.newPage();

        const scans = [];
        const keyboard = [];
        let viewport = 'desktop-1280';
        async function scan(view) {
            // Let Tailwind colour transitions settle so contrast is measured on final colours.
            await page.waitForTimeout(350);
            const report = await new AxeBuilder({ page })
                .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
            scans.push({
                view, viewport,
                testedRules: report.passes.length,
                incompleteRules: report.incomplete.map(x => x.id),
                violations: report.violations.map(v => ({
                    id: v.id, impact: v.impact, help: v.help,
                    affectedElements: v.nodes.length,
                    // Selectors only: no page text, tokens or user data are stored.
                    selectors: v.nodes.slice(0, 12).map(node => node.target.join(' ')),
                })),
            });
        }
        const focusedName = () => page.evaluate(() => {
            const el = document.activeElement;
            return el ? (el.getAttribute('aria-label') || el.id || el.textContent || '').trim() : '';
        });

        let failure;
        try {
            const unique = randomUUID().replaceAll('-', '');
            const password = 'ci-synthetic-password-2026';

            await page.goto(frontendUrl + '/login', { waitUntil: 'networkidle' });
            await scan('login');
            await page.goto(frontendUrl + '/register', { waitUntil: 'networkidle' });
            await scan('register');
            await page.getByLabel('Full name').fill('A11y CI Operator');
            await page.getByLabel('Email').fill('a11y' + unique + '@example.com');
            await page.getByLabel('Password', { exact: true }).fill(password);
            await page.getByLabel('Confirm password').fill(password);
            await page.getByRole('button', { name: 'Create operator account' }).click();
            await page.getByRole('heading', { name: 'Welcome back, A11y CI Operator' }).waitFor();
            await scan('dashboard-empty');

            // 2.4.1 Bypass Blocks: the first Tab stop skips the navigation.
            await page.keyboard.press('Tab');
            assert.equal(await focusedName(), 'Skip to main content', 'first Tab must reach the skip link');
            assert.equal(await page.getByRole('link', { name: 'Skip to main content' }).isVisible(), true,
                'skip link must be visible while focused');
            await page.keyboard.press('Enter');
            assert.equal(await page.evaluate(() => document.activeElement?.id), 'main-content',
                'skip link must move focus to the main content');
            keyboard.push('skip-link');

            // Asset dialog: labelled, focus inside, Escape closes, focus returns.
            await page.getByRole('link', { name: 'Asset Registry' }).click();
            await page.getByRole('button', { name: 'Add Asset' }).waitFor();
            await scan('assets-empty');
            const addAsset = page.getByRole('button', { name: 'Add Asset' });
            await addAsset.click();
            const assetDialog = page.getByRole('dialog', { name: 'Register New Asset' });
            await assetDialog.waitFor();
            assert.equal(await assetDialog.getAttribute('aria-modal'), 'true');
            assert.equal(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null), true,
                'opening the dialog must move focus into it');
            for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
            assert.equal(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null), true,
                'Tab must stay inside the open dialog');
            await scan('asset-dialog');
            await page.keyboard.press('Escape');
            await assetDialog.waitFor({ state: 'detached' });
            assert.equal(await addAsset.evaluate(el => el === document.activeElement), true,
                'closing the dialog must return focus to Add Asset');
            keyboard.push('asset-dialog-focus');

            await addAsset.click();
            await assetDialog.getByLabel('Name').fill('A11y pump ' + unique.slice(0, 6));
            await assetDialog.getByLabel('Serial Number').fill('A11Y-' + unique);
            await assetDialog.getByLabel('Category').selectOption('machinery');
            await assetDialog.getByLabel('Location').fill('Synthetic bay');
            await assetDialog.getByRole('button', { name: 'Save Asset' }).click();
            await assetDialog.waitFor({ state: 'detached' });
            await page.getByText('A11Y-' + unique).first().waitFor();
            await scan('assets-with-row');
            await page.getByRole('button', { name: 'View' }).click();
            await page.getByRole('region', { name: 'Selected asset details' }).waitFor();
            await scan('asset-detail');

            // Log dialog and the lifecycle controls of a saved incident.
            await page.getByRole('link', { name: 'Maintenance Logs' }).click();
            const newLog = page.getByRole('button', { name: 'New Log Entry' });
            await newLog.click();
            const logDialog = page.getByRole('dialog', { name: 'Create Log Entry' });
            await logDialog.waitFor();
            await scan('log-dialog');
            await logDialog.getByLabel('Asset').selectOption({ index: 1 });
            await logDialog.getByLabel('Log Type').selectOption('incident');
            await logDialog.getByLabel('Title').fill('A11y synthetic incident');
            await logDialog.getByLabel('Description').fill('Synthetic accessibility check; no real equipment.');
            await logDialog.getByRole('button', { name: 'Save Log Entry' }).click();
            await page.getByRole('heading', { name: 'A11y synthetic incident' }).waitFor();
            await scan('logs-with-incident');
            assert.equal(await newLog.evaluate(el => el === document.activeElement), true,
                'saving must return focus to New Log Entry');
            keyboard.push('log-dialog-focus');

            await page.getByRole('link', { name: 'Maintenance Analytics' }).click();
            await page.getByRole('heading', { name: 'Maintenance lifecycle insights' }).waitFor();
            await scan('analytics');

            viewport = 'mobile-390';
            await page.setViewportSize({ width: 390, height: 844 });
            const mobileNav = page.getByRole('navigation', { name: 'Mobile primary navigation' });
            for (const [link, ready] of [
                ['Dashboard', page.getByRole('heading', { name: /Welcome back/ })],
                ['Asset Registry', page.getByRole('button', { name: 'Add Asset' })],
                ['Maintenance Logs', page.getByRole('button', { name: 'New Log Entry' })],
                ['Maintenance Analytics', page.getByRole('heading', { name: 'Maintenance lifecycle insights' })],
            ]) {
                await mobileNav.getByRole('link', { name: link }).click();
                await ready.waitFor();
                await scan(link.toLowerCase().replaceAll(' ', '-'));
            }
        } catch (error) {
            failure = error;
            mkdirSync(artifactDir, { recursive: true });
            await page.screenshot({ path: path.join(artifactDir, 'signed-in-a11y-failure.png'), fullPage: true })
                .catch(() => undefined);
        } finally {
            mkdirSync(artifactDir, { recursive: true });
            const violations = scans.flatMap(s => s.violations.map(v => ({ view: s.view, viewport: s.viewport, ...v })));
            const blockers = violations.filter(v => v.impact === 'critical' || v.impact === 'serious');
            writeFileSync(path.join(artifactDir, 'signed-in-accessibility.json'), JSON.stringify({
                schemaVersion: 1,
                scope: 'Signed-in screens and dialogs on a disposable local API; axe WCAG 2/2.1 A/AA plus keyboard checks',
                scans,
                keyboardChecksPassed: keyboard,
                summary: {
                    completedViewScans: scans.length,
                    totalViolations: violations.length,
                    seriousOrCritical: blockers.length,
                    moderateOrMinor: violations.length - blockers.length,
                },
                certification: false,
                manualScreenReaderReviewComplete: false,
            }, null, 2) + '\n');
            if (failure) throw failure;
            assert.equal(scans.length, 14, 'Must audit 10 desktop states and 4 mobile views');
            assert.equal(blockers.length, 0,
                'Automated serious/critical accessibility defects on signed-in screens: ' +
                JSON.stringify(blockers.slice(0, 20)));
        }
    });
