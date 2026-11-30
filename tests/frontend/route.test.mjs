import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    NO_ROUTE, ROUTE_KEY, TRACK_TOLERANCE_M, formatKm, routeAfterDrawing, routeKey, routeLengthM, sanitizeSavedRoute,
    serializeRoute, simplifyLine, simplifyTrack, toGpx,
} from '../../frontend/js/route.js';

test('routeAfterDrawing: a new route, one more line, or edited lines', () => {
    const a = [[0, 0], [1, 1]];
    const b = [[2, 2], [3, 3]];
    const route = { name: 'Halti', lines: [a], track: true, waypoints: [{ x: 1, y: 1, name: 'Kota' }] };
    const opts = (mode, adding) => ({ mode, adding, defaultName: 'Route' });
    assert.deepEqual(routeAfterDrawing(route, [b], opts('draw', true)), { ...route, lines: [a, b] });
    assert.deepEqual(routeAfterDrawing(route, [b], opts('draw', false)), { name: 'Route', lines: [b] });
    assert.deepEqual(routeAfterDrawing(route, [b], opts('edit', true)), { ...route, lines: [b] });
    // adding with no route yet draws a new one
    assert.deepEqual(routeAfterDrawing(NO_ROUTE, [b], opts('draw', true)), { name: 'Route', lines: [b] });
    // an added line or an edit keeps the route's id (its extra sheets stay);
    // a new drawing has none, so setRoute gives it a new one
    const withId = { ...route, id: 'r1' };
    assert.equal(routeAfterDrawing(withId, [b], opts('draw', true)).id, 'r1');
    assert.equal(routeAfterDrawing(withId, [b], opts('edit', false)).id, 'r1');
    assert.equal(routeAfterDrawing(withId, [b], opts('draw', false)).id, undefined);
});

test('the saved route has its own storage key', () => {
    assert.equal(ROUTE_KEY, 'fastmap.route.v1');
});

test('routeLengthM sums every segment of every line', () => {
    assert.equal(routeLengthM([[[0, 0], [3, 4]], [[10, 0], [10, 6], [18, 6]]]), 5 + 6 + 8);
    assert.equal(routeLengthM([]), 0);
});

test('formatKm uses the locale decimal separator', () => {
    assert.equal(formatKm(12400, 'fi-FI'), '12,4 km');
    assert.equal(formatKm(12400, 'en-GB'), '12.4 km');
    assert.equal(formatKm(40, 'en-GB'), '0.0 km');
});

