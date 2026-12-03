import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JobError } from '../../frontend/js/jobs.js';
import { OPT_OUT_KEY, failureReason, loadUmami, pdfStats, region, toggleOptOut, track } from '../../frontend/js/stats.js';

const payload = (over = {}) => ({
    bbox: { minx: 370000, miny: 6660000, maxx: 390000, maxy: 6680000 },
    scale: 25000,
    paper_size: 'A4',
    orientation: 'portrait',
    layer: 'maastokartta',
    margin_mm: 10,
    grid_mode: 'off',
    grid_spacing_m: 1000,
    magnetic_north: false,
    magnetic_spacing_m: 500,
    ...over,
});

test('region is the bbox centre on a 10 km grid, in km', () => {
    assert.equal(region({ minx: 370000, miny: 6660000, maxx: 390000, maxy: 6680000 }), 'E380 N6670');
    assert.equal(region({ minx: 384999, miny: 6674999, maxx: 384999, maxy: 6674999 }), 'E380 N6670');
    assert.equal(region({ minx: 385000, miny: 6675000, maxx: 385000, maxy: 6675000 }), 'E390 N6680');
});

test('pdfStats for one map', () => {
    assert.deepEqual(pdfStats([payload()], { kind: 'single', mode: 'maps', format: 'pdf', seconds: 7.6 }), {
        kind: 'single',
        mode: 'maps',
        maps: 1,
        format: 'pdf',
        scale: '25000',
        paper: 'A4',
        orientation: 'portrait',
        layer: 'maastokartta',
        grid: 'off',
        magnetic: 'false',
        route: 'false',
        look: 'none',
        waypoints: 'false',
        title: 'false',
        seconds: 8,
        region: 'E380 N6670',
        overview: 0,
        overviewScale: 'none',
    });
});

test('pdfStats counts the overview pages and their scale', () => {
    const s = pdfStats([payload()], { kind: 'all', mode: 'route', format: 'pdf', seconds: 3,
        overview: { pages: 2, scale: 150000 } });
    assert.equal(s.overview, 2);
    assert.equal(s.overviewScale, '150000');
    assert.equal(s.maps, 1);   // the sheets only
});

test('pdfStats summarises a batch: distinct values, sorted, one event', () => {
    const maps = [
        payload({ scale: 50000, paper_size: 'A4' }),
        payload({ scale: 10000, paper_size: 'A3', magnetic_north: true }),
        payload({ scale: 25000 }),
        payload({ scale: 10000, bbox: { minx: 390000, miny: 6680000, maxx: 410000, maxy: 6700000 } }),
    ];
    const s = pdfStats(maps, { kind: 'all', mode: 'route', format: 'zip', seconds: 30 });
    assert.equal(s.kind, 'all');
    assert.equal(s.mode, 'route');
    assert.equal(s.maps, 4);
    assert.equal(s.format, 'zip');
    assert.equal(s.scale, '10000,25000,50000');
    assert.equal(s.paper, 'A3,A4');
    assert.equal(s.magnetic, 'false,true');
    assert.equal(s.region, 'E390 N6680');   // centre of all maps together
});

test('pdfStats sends no titles, waypoint names or coordinates', () => {
    const s = pdfStats([payload({
        title: 'Secret title',
        gpx_routes: [[[123456, 7654321], [123457, 7654322]]],
        gpx_look: 'course',
        gpx_waypoints: [{ x: 123456, y: 7654321, name: 'Hidden spring' }],
    })], { kind: 'single', mode: 'maps', format: 'pdf', seconds: 1 });
    const json = JSON.stringify(s);
    for (const leak of ['Secret', 'Hidden', '123456', '7654321']) assert.ok(!json.includes(leak), leak);
    assert.equal(s.title, 'true');
    assert.equal(s.waypoints, 'true');
    assert.equal(s.route, 'true');
    assert.equal(s.look, 'course');
});

test('failureReason sorts job errors', () => {
    assert.equal(failureReason(new JobError('x', 'job.busy')), 'busy');
    assert.equal(failureReason(new JobError('x', 'job.statusFailed')), 'status');
    assert.equal(failureReason(new JobError('x', 'job.fetchFailed')), 'download');
    assert.equal(failureReason(new JobError('x', 'job.failed')), 'render');
    assert.equal(failureReason(new JobError('server text')), 'render');
    assert.equal(failureReason(new TypeError('Failed to fetch')), 'network');
});

test('track is a no-op without Umami and never throws', () => {
    track('x', {}, {});
    track('x', {}, { umami: {} });
    track('x', {}, { umami: { track: () => { throw new Error('blocked'); } } });
    const calls = [];
    track('pdf-download', { a: 1 }, { umami: { track: (...a) => calls.push(a) } });
    assert.deepEqual(calls, [['pdf-download', { a: 1 }]]);
});

function fakeDoc() {
    const appended = [];
    return {
        appended,
        createElement: tag => ({ tag, dataset: {} }),
        head: { appendChild: n => appended.push(n) },
    };
}

test('loadUmami adds the script with the website id', () => {
    const doc = fakeDoc();
    assert.equal(loadUmami({ website_id: 'abc', script_url: 'https://cloud.umami.is/script.js' }, doc), true);
    assert.equal(doc.appended.length, 1);
    const s = doc.appended[0];
    assert.equal(s.tag, 'script');
    assert.equal(s.defer, true);
    assert.equal(s.src, 'https://cloud.umami.is/script.js');
    assert.equal(s.dataset.websiteId, 'abc');
});

test('loadUmami adds nothing when not configured', () => {
    const doc = fakeDoc();
    assert.equal(loadUmami(null, doc), false);
    assert.equal(loadUmami({ website_id: '', script_url: 'https://x/s.js' }, doc), false);
    assert.equal(doc.appended.length, 0);
});

test('toggleOptOut flips Umami\'s own flag', () => {
    const m = new Map();
    const storage = {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, v),
        removeItem: k => m.delete(k),
    };
    assert.equal(OPT_OUT_KEY, 'umami.disabled');
    assert.equal(toggleOptOut(storage), false);   // not counted any more
    assert.equal(m.get(OPT_OUT_KEY), '1');
    assert.equal(toggleOptOut(storage), true);    // counted again
    assert.equal(m.has(OPT_OUT_KEY), false);
});

test('toggleOptOut returns null when storage is unusable', () => {
    assert.equal(toggleOptOut({ getItem: () => { throw new Error('SecurityError'); } }), null);
    assert.equal(toggleOptOut(undefined), null);
});
