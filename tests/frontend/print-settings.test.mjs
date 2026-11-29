import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULTS, GRID_SPACINGS, MAGNETIC_SPACINGS, VECTOR_SCALES,
} from '../../frontend/js/constants.js';
import {
    CONTROL_SUFFIX, OPTION_VALUES, SHEET_KEYS, pickSheetSettings, sanitizeSheetSettings, sheetBase,
} from '../../frontend/js/print-settings.js';
import { sanitizeSavedMap } from '../../frontend/js/saved.js';

test('pickSheetSettings copies only the sheet keys', () => {
    const picked = pickSheetSettings({ ...DEFAULTS, id: 3, title: 'x', margin: 9, feature: {} });
    assert.deepEqual(picked, pickSheetSettings(DEFAULTS));
    assert.deepEqual(Object.keys(picked), SHEET_KEYS);
});

test('sanitizeSheetSettings takes the magnetic spacing default from its defaults', () => {
    assert.equal(sanitizeSheetSettings({}, { ...DEFAULTS, magneticSpacing: 2000 }).magneticSpacing, 2000);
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

test('replaceSet base never carries a set orientation', () => {
    assert.equal('orientation' in sheetBase({ ...DEFAULTS, orientation: 'same' }, 7, 'route'), false);
});

test('sheetBase keeps vector only where it exists', () => {
    const base = sheetBase({ ...DEFAULTS, layer: 'maastokartta_vektori', scale: 20000 }, 7, 'atlas');
    assert.equal(base.layer, 'maastokartta');
    assert.equal(base.margin, 7);
    assert.equal(base.mode, 'atlas');
});

test('every sheet key has a control suffix', () => {
    assert.deepEqual(Object.keys(CONTROL_SUFFIX), SHEET_KEYS);
});

test('spacing options come from the constants', () => {
    assert.deepEqual(OPTION_VALUES.MagneticSpacing, MAGNETIC_SPACINGS);
    assert.deepEqual(OPTION_VALUES.GridSpacing, GRID_SPACINGS);
    for (const v of [...VECTOR_SCALES, DEFAULTS.scale]) assert.ok(OPTION_VALUES.Scale.includes(v), v);
});
