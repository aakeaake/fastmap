// The print settings every sheet has, in one list: which keys they are and how
// saved or typed values are checked. Pure, so it runs in Node tests.
import {
    GRID_MODES, GRID_SPACINGS, LAYERS, MAGNETIC_SPACINGS, ORIENTATIONS, PAPER_MM, DEFAULTS, SCALES,
} from './constants.js';
import { effectiveLayer } from './layer.js';

export const SHEET_KEYS = [
    'paperSize', 'orientation', 'scale', 'layer', 'gridMode', 'gridSpacing', 'magneticNorth', 'magneticSpacing',
];

// Each sheet setting's form control: its id is the pane's prefix plus this
// ('maps', 'cover' or 'atlas' + 'Paper' and so on)
export const CONTROL_SUFFIX = {
    paperSize: 'Paper', orientation: 'Orientation', scale: 'Scale', layer: 'MapType',
    gridMode: 'Grid', gridSpacing: 'GridSpacing', magneticNorth: 'Magnetic', magneticSpacing: 'MagneticSpacing',
};

// The choices of the selects whose options are built in main.js (keyed by control suffix)
export const OPTION_VALUES = { Scale: SCALES, GridSpacing: GRID_SPACINGS, MagneticSpacing: MAGNETIC_SPACINGS };

// The sheet settings of `src`, nothing else
export function pickSheetSettings(src) {
    const out = {};
    for (const k of SHEET_KEYS) out[k] = src[k];
    return out;
}

// Magnetic north lines: off at 1 km unless saved otherwise (older saves have
// neither field)
export function sanitizeMagnetic(d, defaults = DEFAULTS) {
    return {
        magneticNorth: d?.magneticNorth === true,
        magneticSpacing: MAGNETIC_SPACINGS.includes(d?.magneticSpacing) ? d.magneticSpacing : defaults.magneticSpacing,
    };
}

// Saved or typed sheet settings, each bad or missing field replaced by its
// default. `orientations` are the ones the caller allows.
export function sanitizeSheetSettings(data, defaults, { orientations = ORIENTATIONS } = {}) {
    const d = data && typeof data === 'object' ? data : {};
    const scale = Number.isFinite(d.scale) && d.scale >= 100 && d.scale <= 2000000 ? d.scale : defaults.scale;
    return {
        paperSize: PAPER_MM[d.paperSize] ? d.paperSize : defaults.paperSize,
        orientation: orientations.includes(d.orientation) ? d.orientation : defaults.orientation,
        scale,
        layer: effectiveLayer(LAYERS.includes(d.layer) ? d.layer : defaults.layer, scale),
        gridMode: GRID_MODES.includes(d.gridMode) ? d.gridMode : defaults.gridMode,
        gridSpacing: GRID_SPACINGS.includes(d.gridSpacing) ? d.gridSpacing : defaults.gridSpacing,
        ...sanitizeMagnetic(d, defaults),
    };
}

// What every sheet of a route or atlas set made with `settings` shares: no
// orientation (each sheet has its own), vector only where it exists
export function sheetBase(settings, margin, mode) {
    const base = { ...pickSheetSettings(settings), layer: effectiveLayer(settings.layer, settings.scale), margin, mode };
    delete base.orientation;
    return base;
}
