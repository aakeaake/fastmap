// The overview page(s) printed first in "Download all": a small-scale map of
// everything the mode's sheets cover, with each sheet's frame and label.
// Pure (no DOM or OpenLayers), so it runs in Node tests. Points are [x, y]
// and extents [minx, miny, maxx, maxy] in EPSG:3067 metres.
import { PAPER_MM } from './constants.js';
import { insideRing, segmentHitsRect } from './atlas.js';
import { fitTitle } from './cover.js';
import { contentMeters } from './geometry.js';
import { buildPayload } from './payload.js';
import { sheetLabel } from './sheet-index.js';

export const OVERVIEW_SCALES = [100000, 150000, 200000, 250000];
export const OVERVIEW_MAX = 5;   // pages; with 25 sheets, the server's batch limit
export const BATCH_LIMIT = 30;   // the server's batch limit (BatchMapRequest): sheets + overview pages
export const PAD_MM = 5;         // kept clear around everything, on the overview paper
export const OVERVIEW_PAPERS = ['same', ...Object.keys(PAPER_MM)];
export const OVERVIEW_DEFAULTS = { on: false, scale: 'auto', paper: 'same', frames: true };

const ORIENTATIONS = ['portrait', 'landscape'];
const EPS = 1e-6;

// Saved settings, each bad field replaced by its default
export function sanitizeOverview(data) {
    const d = OVERVIEW_DEFAULTS;
    if (!data || typeof data !== 'object') return { ...d };
    return {
        on: typeof data.on === 'boolean' ? data.on : d.on,
        scale: data.scale === 'auto' || OVERVIEW_SCALES.includes(data.scale) ? data.scale : d.scale,
        paper: OVERVIEW_PAPERS.includes(data.paper) ? data.paper : d.paper,
        frames: typeof data.frames === 'boolean' ? data.frames : d.frames,
    };
}

// The overview's paper: the setting, or for 'same' the largest of the sheets' papers
export function overviewPaper(setting, sheetPapers) {
    if (setting !== 'same') return setting;
    return sheetPapers.includes('A3') ? 'A3' : 'A4';
}

// The label of a sheet's frame on the overview: the atlas cell, the route
// sheet's number or extra label; else (and in Maps mode) its list position
export function frameLabel(mode, title, index) {
    const l = mode === 'maps' ? null : sheetLabel(title);
    if (l?.n !== undefined) return String(l.n);
    return l?.label ?? String(index + 1);
}

const rectsMeet = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

// [minx, miny, maxx, maxy] of everything (a loop: long tracks are too many
// points to spread into Math.min)
function bounds({ rects, segments }) {
    let [minx, miny, maxx, maxy] = [Infinity, Infinity, -Infinity, -Infinity];
    const add = (x0, y0, x1, y1) => {
        if (x0 < minx) minx = x0;
        if (y0 < miny) miny = y0;
        if (x1 > maxx) maxx = x1;
        if (y1 > maxy) maxy = y1;
    };
    for (const r of rects) add(...r);
    for (const [a, b] of segments) add(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
    return [minx, miny, maxx, maxy];
}

// Pages of `size` = [w, h] in a grid centred on everything (padded by `pad`),
// keeping the cells something touches, in reading order. Each rectangle and
// segment is tested only against the cells its bounding box spans.
function layout(what, size, pad) {
    const [w, h] = size;
    const b = bounds(what);
    const [minx, miny, maxx, maxy] = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
    const cols = Math.max(1, Math.ceil((maxx - minx) / w - EPS));
    const rows = Math.max(1, Math.ceil((maxy - miny) / h - EPS));
    const x0 = (minx + maxx) / 2 - cols * w / 2;
    const ytop = (miny + maxy) / 2 + rows * h / 2;
    const cellOf = (r, c) => [x0 + c * w, ytop - (r + 1) * h, x0 + (c + 1) * w, ytop - r * h];
    const clamp = (v, n) => Math.min(n - 1, Math.max(0, v));
    const hit = new Set();
    // every cell the box [bx0, by0, bx1, by1] reaches that `touches(cell)`
    const mark = (bx0, by0, bx1, by1, touches) => {
        const c0 = clamp(Math.floor((bx0 - x0) / w - EPS), cols);
        const c1 = clamp(Math.floor((bx1 - x0) / w + EPS), cols);
        const r0 = clamp(Math.floor((ytop - by1) / h - EPS), rows);
        const r1 = clamp(Math.floor((ytop - by0) / h + EPS), rows);
        for (let r = r0; r <= r1; r++) {
            for (let c = c0; c <= c1; c++) {
                const k = r * cols + c;
                if (!hit.has(k) && touches(cellOf(r, c))) hit.add(k);
            }
        }
    };
    for (const rect of what.rects) mark(...rect, cell => rectsMeet(rect, cell));
    for (const [a, p] of what.segments) {
        mark(Math.min(a[0], p[0]), Math.min(a[1], p[1]), Math.max(a[0], p[0]), Math.max(a[1], p[1]),
            cell => segmentHitsRect(a, p, cell));
    }
    // a cell wholly inside the area, touching none of its edges
    if (what.ring) {
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const cell = cellOf(r, c);
                if (insideRing(what.ringEdges, [(cell[0] + cell[2]) / 2, (cell[1] + cell[3]) / 2])) hit.add(r * cols + c);
            }
        }
    }
    return [...hit].sort((p, q) => p - q).map(k => cellOf(Math.floor(k / cols), k % cols));
}

