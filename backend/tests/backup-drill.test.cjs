const { test } = require('node:test');
const assert = require('node:assert/strict');
const { indexSpecs, sourceCollections, drillName, assertDrillOwned } =
    require('../scripts/atlas-backup-drill.cjs');

test('drill backs up app collections only, never its own or system ones', () => {
    assert.deepEqual(
        sourceCollections(['users', 'drill_abc_users', 'system.views', 'assets', 'audit_events']),
        ['assets', 'audit_events', 'users']);
});

test('index specs drop the _id index and server noise, keep TTL and collation', () => {
    const specs = indexSpecs([
        { v: 2, key: { _id: 1 }, name: '_id_' },
        { v: 2, key: { occurredAt: 1 }, name: 'ttl', expireAfterSeconds: 2592000, ns: 'x.y' },
        { v: 2, key: { serialNumber: 1 }, name: 'serial', unique: true,
            collation: { locale: 'en', strength: 2 } },
    ]);
    assert.deepEqual(specs, [
        { name: 'serial', collation: { locale: 'en', strength: 2 }, key: { serialNumber: 1 },
            unique: true },
        { name: 'ttl', expireAfterSeconds: 2592000, key: { occurredAt: 1 } },
    ]);
});

test('text index options are kept so the index can be recreated', () => {
    const [spec] = indexSpecs([{ v: 2, key: { _fts: 'text', _ftsx: 1 }, name: 'search',
        weights: { name: 1, location: 1 }, default_language: 'english',
        language_override: 'language', textIndexVersion: 3 }]);
    assert.deepEqual(spec.weights, { name: 1, location: 1 });
    assert.equal(spec.textIndexVersion, 3);
    assert.equal(spec.default_language, 'english');
    assert.equal(spec.v, undefined);
});

test('drill only ever drops collections it created in this run', () => {
    const token = 'a1b2c3d4e5f6';
    assert.doesNotThrow(() => assertDrillOwned(token, drillName(token, 'users')));
    assert.throws(() => assertDrillOwned(token, 'users'), /Refusing to drop/);
    assert.throws(() => assertDrillOwned(token, 'drill_ffffffffffff_users'), /Refusing to drop/);
    assert.throws(() => assertDrillOwned('../evil', 'drill_../evil_users'), /Refusing to drop/);
});
