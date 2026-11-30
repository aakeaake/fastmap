// The route: length, GPX export and saved data. Pure (no OpenLayers), so it
// runs in Node tests. A route is { id, name, lines, track, waypoints }: id
// is new for each drawn or imported route and kept through edits; lines is
// a list of lines, a line a list of [x, y] points in EPSG:3067 metres; track
// is true for a recorded GPS track (simplified, never a course); waypoints
// are [{ x, y, name }]. A route is replaced, never changed in place.
import { COURSE_MAX_POINTS } from './course.js';
import { formatNumber } from './format.js';

export const ROUTE_KEY = 'fastmap.route.v1';

export const NO_ROUTE = Object.freeze({ id: '', name: '', lines: [], track: false, waypoints: [] });

// An id for a new route (unique enough within one browser)
export const newRouteId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// The route after a finished drawing (map.js shape tools): `mode` 'draw' is a
// new route named `defaultName` (no id yet), or with `adding` one more line
// on the route there is; 'edit' changes the lines. Both keep the rest,
// the id too.
export function routeAfterDrawing(route, lines, { mode, adding, defaultName }) {
    if (mode === 'edit') return { ...route, lines };
    if (adding && route.lines.length) return { ...route, lines: [...route.lines, ...lines] };
    return { name: defaultName, lines };
}

// Planar length in metres (EPSG:3067 is metric, exact enough for a hike)
export function routeLengthM(lines) {
    let m = 0;
    for (const line of lines) {
        for (let i = 1; i < line.length; i++) {
            m += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
        }
    }
    return m;
}

// A short fingerprint of the route (points rounded to the metre), so a set
// of sheets can tell whether the route changed since they were made
export function routeKey(lines) {
    const text = lines.map(line => line.map(p => `${Math.round(p[0])},${Math.round(p[1])}`).join(';')).join('|');
    let h = 0x811c9dc5;   // FNV-1a, 32 bit
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `${lines.length}-${h.toString(16)}`;
}

// GPS tracks are simplified to within this many metres of the recorded
// line: 0.1 mm on paper at 1:10 000, finer than any printed line. A watch
// logging every second records far more points than a map can show.
export const TRACK_TOLERANCE_M = 1;

// Squared distance from p to the segment a-b
function segDist2(p, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const ex = p[0] - a[0] - t * dx;
    const ey = p[1] - a[1] - t * dy;
    return ex * ex + ey * ey;
}

// Douglas-Peucker: the fewest of the line's points (always both ends) such
// that no dropped point is more than `tolerance` metres from the result.
// A stack, not recursion, so a 100 000-point track cannot overflow it.
export function simplifyLine(line, tolerance) {
    if (line.length <= 2 || !(tolerance > 0)) return line;
    const tol2 = tolerance * tolerance;
    const keep = new Uint8Array(line.length);
    keep[0] = keep[line.length - 1] = 1;
    const stack = [[0, line.length - 1]];
    while (stack.length) {
        const [first, last] = stack.pop();
        let worst = 0;
        let at = -1;
        for (let i = first + 1; i < last; i++) {
            const d = segDist2(line[i], line[first], line[last]);
            if (d > worst) { worst = d; at = i; }
        }
        if (worst > tol2) {
            keep[at] = 1;
            stack.push([first, at], [at, last]);
        }
    }
    return line.filter((_, i) => keep[i]);
}

// The route as kept: a track simplified, any other route as it is (the
// points of a drawn or GPX route are its controls, each one meant)
export function simplifyTrack(route) {
    if (!route.track) return route;
    return { ...route, lines: route.lines.map(line => simplifyLine(line, TRACK_TOLERANCE_M)) };
}

export function formatKm(m, locale) {
    return `${formatNumber(m / 1000, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
}

const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const escapeXml = s => s.replace(/[&<>"']/g, c => XML_ESCAPES[c]);

const lonLat = (toLonLat, p) => {
    const [lon, lat] = toLonLat(p);
    return `lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"`;
};

// Waypoints as <wpt>s, then the lines: one <rte> per line when `asRoute`
// (a course), else one <trk> named `name` with a <trkseg> per line.
// `toLonLat` turns an EPSG:3067 point into [lon, lat].
export function toGpx(name, lines, toLonLat, { asRoute = false, waypoints = [] } = {}) {
    const wpts = waypoints.map(w => (w.name
        ? `  <wpt ${lonLat(toLonLat, [w.x, w.y])}>\n    <name>${escapeXml(w.name)}</name>\n  </wpt>`
        : `  <wpt ${lonLat(toLonLat, [w.x, w.y])}/>`));
    let body;
    if (asRoute) {
        body = lines.map(line => [
            '  <rte>',
            `    <name>${escapeXml(name)}</name>`,
            ...line.map(p => `    <rtept ${lonLat(toLonLat, p)}/>`),
            '  </rte>',
        ].join('\n'));
    } else {
        const segs = lines.map(line => {
            const pts = line.map(p => `      <trkpt ${lonLat(toLonLat, p)}/>`);
            return `    <trkseg>\n${pts.join('\n')}\n    </trkseg>`;
        });
        body = ['  <trk>', `    <name>${escapeXml(name)}</name>`, ...segs, '  </trk>'];
    }
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="FastMap" xmlns="http://www.topografix.com/GPX/1/1">',
        ...wpts,
        ...body,
        '</gpx>',
        '',
    ].join('\n');
}

// showOnPrint is saved for older versions, which read it here
export function serializeRoute({ id, name, lines, track, waypoints }, showOnPrint) {
    return { v: 1, id, name, lines, track, waypoints, showOnPrint };
}
const MAX_WAYPOINTS = 500; // the API's limits, as in schemas/map_request.py
const WAYPOINT_NAME_MAX = 40;

// Waypoints from a GPX file or saved data: each needs finite x, y; at most
// 500, names trimmed to 40 characters
export function sanitizeWaypoints(list) {
    if (!Array.isArray(list)) return [];
    return list
        .filter(w => w && typeof w === 'object' && Number.isFinite(w.x) && Number.isFinite(w.y))
        .slice(0, MAX_WAYPOINTS)
        .map(w => ({ x: w.x, y: w.y, name: typeof w.name === 'string' ? w.name.trim().slice(0, WAYPOINT_NAME_MAX) : '' }));
}

const isPoint = p => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

// Saved data back into { route, showOnPrint }, or null if it is not a usable
// route. A line with a bad point makes the whole route unusable; lines with
// fewer than two points are dropped.
export function sanitizeSavedRoute(data) {
    if (!data || typeof data !== 'object' || data.v !== 1 || !Array.isArray(data.lines)) return null;
    const lines = [];
    for (const line of data.lines) {
        if (!Array.isArray(line) || !line.every(isPoint)) return null;
        if (line.length >= 2) lines.push(line.map(p => [p[0], p[1]]));
    }
    if (!lines.length) return null;
    // Saved with a source ('trk' was a track), or before that: one short
    // line was drawn
    const track = typeof data.track === 'boolean' ? data.track
        : typeof data.source === 'string' ? data.source === 'trk'
            : !(lines.length === 1 && lines[0].length <= COURSE_MAX_POINTS);
    const name = typeof data.name === 'string' ? data.name : '';
    const id = typeof data.id === 'string' ? data.id : '';
    return {
        route: { id, name, lines, track, waypoints: sanitizeWaypoints(data.waypoints) },
        showOnPrint: data.showOnPrint !== false,
    };
}
