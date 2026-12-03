import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    OVERVIEW_DEFAULTS, OVERVIEW_MAX, frameLabel, overviewPaper, overviewPayloads, planOverview, sanitizeOverview, tooLargeText,
} from '../../frontend/js/overview.js';

const A4 = { paperSize: 'A4', margin: 7 };
const EPS = 1e-6;
const inside = ([minx, miny, maxx, maxy], [x, y]) =>
    x >= minx - EPS && x <= maxx + EPS && y >= miny - EPS && y <= maxy + EPS;
const corners = ([minx, miny, maxx, maxy]) => [[minx, miny], [maxx, miny], [minx, maxy], [maxx, maxy]];
const covered = (plan, rect) => corners(rect).every(p => plan.pages.some(pg => inside(pg.extent, p)));

test('one small sheet fits on one A4 page at 1:100 000', () => {
    const plan = planOverview({ rects: [[380000, 6670000, 385000, 6677000]], ...A4, scale: 'auto' });
    assert.equal(plan.scale, 100000);
    assert.equal(plan.orientation, 'portrait');
    assert.equal(plan.pages.length, 1);
    assert.equal(plan.pages[0].label, '');
    assert.ok(covered(plan, [380000, 6670000, 385000, 6677000]));
});

test('auto prefers 1 page at 1:250 000 over 2 pages at a more detailed scale', () => {
    // 60 x 40 km: only an A4 landscape page at 1:250 000 holds it whole
    const rects = [[300000, 6700000, 305000, 6707000], [355000, 6733000, 360000, 6740000]];
    const plan = planOverview({ rects, ...A4, scale: 'auto' });
    assert.equal(plan.scale, 250000);
    assert.equal(plan.orientation, 'landscape');
    assert.equal(plan.pages.length, 1);
});

test('auto picks landscape when only landscape fits on one page', () => {
    const rects = [[380000, 6670000, 383000, 6674000], [402000, 6670000, 405000, 6674000]];   // 25 x 4 km
    const plan = planOverview({ rects, ...A4, scale: 'auto' });
    assert.equal(plan.scale, 100000);
    assert.equal(plan.orientation, 'landscape');
    assert.equal(plan.pages.length, 1);
});

test('A3 paper fits more on one page', () => {
    const rects = [[300000, 6700000, 305000, 6707000], [325000, 6730000, 330000, 6737000]];   // 30 x 37 km
    assert.equal(planOverview({ rects, ...A4, scale: 'auto' }).scale, 200000);
    assert.equal(planOverview({ rects, paperSize: 'A3', margin: 7, scale: 'auto' }).scale, 150000);
});

test('fixed scale returns as many pages as it needs, west to east', () => {
    const rects = [[380000, 6670000, 383000, 6674000], [412000, 6670000, 415000, 6674000]];   // 35 x 4 km
    const plan = planOverview({ rects, ...A4, scale: 100000 });
    assert.equal(plan.scale, 100000);
    assert.equal(plan.pages.length, 2);
    assert.deepEqual(plan.pages.map(p => p.label), ['1/2', '2/2']);
    assert.ok(plan.pages[0].extent[0] < plan.pages[1].extent[0]);
    assert.ok(rects.every(r => covered(plan, r)));
});

test('pages run in reading order: north row first', () => {
    const rects = [[380000, 6670000, 383000, 6674000], [380000, 6720000, 383000, 6724000]];   // 54 km apart N-S
    const plan = planOverview({ rects, ...A4, scale: 100000 });
    assert.equal(plan.pages.length, 2);
    assert.ok(plan.pages[0].extent[1] > plan.pages[1].extent[1]);
});

test('every sheet rectangle lies inside the union of the pages; empty cells are dropped', () => {
    // An L: three sheets at the corners of a 43 x 53 km box (3 x 2 cells at 1:100 000)
    const rects = [
        [300000, 6700000, 302000, 6702000],
        [340000, 6700000, 342000, 6702000],
        [300000, 6750000, 302000, 6752000],
    ];
    const plan = planOverview({ rects, ...A4, scale: 100000 });
    assert.ok(plan.pages.length < 6, `${plan.pages.length} pages`);
    assert.ok(rects.every(r => covered(plan, r)));
});

test('route lines count as covered', () => {
    const rects = [[380000, 6670000, 383000, 6674000]];
    const lines = [[[381000, 6672000], [420000, 6672000]]];
    const plan = planOverview({ rects, lines, ...A4, scale: 'auto' });
    assert.ok(plan.scale > 100000 || plan.pages.length > 1);
    assert.ok(inside(plan.pages[0].extent, [420000, 6672000]) || plan.pages.some(p => inside(p.extent, [420000, 6672000])));
});

test('the area ring counts as covered', () => {
    const rects = [[380000, 6670000, 383000, 6674000]];
    const ring = [[380000, 6670000], [420000, 6670000], [420000, 6674000], [380000, 6674000]];
    const plan = planOverview({ rects, ring, ...A4, scale: 'auto' });
    assert.ok(plan.pages.some(p => inside(p.extent, [420000, 6672000])));
});

test('planOverview returns null past OVERVIEW_MAX', () => {
    const rects = Array.from({ length: OVERVIEW_MAX + 1 }, (_, i) =>
        [300000 + i * 100000, 6700000, 302000 + i * 100000, 6702000]);
    assert.equal(planOverview({ rects, ...A4, scale: 'auto' }), null);
    assert.equal(planOverview({ rects, ...A4, scale: 100000 }), null);
});