test('toGpx writes one trk with a trkseg per line, 6 decimals', () => {
    const gpx = toGpx('Kierros', [[[1, 2], [3, 4]], [[5, 6], [7, 8]]], ([x, y]) => [x + 0.1234567, y]);
    assert.match(gpx, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
    assert.match(gpx, /<gpx version="1.1" creator="FastMap" xmlns="http:\/\/www.topografix.com\/GPX\/1\/1">/);
    assert.equal((gpx.match(/<trk>/g) || []).length, 1);
    assert.equal((gpx.match(/<trkseg>/g) || []).length, 2);
    assert.equal((gpx.match(/<trkpt /g) || []).length, 4);
    assert.match(gpx, /<trkpt lat="2.000000" lon="1.123457"\/>/);
    assert.match(gpx, /<name>Kierros<\/name>/);
});

test('toGpx escapes XML in the name', () => {
    assert.match(toGpx('A & B <"x">', [[[0, 0], [1, 1]]], p => p), /<name>A &amp; B &lt;&quot;x&quot;&gt;<\/name>/);
});

test('sanitizeSavedRoute round-trips and rejects junk', () => {
    const route = { id: 'r1', name: 'Oma reitti', lines: [[[1, 2], [3, 4]]], track: false, waypoints: [{ x: 5, y: 6, name: 'Kota' }] };
    assert.deepEqual(serializeRoute(route, false), { v: 1, ...route, showOnPrint: false });
    assert.deepEqual(sanitizeSavedRoute(serializeRoute(route, false)), { route, showOnPrint: false });
    for (const bad of [null, 42, 'x', [], {}, { v: 1, name: 'x', lines: 'no' },
                       { v: 1, name: 'x', lines: [[[1, NaN], [2, 3]]] },
                       { v: 1, name: 'x', lines: [[[1, 2], 'p']] },
                       { v: 2, name: 'x', lines: [[[1, 2], [3, 4]]] }]) {
        assert.equal(sanitizeSavedRoute(bad), null);
    }
    // lines shorter than 2 points are dropped; nothing left -> null
    assert.equal(sanitizeSavedRoute({ v: 1, name: 'x', lines: [[[1, 2]]], showOnPrint: true }), null);
    // missing showOnPrint defaults to true, non-string name to ''
    assert.deepEqual(sanitizeSavedRoute({ v: 1, name: 5, lines: [[[1, 2], [3, 4]]] }),
                     { route: { id: '', name: '', lines: [[[1, 2], [3, 4]]], track: false, waypoints: [] }, showOnPrint: true });
    // a route saved before it had an id, or a bad one: no id
    assert.equal(sanitizeSavedRoute({ v: 1, id: 7, lines: [[[1, 2], [3, 4]]] }).route.id, '');
});

test('routeKey: the same route gives the same short key, a changed one another', () => {
    const lines = [[[385000.2, 6672000.4], [386000, 6673000]]];
    const key = routeKey(lines);
    assert.equal(typeof key, 'string');
    assert.ok(key.length <= 16);
    assert.equal(routeKey([[[385000.4, 6672000.1], [386000, 6673000]]]), key);   // under a metre: same
    assert.notEqual(routeKey([[[385000, 6672000], [386050, 6673000]]]), key);    // a point moved
    assert.notEqual(routeKey([[[385000, 6672000], [386000, 6673000], [387000, 6673000]]]), key);
    assert.notEqual(routeKey([[[385000, 6672000]], [[386000, 6673000]]]), key);  // split into two lines
});

test('a route saved by an older version loads: one short line is drawn, else a track', () => {
    const track = data => sanitizeSavedRoute({ v: 1, name: 'x', ...data }).route.track;
    const one = sanitizeSavedRoute({ v: 1, name: 'x', lines: [[[0, 0], [1, 1]]], showOnPrint: true });
    assert.equal(one.route.track, false);
    assert.deepEqual(one.route.waypoints, []);
    assert.equal(track({ lines: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] }), true);
    assert.equal(track({ lines: [Array.from({ length: 101 }, (_, i) => [i, i])] }), true);
    // saved with a source: only a track ('trk') is a track
    assert.equal(track({ lines: [[[0, 0], [1, 1]]], source: 'trk' }), true);
    for (const source of ['drawn', 'rte', 'wpt']) {
        assert.equal(track({ lines: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]], source }), false);
    }
    assert.equal(track({ lines: [[[0, 0], [1, 1]]], source: 'bogus' }), false);
    assert.equal(track({ lines: [[[0, 0], [1, 1]]], source: 'trk', track: false }), false);
});

test('no route is empty and cannot be changed', () => {
    assert.deepEqual(NO_ROUTE, { id: '', name: '', lines: [], track: false, waypoints: [] });
    assert.ok(Object.isFrozen(NO_ROUTE));
});

test('sanitizeSavedRoute keeps good waypoints, drops bad ones, trims names', () => {
    const r = sanitizeSavedRoute({
        v: 1, name: 'x', lines: [[[0, 0], [1, 1]]], source: 'trk',
        waypoints: [{ x: 1, y: 2, name: 'A' }, { x: 'a', y: 2 }, null, { x: 3, y: NaN },
                    { x: 4, y: 5 }, { x: 6, y: 7, name: 'n'.repeat(60) }],
    });
    assert.deepEqual(r.route.waypoints, [{ x: 1, y: 2, name: 'A' }, { x: 4, y: 5, name: '' }, { x: 6, y: 7, name: 'n'.repeat(40) }]);
    const many = Array.from({ length: 600 }, (_, i) => ({ x: i, y: i, name: '' }));
    assert.equal(sanitizeSavedRoute({ v: 1, name: 'x', lines: [[[0, 0], [1, 1]]], waypoints: many }).route.waypoints.length, 500);
});

