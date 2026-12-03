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
export const OVERVIEW_MAX = 5;   // pages; with 25 sheets, the server's batch limit of 30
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

// Pages of `size` = [w, h] in a grid centred on everything (padded by `pad`),
// keeping the cells something touches, in reading order
function layout({ rects, segments, ring }, size, pad) {
    const [w, h] = size;
    const pts = [...rects.flatMap(r => [[r[0], r[1]], [r[2], r[3]]]), ...segments.flat(), ...(ring ?? [])];
    const xs = pts.map(p => p[0]);
    const ys = pts.map(p => p[1]);
    const [minx, maxx, miny, maxy] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
    const cols = Math.max(1, Math.ceil((maxx - minx) / w - EPS));
    const rows = Math.max(1, Math.ceil((maxy - miny) / h - EPS));
    const x0 = (minx + maxx) / 2 - cols * w / 2;
    const ytop = (miny + maxy) / 2 + rows * h / 2;
    const ringEdges = ring ? ring.map((p, i) => [p, ring[(i + 1) % ring.length]]) : [];
    const pages = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const cell = [x0 + c * w, ytop - (r + 1) * h, x0 + (c + 1) * w, ytop - r * h];
            const hit = rects.some(rect => rectsMeet(rect, cell))
                || segments.some(([a, b]) => segmentHitsRect(a, b, cell))
                || ringEdges.some(([a, b]) => segmentHitsRect(a, b, cell))
                || (ring && insideRing(ringEdges, [(cell[0] + cell[2]) / 2, (cell[1] + cell[3]) / 2]));
            if (hit) pages.push(cell);
        }
    }
    return pages;
}

// The overview pages for the mode's sheet extents `rects`, the route `lines`
// and the atlas `ring`: { scale, orientation, pages: [{ extent, label }] },
// or null without sheets or when more than OVERVIEW_MAX pages are needed.
// `scale` 'auto' takes the fewest pages, then the most detailed scale
// (portrait first); a number is that scale, the orientation with fewer pages.
export function planOverview({ rects, lines = [], ring = null, paperSize, margin, scale }) {
    if (!rects.length) return null;
    const what = {
        rects,
        segments: lines.flatMap(l => l.slice(1).map((p, i) => [l[i], p])),
        ring: ring?.length ? ring : null,
    };
    const candidate = (s, orientation) => ({
        scale: s,
        orientation,
        cells: layout(what, contentMeters({ paperSize, orientation, margin, scale: s }), PAD_MM / 1000 * s),
    });
    let best = null;
    if (scale === 'auto') {
        const all = OVERVIEW_SCALES.flatMap(s => ORIENTATIONS.map(o => candidate(s, o)));
        for (let n = 1; n <= OVERVIEW_MAX && !best; n++) best = all.find(c => c.cells.length <= n) ?? null;
    } else {
        const [p, l] = ORIENTATIONS.map(o => candidate(scale, o));
        best = l.cells.length < p.cells.length ? l : p;
        if (best.cells.length > OVERVIEW_MAX) best = null;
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

