#!/usr/bin/env node
/**
 * Owner-run backup and restore drill for the hosted PlantLog database
 * (MongoDB Atlas M0, which has no automated backups).
 *
 *   1. Backup: every collection of the connected database is exported, with
 *      its index definitions, to a gzipped Extended JSON file in
 *      backend/backups/. That file IS a usable backup: keep it private, it
 *      holds user e-mail addresses and password hashes.
 *   2. Restore: the backup file is read back from disk and loaded into
 *      temporary collections named drill_<random>_<collection> in the SAME
 *      database (the app's database user may only write to that database).
 *   3. Verify: document counts, SHA-256 of the canonical documents and index
 *      definitions must match the originals exactly.
 *   4. Clean up: only the drill_<random>_ collections created in step 2 are
 *      dropped. Original collections are never written to or dropped.
 *
 * The connection string is read from PLANTLOG_DRILL_MONGO_URI or typed at a
 * hidden prompt. It is never printed, logged or written to disk; on failure
 * only the phase and the error type are reported.
 *
 * Usage (from backend/, after `npm ci`):   node scripts/atlas-backup-drill.cjs
 */
const { randomBytes, createHash } = require('node:crypto');
const { mkdirSync, writeFileSync, readFileSync } = require('node:fs');
const { gzipSync, gunzipSync } = require('node:zlib');
const path = require('node:path');
const readline = require('node:readline');
const mongoose = require('mongoose');

const { EJSON } = mongoose.mongo.BSON;
const DRILL_PREFIX = 'drill_';
// Server-generated fields; every other option (text weights, TTL, collation,
// partial filters...) is part of the index definition and must be restored.
const INDEX_NOISE = new Set(['v', 'ns']);

/** Errors written by the drill itself; safe to show because they hold no URI. */
function drillError(message) {
    const err = new Error(message);
    err.drillOwn = true;
    return err;
}

const sha256 = data => createHash('sha256').update(data).digest('hex');
const canonical = docs => EJSON.stringify(docs, { relaxed: false });

/** Index definitions without server-generated noise (v, ns), sorted by name. */
function indexSpecs(raw) {
    return raw.filter(ix => ix.name !== '_id_').map(ix => {
        const spec = { name: ix.name };
        for (const field of Object.keys(ix).sort()) {
            if (field !== 'name' && !INDEX_NOISE.has(field)) spec[field] = ix[field];
        }
        return spec;
    }).sort((a, b) => a.name.localeCompare(b.name));
}

/** Names of the collections the drill backs up: never its own or system ones. */
function sourceCollections(names) {
    return names.filter(name => !name.startsWith(DRILL_PREFIX) && !name.startsWith('system.'))
        .sort();
}

function drillName(token, collection) {
    return DRILL_PREFIX + token + '_' + collection;
}

/** Refuses to touch any collection that this run did not create. */
function assertDrillOwned(token, name) {
    if (!/^[a-f0-9]{12}$/.test(token) || !name.startsWith(DRILL_PREFIX + token + '_')) {
        throw drillError('Refusing to drop a collection the drill did not create');
    }
}

async function snapshot(db, collection) {
    const docs = await db.collection(collection).find({}).sort({ _id: 1 }).toArray();
    const indexes = indexSpecs(await db.collection(collection).listIndexes().toArray());
    return { docs, indexes };
}

function fingerprint(snap) {
    return {
        count: snap.docs.length,
        sha256: sha256(canonical(snap.docs)),
        indexes: sha256(JSON.stringify(snap.indexes)),
    };
}

/**
 * Runs the drill against an already chosen URI. Returns a proof object that
 * holds counts and hashes only, never documents or the URI.
 */