// The overview pages for the mode's sheet extents `rects`, the route `lines`
// and the atlas `ring`: { scale, orientation, pages: [{ extent, label }] },
// or null without sheets or when more than `maxPages` (at most OVERVIEW_MAX)
// pages are needed. `scale` 'auto' takes the fewest pages, then the most
// detailed scale (portrait first); a number is that scale, the orientation
// with fewer pages.
export function planOverview({ rects, lines = [], ring = null, paperSize, margin, scale, maxPages = OVERVIEW_MAX }) {
    const max = Math.min(OVERVIEW_MAX, maxPages);
    if (!rects.length || max < 1) return null;
    const ringPts = ring?.length ? ring : null;
    const ringEdges = ringPts ? ringPts.map((p, i) => [p, ringPts[(i + 1) % ringPts.length]]) : [];
    const what = {
        rects,
        // the area's edges are segments like the route's
        segments: [...lines.flatMap(l => l.slice(1).map((p, i) => [l[i], p])), ...ringEdges],
        ring: ringPts,
        ringEdges,
    };
    const candidate = (s, orientation) => ({
        scale: s,
        orientation,
        cells: layout(what, contentMeters({ paperSize, orientation, margin, scale: s }), PAD_MM / 1000 * s),
    });
    let best = null;
    if (scale === 'auto') {
        const all = OVERVIEW_SCALES.flatMap(s => ORIENTATIONS.map(o => candidate(s, o)));
        for (let n = 1; n <= max && !best; n++) best = all.find(c => c.cells.length <= n) ?? null;
    } else {
        const [p, l] = ORIENTATIONS.map(o => candidate(scale, o));
        best = l.cells.length < p.cells.length ? l : p;
        if (best.cells.length > max) best = null;
    }
    if (!best) return null;
    const n = best.cells.length;
    return {
        scale: best.scale,
        orientation: best.orientation,
        pages: best.cells.map((extent, i) => ({ extent, label: n > 1 ? `${i + 1}/${n}` : '' })),
    };
}

// The request bodies of the overview pages, raster topographic map, no grid;
// `frames` [{ bbox, label }] drawn on each page when there are any.
// The map level setting is for the sheets' scales, so it is left out.
export function overviewPayloads(plan, { paperSize, margin, name, frames, shared }) {
    const { zoomLevel, ...rest } = shared;
    return plan.pages.map(page => {
        const entry = {
            scale: plan.scale,
            paperSize,
            orientation: plan.orientation,
            layer: 'maastokartta',
            margin,
            gridMode: 'off',
            gridSpacing: 1000,
            magneticNorth: false,
            title: fitTitle(name, page.label ? ` ${page.label}` : ''),
        };
        const payload = buildPayload(entry, page.extent, rest);
        if (frames.length) payload.sheet_frames = frames;
        return payload;
    });
}


// The too-large message: at 1:250 000 for Auto, else at the scale picked
export function tooLargeText(scale) {
    return scale === 'auto' ? { key: 'overview.tooLarge', params: {} } : { key: 'overview.tooLargeAt', params: { scale } };
}
