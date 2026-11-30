// The three ways to make sheets (maps by hand, along a route, an atlas of an
// area) and the rules for each set: its print settings, whether they changed
// since its sheets were made, and reading saved layouts. Pure, so it runs in
// Node tests.
import { DEFAULTS, MODES, ORIENTATIONS } from './constants.js';
import { ATLAS_OVERLAP_OPTIONS } from './atlas.js';
import { DEFAULT_OVERLAP, OVERLAP_OPTIONS, extraTitle } from './cover.js';
import { SHEET_KEYS, pickSheetSettings, sanitizeSheetSettings } from './print-settings.js';
import { parseMargin, sanitizeMode, sanitizeSavedMap } from './saved.js';
import { sheetLabel } from './sheet-index.js';

export { MODES, sanitizeMode };

// Route orientation: best per sheet, or the same for every sheet
export const ROUTE_ORIENTATIONS = ['auto', 'same'];

const SET_FIELDS = [...SHEET_KEYS, 'overlapPct'];
const orientationsOf = mode => (mode === 'route' ? ROUTE_ORIENTATIONS : ORIENTATIONS);
const overlapsOf = mode => (mode === 'route' ? OVERLAP_OPTIONS : ATLAS_OVERLAP_OPTIONS);

// The print settings a new route or atlas set starts with
export function defaultSetSettings(mode) {
    return { ...pickSheetSettings(DEFAULTS), orientation: orientationsOf(mode)[0], overlapPct: DEFAULT_OVERLAP };
}

// Saved or typed set settings, each bad field replaced by its default
export function sanitizeSetSettings(mode, data) {
    const d = defaultSetSettings(mode);
    if (!data || typeof data !== 'object') return d;
    return {
        ...sanitizeSheetSettings(data, d, { orientations: orientationsOf(mode) }),
        overlapPct: overlapsOf(mode).includes(data.overlapPct) ? data.overlapPct : d.overlapPct,
        // a set's made-with record also keeps the margin its sheets were sized with
        ...(Number.isFinite(data.margin) ? { margin: parseMargin(data.margin) } : {}),
        // and a route set the route it covered (route.js routeKey)
        ...(typeof data.routeKey === 'string' ? { routeKey: data.routeKey } : {}),
        // and which route that was (route.js id), to drop extras for another
        ...(typeof data.routeId === 'string' ? { routeId: data.routeId } : {}),
    };
}

// Does the block (and the current margin) differ from what the set's sheets
// were made with? (No sheets, nothing made: no change to report.)
export function settingsChanged(block, madeWith, margin) {
    if (!madeWith) return false;
    if (Number.isFinite(madeWith.margin) && margin !== undefined && margin !== madeWith.margin) return true;
    return SET_FIELDS.some(k => block[k] !== madeWith[k]);
}

// Was the route edited since the set's sheets were made? (Sets saved before
// the route was recorded, or no set: no change to report.)
export function routeChanged(madeWith, key) {
    return !!madeWith && typeof madeWith.routeKey === 'string' && madeWith.routeKey !== key;
}

// Were the set's sheets made for this route, perhaps edited since (not one
// drawn or imported after)? Sets made before routes had ids, or no set: yes.
export function sameRoute(madeWith, id) {
    return typeof madeWith?.routeId !== 'string' || madeWith.routeId === id;
}

// The extra sheets (Extra 1, <name> +1, …) a new route set keeps from
// `sheets`, each retitled for the route's name now (`name`, a default one
// among `defaultNames`): all of them for the same route, none for another
// (sameRoute). Returns copies of the kept sheets with the new title.
export function keptExtras(sheets, { madeWith, routeId, name, defaultNames }) {
    if (!sameRoute(madeWith, routeId)) return [];
    return sheets.flatMap(s => {
        const k = sheetLabel(s.title)?.extra;
        return k === undefined ? [] : [{ ...s, title: extraTitle(name, k, defaultNames) }];
    });
}

// Saved maps data -> { maps: [{ settings, coords }], activeIds, margin,
// madeWith, nextId }, or null when it is not a saved layout. Data saved
// before the modes existed loads as hand-placed maps.
export function readSavedLayout(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.maps)) return null;
    const maps = data.maps.map(sanitizeSavedMap).filter(Boolean);
    const ids = data.activeIds && typeof data.activeIds === 'object' ? data.activeIds : { maps: data.activeId };
    const activeIds = {};
    for (const mode of MODES) {
        const id = ids[mode];
        activeIds[mode] = maps.some(m => m.settings.id === id && m.settings.mode === mode) ? id : null;
    }
    const selected = maps.find(m => m.settings.id === activeIds.maps);
    const margin = Number.isFinite(data.margin) ? parseMargin(data.margin)
        : selected ? selected.settings.margin : DEFAULTS.margin;
    const madeWith = {};
    for (const mode of ['route', 'atlas']) {
        madeWith[mode] = maps.some(m => m.settings.mode === mode)
            ? sanitizeSetSettings(mode, data.madeWith?.[mode]) : null;
    }
    return { maps, activeIds, margin, madeWith, nextId: Number.isFinite(data.nextId) ? data.nextId : null };
}