async function runDrill({ uri, backupDir, log = () => {} }) {
    let phase = 'connect';
    const step = next => { phase = next; log(next); };
    const token = randomBytes(6).toString('hex');
    const created = [];
    const startedAt = new Date();
    const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 20000 })
        .asPromise().catch(err => { err.drillPhase = phase; throw err; });
    try {
        const db = conn.db;
        if (!db || !db.databaseName || db.databaseName === 'test') {
            throw drillError('The connection string must name the database, e.g. .../plantlog?...');
        }

        step('backup');
        const names = sourceCollections(
            (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name));
        if (names.length === 0) throw drillError('The database has no collections to back up');
        const backup = { format: 'plantlog-backup-v1', database: db.databaseName,
            createdAt: startedAt.toISOString(), collections: {} };
        const before = {};
        for (const name of names) {
            const snap = await snapshot(db, name);
            backup.collections[name] = snap;
            before[name] = fingerprint(snap);
        }
        mkdirSync(backupDir, { recursive: true });
        const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
        const archivePath = path.join(backupDir, 'plantlog-' + stamp + '.ejson.gz');
        const archive = gzipSync(Buffer.from(EJSON.stringify(backup, { relaxed: false })));
        writeFileSync(archivePath, archive, { mode: 0o600 });
        const backupDoneAt = new Date();

        step('restore');
        const restoredFile = EJSON.parse(gunzipSync(readFileSync(archivePath)).toString('utf8'),
            { relaxed: false });
        for (const name of names) {
            const target = drillName(token, name);
            created.push(target);
            await db.createCollection(target);
            const { docs, indexes } = restoredFile.collections[name];
            if (docs.length > 0) await db.collection(target).insertMany(docs, { ordered: true });
            if (indexes.length > 0) {
                await db.collection(target).createIndexes(indexes.map(spec => ({ ...spec })));
            }
        }
        const restoreDoneAt = new Date();

        step('verify');
        const after = {};
        for (const name of names) after[name] = fingerprint(await snapshot(db, drillName(token, name)));
        const mismatched = names.filter(name =>
            JSON.stringify(after[name]) !== JSON.stringify(before[name]));
        if (mismatched.length > 0) {
            throw drillError('Restored data differs from the original in: ' + mismatched.join(', '));
        }

        const proof = {
            schemaVersion: 1,
            result: 'PASS',
            database: db.databaseName,
            startedAt: startedAt.toISOString(),
            backupSeconds: (backupDoneAt - startedAt) / 1000,
            restoreAndVerifySeconds: (new Date() - backupDoneAt) / 1000,
            restoreSeconds: (restoreDoneAt - backupDoneAt) / 1000,
            archive: { file: path.basename(archivePath), bytes: archive.length, sha256: sha256(archive) },
            collections: before,
            originalsTouched: false,
            note: 'Logical restore into temporary collections of the same Atlas database. '
                + 'Not a point-in-time or cross-region recovery test.',
        };
        writeFileSync(path.join(backupDir, 'plantlog-' + stamp + '.drill.json'),
            JSON.stringify(proof, null, 2) + '\n');
        return { proof, archivePath };
    } catch (err) {
        err.drillPhase = err.drillPhase || phase;
        throw err;
    } finally {
        log('cleanup');
        for (const name of created) {
            try {
                assertDrillOwned(token, name);
                await conn.db.dropCollection(name);
            } catch (err) {
                if (err?.codeName !== 'NamespaceNotFound') {
                    process.stderr.write('Could not drop temporary collection ' + name + '\n');
                }
            }
        }
        await conn.close();
    }
}

function askHidden(question) {
    return new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout,
            terminal: true });
        let muted = false;
        rl._writeToOutput = text => { if (!muted) rl.output.write(text); };
        rl.question(question, answer => { rl.output.write('\n'); rl.close(); resolve(answer.trim()); });
        muted = true;
    });
}

async function main() {
    let uri = (process.env.PLANTLOG_DRILL_MONGO_URI || '').trim();
    if (!uri) {
        process.stdout.write('Paste the MONGO_URI from Render (it is not shown or saved).\n');
        uri = await askHidden('MONGO_URI: ');
    }
    if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
        process.stderr.write('That does not look like a MongoDB connection string.\n');
        process.exit(2);
    }
    const backupDir = path.join(__dirname, '..', 'backups');
    try {
        const { proof, archivePath } = await runDrill({ uri, backupDir,
            log: phase => process.stdout.write('Drill phase: ' + phase + '\n') });
        const counts = Object.entries(proof.collections)
            .map(([name, f]) => name + '=' + f.count).join(', ');
        process.stdout.write('\nBackup and restore drill PASS\n'
            + '  Collections: ' + counts + '\n'
            + '  Backup took ' + proof.backupSeconds + ' s, restore and check '
            + proof.restoreAndVerifySeconds + ' s\n'
            + '  Backup file: ' + archivePath + '\n'
            + '  Keep this file private: it holds user e-mails and password hashes.\n');
    } catch (err) {
        // Raw driver errors can echo the connection string, so print only these.
        process.stderr.write('\nBackup and restore drill FAILED at phase=' + (err.drillPhase || 'unknown')
            + ' type=' + (err?.name || 'Error') + ' code=' + (err?.codeName || err?.code || 'none') + '\n');
        if (err?.drillOwn) process.stderr.write(err.message + '\n');
        process.exitCode = 1;
    }
}

module.exports = { runDrill, indexSpecs, sourceCollections, drillName, assertDrillOwned };

if (require.main === module) main();