test('toGpx writes waypoints first and a course as rte', () => {
    const gpx = toGpx('R', [[[1, 2], [3, 4]]], p => p,
        { asRoute: true, waypoints: [{ x: 7, y: 8, name: 'A & <B>' }, { x: 9, y: 9, name: '' }] });
    assert.equal((gpx.match(/<wpt /g) || []).length, 2);
    assert.match(gpx, /<wpt lat="8.000000" lon="7.000000">\s*<name>A &amp; &lt;B&gt;<\/name>\s*<\/wpt>/);
    assert.match(gpx, /<wpt lat="9.000000" lon="9.000000"\/>/);
    assert.equal((gpx.match(/<rtept /g) || []).length, 2);
    assert.match(gpx, /<rte>/);
    assert.doesNotMatch(gpx, /<trk>/);
    assert.ok(gpx.indexOf('<wpt') < gpx.indexOf('<rte>'));
});

// Distance from p to the segment a-b
function segDist(p, a, b) {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

test('tracks are simplified to within 1 m', () => {
    assert.equal(TRACK_TOLERANCE_M, 1);
});

test('simplifyLine drops points on a straight stretch, keeps the ends', () => {
    const line = Array.from({ length: 101 }, (_, i) => [i, 2 * i]);
    assert.deepEqual(simplifyLine(line, 1), [[0, 0], [100, 200]]);
});

test('simplifyLine keeps corners and points further off than the tolerance', () => {
    assert.deepEqual(simplifyLine([[0, 0], [5, 0.5], [10, 0], [10, 10]], 1), [[0, 0], [10, 0], [10, 10]]);
    assert.deepEqual(simplifyLine([[0, 0], [5, 1.5], [10, 0]], 1), [[0, 0], [5, 1.5], [10, 0]]);
});

test('simplifyLine leaves short lines and a zero tolerance alone', () => {
    assert.deepEqual(simplifyLine([[0, 0], [1, 1]], 1), [[0, 0], [1, 1]]);
    const line = [[0, 0], [5, 0.1], [10, 0]];
    assert.deepEqual(simplifyLine(line, 0), line);
});

test('simplifyLine keeps a closed loop open at its start', () => {
    const loop = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
    assert.deepEqual(simplifyLine(loop, 1), loop);
});

test('simplifyLine on a long noisy track: few points, none more than 1 m off', () => {
    // 20 km of 1 s GPS fixes: ~1.2 m steps along gentle curves, with jitter
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
    const line = [];
    for (let i = 0, x = 0, y = 0, a = 0; i < 16000; i++) {
        a += Math.sin(i / 300) * 0.01;
        x += 1.2 * Math.cos(a);
        y += 1.2 * Math.sin(a);
        line.push([x + rand() * 2, y + rand() * 2]);
    }
    const out = simplifyLine(line, 1);
    assert.ok(out.length < line.length / 3, `${out.length} points`);
    assert.deepEqual(out[0], line[0]);
    assert.deepEqual(out.at(-1), line.at(-1));
    let j = 0;   // every dropped point lies within 1 m of the kept segment around it
    for (const p of line) {
        if (p === out[j + 1]) { j++; continue; }
        if (p !== out[j]) assert.ok(segDist(p, out[j], out[j + 1]) <= 1 + 1e-9);
    }
});

test('simplifyTrack simplifies a track, leaves any other route as it is', () => {
    const lines = [Array.from({ length: 50 }, (_, i) => [i, 0])];
    const route = { name: 'x', lines, track: true, waypoints: [] };
    assert.deepEqual(simplifyTrack(route), { ...route, lines: [[[0, 0], [49, 0]]] });
    const drawn = { ...route, track: false };
    assert.equal(simplifyTrack(drawn), drawn);
});