test('sheets far apart get a page each', () => {
    const rects = [[385000, 6670000, 390000, 6677000], [440000, 7370000, 445000, 7377000]];   // Espoo, Rovaniemi
    const plan = planOverview({ rects, ...A4, scale: 'auto' });
    assert.equal(plan.scale, 100000);
    assert.equal(plan.pages.length, 2);
});

test('planOverview returns null without sheets', () => {
    assert.equal(planOverview({ rects: [], ...A4, scale: 'auto' }), null);
});

test('sanitizeOverview', () => {
    assert.deepEqual(sanitizeOverview(null), OVERVIEW_DEFAULTS);
    assert.deepEqual(sanitizeOverview({ scale: 99, paper: 'A5', on: 'yes', frames: 0 }), OVERVIEW_DEFAULTS);
    assert.deepEqual(sanitizeOverview({ scale: 150000, paper: 'A3', on: true, frames: false }),
        { on: true, scale: 150000, paper: 'A3', frames: false });
    assert.deepEqual(OVERVIEW_DEFAULTS, { on: false, scale: 'auto', paper: 'same', frames: true });
});

test('overviewPaper', () => {
    assert.equal(overviewPaper('same', ['A4', 'A3']), 'A3');
    assert.equal(overviewPaper('same', ['A4']), 'A4');
    assert.equal(overviewPaper('A3', ['A4']), 'A3');
    assert.equal(overviewPaper('A4', ['A3']), 'A4');
});

test('frameLabel', () => {
    assert.equal(frameLabel('atlas', 'Atlas B3', 0), 'B3');
    assert.equal(frameLabel('route', 'Trip 3/8', 2), '3');
    assert.equal(frameLabel('route', 'Extra 2', 9), '+2');
    assert.equal(frameLabel('route', 'Trip +4', 9), '+4');
    assert.equal(frameLabel('maps', 'Anything B3', 4), '5');
    assert.equal(frameLabel('atlas', 'renamed', 6), '7');
});

const SHARED = {
    dpi: '', zoomLevel: '12', routes: [[[381000, 6672000], [382000, 6673000]]], showRoute: true,
    gpxColor: '#ff0000', gpxWidthMm: 1, gpxOpacity: 60, look: 'line', waypoints: [],
};

test('overviewPayloads', () => {
    const rects = [[380000, 6670000, 383000, 6674000], [412000, 6670000, 415000, 6674000]];
    const plan = planOverview({ rects, ...A4, scale: 100000 });
    const frames = [{ bbox: { minx: 380000, miny: 6670000, maxx: 383000, maxy: 6674000 }, label: '1' }];
    const ps = overviewPayloads(plan, { paperSize: 'A4', margin: 7, name: 'Trip – overview', frames, shared: SHARED });
    assert.equal(ps.length, 2);
    assert.deepEqual(ps.map(p => p.title), ['Trip – overview 1/2', 'Trip – overview 2/2']);
    for (const p of ps) {
        assert.equal(p.layer, 'maastokartta');
        assert.equal(p.grid_mode, 'off');
        assert.equal(p.magnetic_north, false);
        assert.equal(p.scale, 100000);
        assert.equal(p.paper_size, 'A4');
        assert.equal(p.orientation, plan.orientation);
        assert.equal(p.zoom_level, undefined);
        assert.deepEqual(p.sheet_frames, frames);
        assert.deepEqual(p.gpx_routes, SHARED.routes);
    }
    assert.deepEqual(ps[0].bbox, { minx: plan.pages[0].extent[0], miny: plan.pages[0].extent[1],
        maxx: plan.pages[0].extent[2], maxy: plan.pages[0].extent[3] });
});

test('overviewPayloads: one page has no page label; no frames, no field', () => {
    const plan = planOverview({ rects: [[380000, 6670000, 383000, 6674000]], ...A4, scale: 'auto' });
    const [p] = overviewPayloads(plan, { paperSize: 'A4', margin: 7, name: 'Overview', frames: [], shared: SHARED });
    assert.equal(p.title, 'Overview');
    assert.equal('sheet_frames' in p, false);
});

test('maxPages caps the pages, so sheets + overview fit in one batch', () => {
    const rects = [[380000, 6670000, 383000, 6674000], [412000, 6670000, 415000, 6674000]];   // 2 pages at 1:100 000
    assert.equal(planOverview({ rects, ...A4, scale: 100000, maxPages: 1 }), null);
    assert.equal(planOverview({ rects, ...A4, scale: 'auto', maxPages: 1 }).pages.length, 1);
    assert.equal(planOverview({ rects, ...A4, scale: 'auto', maxPages: 0 }), null);
});

test('tooLargeText names the scale that was tried', () => {
    assert.deepEqual(tooLargeText('auto'), { key: 'overview.tooLarge', params: {} });
    assert.deepEqual(tooLargeText(100000), { key: 'overview.tooLargeAt', params: { scale: 100000 } });
});

test('a very long track plans without stack overflow, in reasonable time', () => {
    const n = 200000;
    const line = Array.from({ length: n }, (_, i) => [380000 + (i % 2000) * 5, 6670000 + Math.floor(i / 2000) * 5]);
    const t0 = Date.now();
    const plan = planOverview({ rects: [[380000, 6670000, 383000, 6674000]], lines: [line], ...A4, scale: 'auto' });
    assert.ok(plan);
    assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
});
