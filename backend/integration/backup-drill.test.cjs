const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync, existsSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { runDrill } = require('../scripts/atlas-backup-drill.cjs');
const User = require('../dist/models/User.js').default;
const Asset = require('../dist/models/Asset.js').default;
const AuditEvent = require('../dist/models/AuditEvent.js').default;

// Local disposable database only: the drill is exercised end to end here so
// the owner-run version against Atlas uses tested code.
test('owner backup drill restores an exact copy and leaves originals alone', { timeout: 60000 }, async (t) => {
    const database = 'plantlog_drill_' + randomUUID().replace(/-/g, '');
    const uri = 'mongodb://127.0.0.1:27017/' + database;
    const backupDir = mkdtempSync(path.join(tmpdir(), 'plantlog-drill-'));
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
    t.after(async () => {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
        rmSync(backupDir, { recursive: true, force: true });
    });

    await Promise.all([User.init(), Asset.init(), AuditEvent.init()]);
    const user = await User.create({ name: 'Synthetic Drill Operator',
        email: 'drill-' + randomUUID() + '@example.com',
        password: '$2a$10$synthetic.fixture.value.not.a.login.hash.2026', role: 'operator' });
    const asset = await Asset.create({ name: 'Synthetic pump', serialNumber: 'DRL-1',
        category: 'equipment', location: 'Test bay', status: 'operational', createdBy: user._id });
    await AuditEvent.create({ action: 'log.update', outcome: 'success', statusCode: 200,
        actorId: user._id, resourceType: 'asset', resourceId: asset._id, occurredAt: new Date() });
    const usersBefore = await mongoose.connection.db.collection('users').find({}).toArray();

    const { proof, archivePath } = await runDrill({ uri, backupDir });
    assert.equal(proof.result, 'PASS');
    assert.equal(proof.collections.users.count, 1);
    assert.equal(proof.collections.assets.count, 1);
    assert.equal(proof.collections.audit_events.count, 1);
    assert.equal(proof.originalsTouched, false);
    assert.ok(existsSync(archivePath), 'backup file is kept');
    assert.ok(!readFileSync(path.join(backupDir, path.basename(archivePath)
        .replace('.ejson.gz', '.drill.json')), 'utf8').includes('mongodb://'), 'proof holds no URI');

    const left = (await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray())
        .map(c => c.name).filter(n => n.startsWith('drill_'));
    assert.deepEqual(left, [], 'temporary collections are dropped');
    const usersAfter = await mongoose.connection.db.collection('users').find({}).toArray();
    assert.deepEqual(usersAfter, usersBefore, 'original collection unchanged');
});
