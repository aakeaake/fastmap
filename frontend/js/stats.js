// Usage statistics with Umami (https://umami.is), loaded only when the server
// is configured for it (/api/config). No cookies. Umami counts page loads by
// itself; we add events for PDF downloads and failures, GPX imports and
// drawn routes.
//
// Sent with a PDF: its print settings (scale, paper, orientation, layer, grid,
// magnetic north lines), whether it has a route / waypoints / title, how long
// it took, and the map centre rounded to a 10 km grid. Never sent: route
// coordinates, map titles, waypoint names, file names.
//
// Tracking is best effort: with Umami blocked or not loaded, nothing happens.
import { JobError } from './jobs.js';

// Umami's own switch: set in a browser, its script sends nothing from there
export const OPT_OUT_KEY = 'umami.disabled';

// The centre of an EPSG:3067 bbox on a 10 km grid, in km: "E380 N6670"
export function region({ minx, miny, maxx, maxy }) {
    const km10 = v => Math.round(v / 10000) * 10;
    return `E${km10((minx + maxx) / 2)} N${km10((miny + maxy) / 2)}`;
}

const byNumber = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const distinct = values => [...new Set(values.map(String))].sort(byNumber).join(',');

// One event's properties for the maps in one download (one map, or all of a
// "Download all" summarised): each setting lists its distinct values.
// `overview` ({ pages, scale }) is the overview printed before the sheets, if any.
export function pdfStats(payloads, { kind, mode, format, seconds, overview }) {
    const of = pick => distinct(payloads.map(pick));
    const union = payloads.map(p => p.bbox).reduce((a, b) => ({
        minx: Math.min(a.minx, b.minx),
        miny: Math.min(a.miny, b.miny),
        maxx: Math.max(a.maxx, b.maxx),
        maxy: Math.max(a.maxy, b.maxy),
    }));
    return {
        kind,
        mode,
        maps: payloads.length,
        format,
        scale: of(p => p.scale),
        paper: of(p => p.paper_size),
        orientation: of(p => p.orientation),
        layer: of(p => p.layer),
        grid: of(p => p.grid_mode),
        magnetic: of(p => p.magnetic_north === true),
        route: of(p => Boolean(p.gpx_routes)),
        look: of(p => p.gpx_look ?? 'none'),
        waypoints: of(p => Boolean(p.gpx_waypoints?.length)),
        title: of(p => Boolean(p.title)),
        seconds: Math.round(seconds),
        region: region(union),
        overview: overview?.pages ?? 0,
        overviewScale: overview ? String(overview.scale) : 'none',
    };
}

const REASONS = { 'job.busy': 'busy', 'job.statusFailed': 'status', 'job.fetchFailed': 'download' };

// Why a download failed, in a word
export function failureReason(err) {
    if (!(err instanceof JobError)) return 'network';
    return REASONS[err.key] ?? 'render';
}

export function track(name, props, w = globalThis) {
    try {
        if (typeof w.umami?.track === 'function') w.umami.track(name, props);
    } catch { /* statistics never get in the way */ }
}

// Add Umami's script; false when there is no configuration
export function loadUmami(config, doc = document) {
    if (!config?.website_id) return false;
    const s = doc.createElement('script');
    s.defer = true;
    s.src = config.script_url;
    s.dataset.websiteId = config.website_id;
    doc.head.appendChild(s);
    return true;
}

// Flip this browser between counted and not counted. Returns true when it is
// counted now, false when not, null when storage cannot be used.
export function toggleOptOut(storage) {
    try {
        if (storage.getItem(OPT_OUT_KEY)) {
            storage.removeItem(OPT_OUT_KEY);
            return true;
        }
        storage.setItem(OPT_OUT_KEY, '1');
        return false;
    } catch {
        return null;
    }
}
