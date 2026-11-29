import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS } from '../../frontend/js/constants.js';
import { SHEET_KEYS, pickSheetSettings, sanitizeSheetSettings } from '../../frontend/js/print-settings.js';
import { sanitizeSavedMap } from '../../frontend/js/saved.js';

test('pickSheetSettings copies only the sheet keys', () => {
    const picked = pickSheetSettings({ ...DEFAULTS, id: 3, title: 'x', margin: 9, feature: {} });
    assert.deepEqual(picked, pickSheetSettings(DEFAULTS));
    assert.deepEqual(Object.keys(picked), SHEET_KEYS);
});

test('sanitizeSheetSettings fills bad fields from the defaults', () => {
    const out = sanitizeSheetSettings(
        { paperSize: 'A9', gridMode: 'zig', gridSpacing: 7, magneticSpacing: 3 }, DEFAULTS);
    assert.deepEqual(out, pickSheetSettings(DEFAULTS));
});

test('sanitizeSheetSettings drops vector at 1:20 000', () => {
    const v = 'maastokartta_vektori';
    assert.equal(sanitizeSheetSettings({ ...DEFAULTS, layer: v, scale: 20000 }, DEFAULTS).layer, 'maastokartta');
    assert.equal(sanitizeSheetSettings({ ...DEFAULTS, layer: v, scale: 25000 }, DEFAULTS).layer, v);
});

test('orientations are per caller', () => {
    const opts = { orientations: ['auto', 'same'] };
    assert.equal(sanitizeSheetSettings({ orientation: 'same' }, DEFAULTS, opts).orientation, 'same');
    assert.equal(sanitizeSheetSettings({ orientation: 'portrait' }, DEFAULTS, opts).orientation, DEFAULTS.orientation);
});

test('sanitizeSavedMap keeps old saves loading', () => {
    const coords = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    const old = {
        id: 3, title: 'Nuuksio', paperSize: 'A3', orientation: 'landscape', scale: 25000,
        layer: 'maastokartta', margin: 5, gridMode: 'full', gridSpacing: 7, colorIdx: 0, coords,
    };
    const { settings } = sanitizeSavedMap(old);
    assert.equal(settings.magneticNorth, false);
    assert.equal(settings.magneticSpacing, 1000);
    assert.equal(settings.gridMode, 'full');
    assert.equal(settings.gridSpacing, 1000);
    for (const bad of [{ paperSize: 'A5' }, { orientation: 'diagonal' }, { layer: 'satellite' }, { scale: 50 }]) {
        assert.equal(sanitizeSavedMap({ ...old, ...bad }), null, JSON.stringify(bad));
    }
});
