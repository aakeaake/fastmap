// FastMap UI: wires the map, the map list, the panes and PDF downloads.
import {
    DEFAULTS, HINT_KEY, OVERVIEW_KEY, STORAGE_KEY, VECTOR_LAYER, VECTOR_SCALES,
} from './constants.js';
import { centerToShow, containsExtent, contentMeters, visibleCenter as visibleCenterOf, visibleExtent } from './geometry.js';
import { applyTranslations, getLang, locale, onLangChange, setLang, t } from './i18n.js';
import { hydrateIcons, icon, setButton } from './icons.js';
import { JobError, runJob } from './jobs.js';
import {
    addTranslate, areaFeature, createMap, createRouteTools, createShapeTools, featureRing, makeBaseSource, pageFeatures,
    readGpx, routeFeature, routeLayerStyle, toWgs84, waypointFeatures, waypointLayerStyle,
} from './map.js';
import { AREA_KEY, formatKm2, ringAreaM2, sanitizeSavedArea, serializeArea } from './area.js';
import { ATLAS_MAX, atlasTitle, planAtlas } from './atlas.js';
import { effectiveLayer } from './layer.js';
import { createInfo } from './info.js';
import { createLangMenu } from './lang-menu.js';
import { createNotices } from './notices.js';
import { createPanes } from './panes.js';
import { CONTROL_SUFFIX, OPTION_VALUES, pickSheetSettings, sanitizeSheetSettings, sheetBase } from './print-settings.js';
import { createRouteCard } from './route-card.js';
import { MAX_BATCH, coverTitle, extraTitle, planCover } from './cover.js';
import { LANGS, translate as translateIn } from './strings.js';
import { keptExtras, routeChanged, sanitizeSetSettings, settingsChanged } from './modes.js';
import { extend } from 'ol/extent.js';
import { bboxOf, buildPayload, readRouteFeatures } from './payload.js';
import {
    BATCH_LIMIT, OVERVIEW_DEFAULTS, OVERVIEW_SCALES, frameLabel, overviewPaper, overviewPayloads, planOverview,
    sanitizeOverview, tooLargeText,
} from './overview.js';
import { COURSE_MAX_POINTS, courseBlock, courseable, effectiveLook } from './course.js';
import {
    NO_ROUTE, ROUTE_KEY, formatKm, newRouteId, routeAfterDrawing, routeKey, routeLengthM, sanitizeSavedRoute,
    serializeRoute, simplifyTrack, toGpx,
} from './route.js';
import {
    DEFAULT_STYLE, ROUTE_STYLE_KEY, lookWidthMm, parseWidthMm, rgba, sanitizeRouteStyle, screenWidthPx,
} from './route-style.js';
import { parseMargin } from './saved.js';
import { formatNumber } from './format.js';
import { createSheet } from './sheet.js';
import { failureReason, loadUmami, pdfStats, toggleOptOut, track } from './stats.js';
import {
    active, createEntry, entryCenter, entryExtent, getEntry, modeMaps, placeEntry, restoreFrom, serialize, setActiveId, state,
    syncLabel,
} from './state.js';
import { fitColumns, indexLayout, moveInIndex, nextExtraNumber, nudgeCenter, sheetLabel } from './sheet-index.js';
import { atlasCountLabel, attributionLabel, createdLabel, deletedLabel, displayName, mapSummary, progressLabel, setSummaryLabel, shortName, splitSetLabel } from './text.js';

const el = id => document.getElementById(id);
hydrateIcons();
applyTranslations();

const { map, view, baseLayer, areaLayer, gpxLayer, waypointLayer, overviewLayer, lockedLayer, activeLayer } =
    createMap('map', { isActive: id => id === active()?.id });

// The overview settings (Download section); planned only once the page is set up
let overview = { ...OVERVIEW_DEFAULTS };
let overviewReady = false;

const generatingIds = new Set();
let downloadAllBusy = false;      // Download all is running
let mapsExpanded = false;         // phones: the long Maps list unfolded
let revealedId = null;            // the Maps row last scrolled into view
const downloadedIds = new Set();   // downloaded and unchanged since

const nameOf = e => displayName(e, modeMaps(e.mode).indexOf(e), getLang());
const summaryOf = e => mapSummary(e, getLang());

// --- Selection and the map layers -------------------------------------------
// The selected map lives on its own layer so only it can be dragged.
function moveFeature(entry, layer) {
    if (!entry) return;
    for (const f of [entry.feature, entry.labelFeature]) {
        if (lockedLayer.getSource().hasFeature(f)) lockedLayer.getSource().removeFeature(f);
        if (activeLayer.getSource().hasFeature(f)) activeLayer.getSource().removeFeature(f);
        if (layer) layer.getSource().addFeature(f);
    }
}

// Only the current mode's maps are on the map
function showMode() {
    for (const e of state.maps) moveFeature(e, null);
    for (const e of modeMaps()) moveFeature(e, e === active() ? activeLayer : lockedLayer);
}

function setActive(id) {
    const cur = active();
    if (cur && cur.id !== id) moveFeature(cur, lockedLayer);
    setActiveId(id);
    moveFeature(active(), activeLayer);
    syncPanel();
    renderList();
    persist();
}

function selectAndReveal(e) {
    setActive(e.id);
    revealEntry(e);
}

// The area of a map changed: its last PDF is stale
function areaChanged(e) {
    downloadedIds.delete(e.id);
    renderList();
    persist();
}

function newMap() {
    if (state.mode !== 'maps') return;   // only Maps mode places sheets by hand
    // inherit the active map's settings so consecutive maps stay consistent
    const cur = active();
    const settings = cur ? pickSheetSettings(cur) : {};
    const full = { ...DEFAULTS, ...settings, margin: state.margin, mode: 'maps' };
    // not exactly on top of another map (it would hide under it)
    const center = nudgeCenter(visibleCenter(), modeMaps('maps').map(entryCenter), contentMeters(full));
    setActive(createEntry(center, full).id);
}

// An extra sheet of the route set (Extra 1, <name> +1, …): placed by hand,
// kept when the set is made again
const isExtra = e => sheetLabel(e.title)?.extra !== undefined;
const DEFAULT_ROUTE_NAMES = LANGS.map(l => translateIn(l, 'gpx.myRoute'));
// The extras a new route set keeps, named after the route now (modes.js)
const extrasToKeep = () => keptExtras(modeMaps('route'), {
    madeWith: state.madeWith.route, routeId: route.id, name: routeLabel(), defaultNames: DEFAULT_ROUTE_NAMES,
});

// A new extra sheet like the selected route sheet, in the middle of the view
function addExtraSheet() {
    const sheets = modeMaps('route');
    if (!sheets.length || sheets.length >= MAX_BATCH) return;
    const like = active() ?? sheets[0];
    const k = nextExtraNumber(sheets.map(e => e.title));
    const title = extraTitle(routeLabel(), k, DEFAULT_ROUTE_NAMES);
    const full = { ...DEFAULTS, ...pickSheetSettings(like), margin: state.margin, mode: 'route', title };
    const center = nudgeCenter(visibleCenter(), sheets.map(entryCenter), contentMeters(full));
    setActive(createEntry(center, full).id);
    renderCover();   // the batch limit counts extras
}

// An undo snapshot of one mode's maps
const snapshotOf = (mode = state.mode) => ({ mode, data: serialize({ mode }) });

function deleteEntry(id) {
    const list = modeMaps();
    const i = list.findIndex(m => m.id === id);
    if (i === -1) return;
    const snapshot = snapshotOf();
    const gone = list[i];
    moveFeature(gone, null);
    state.maps.splice(state.maps.indexOf(gone), 1);
    const rest = modeMaps();
    if (!active()) {   // the selected map went
        if (rest.length) setActive(rest[Math.max(0, i - 1)].id);
        else if (state.mode === 'maps') newMap();
        else { setActiveId(null); renderList(); persist(); }
    } else {
        renderList();
        persist();
    }
    if (gone.mode === 'route' && isExtra(gone)) renderCover();   // the batch limit counts extras
    // Name it in whatever language is showing when the message is drawn
    offerUndo(() => t('map.deleted', { name: displayName(gone, i, getLang()) }), snapshot);
}

// Remove every map of one mode (the others stay)
function removeMode(mode) {
    for (const e of modeMaps(mode)) moveFeature(e, null);
    state.maps = state.maps.filter(e => e.mode !== mode);
    state.activeIds[mode] = null;
}

// Clear the current mode's maps (Maps mode starts again with one new map).
// Route and Atlas keep their route / area and settings; focus moves on from
// the index, which is gone, to Create (or the way to a route / area).
function clearAll() {
    const snapshot = snapshotOf();
    const count = modeMaps().length;
    removeMode(state.mode);
    if (state.mode === 'maps') newMap();
    else {
        renderList();
        persist();
        if (state.mode === 'route') renderCover();   // its extras went too
        focusSetStart();
    }
    offerUndo(() => deletedLabel(count, getLang()), snapshot);
}

// On screen and usable: laid out, not visibility-hidden (the phone sheet's
// lowest height hides its body that way), not disabled
const shown = b => !!b && b.offsetParent !== null && !b.disabled
    && (b.checkVisibility?.({ visibilityProperty: true }) ?? true);

// Focus the first of `els` that can take it; false if none did
function focusFirst(...els) {
    for (const b of els) {
        if (!shown(b)) continue;
        b.focus();
        if (document.activeElement === b) return true;
    }
    return false;
}

// Route / Atlas with no sheet to focus: Create, else the way to a route / area
function focusSetStart() {
    const isRoute = state.mode === 'route';
    focusFirst(el(isRoute ? 'coverBtn' : 'atlasBtn'), el(isRoute ? 'openRouteToolBtn' : 'areaDrawBtn'),
        el('modeTabs').querySelector(`[data-mode="${state.mode}"]`));
}

// Select the mode's saved selection, else its last map
function selectInMode() {
    const list = modeMaps();
    const id = active()?.id ?? list[list.length - 1]?.id ?? null;
    if (id === null) { setActiveId(null); renderList(); persist(); return; }
    setActive(id);
}

// Load the saved layout at start; false if nothing in it was valid
function loadSnapshot(data) {
    const created = restoreFrom(data);
    showMode();
    if (!created.length) return false;
    selectInMode();
    return modeMaps().length > 0 || state.mode !== 'maps';
}

// --- Undo -------------------------------------------------------------------
let undoSnapshot = null;
let toastTimer = null;
let toastText = () => '';   // re-run on a language change

function offerUndo(text, snapshot) {
    undoSnapshot = snapshot;
    toastText = text;
    el('toastMsg').textContent = text();
    el('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 8000);
}

function hideToast() {
    el('toast').hidden = true;
    undoSnapshot = null;
}

// Put back the snapshot's mode only; other modes keep any later changes.
// A removed route comes back on its own: no sheets change.
function undo() {
    if (!undoSnapshot) return;
    if (undoSnapshot.route) {
        const { route: removed } = undoSnapshot;
        hideToast();
        setRoute(removed);
        focusFirst(el(routeCard.isOpen() ? 'editRouteBtn' : 'routeToolBtn'), el('grabber'));
        return;
    }
    const { mode, data } = undoSnapshot;
    hideToast();
    revealedId = null;
    removeMode(mode);
    // The sheets come back at today's margin (one margin for all maps); a
    // route or atlas then says its settings changed if the margin did
    for (const e of restoreFrom(data, { mode })) {
        if (e.margin !== state.margin) { e.margin = state.margin; placeEntry(e); }
    }
    if (mode !== state.mode) {
        setMode(mode);   // show the set that came back
    } else {
        showMode();
        if (!modeMaps().length && mode === 'maps') newMap();
        else selectInMode();
    }
    renderCover();
    renderAtlas();
    persist();
    if (state.mode === 'maps') el('mapList').querySelector(`[data-key="select-${active()?.id}"]`)?.focus();
    else {
        // The sheets that came back, else Create, else the way to a route / area
        if (!focusFirst(el(`${state.mode}Index`).querySelector('[tabindex="0"]'))) focusSetStart();
    }
}

// --- Settings form <-> selected map -------------------------------------------
function syncPanel() {
    if (state.mode !== 'maps') {     // route and atlas sheets have no form of their own
        const { layer, scale } = readBlock(state.mode);
        baseLayer.setSource(makeBaseSource(effectiveLayer(layer, scale)));
        return;
    }
    const e = active();
    if (!e) return;
    baseLayer.setSource(makeBaseSource(e.layer));
    writeControls('maps', e);
    el('title').value = e.title;
}

function panelChanged() {
    const e = active();
    if (!e) return;
    downloadedIds.delete(e.id);
    const prevLayer = e.layer;
    Object.assign(e, sanitizeSheetSettings(readControls('maps'), DEFAULTS));
    updateControls('maps');
    if (e.layer !== prevLayer) baseLayer.setSource(makeBaseSource(e.layer));
    e.title = el('title').value.trim();
    placeEntry(e);
    renderList();
    persist();
}

// --- Map list, rail and labels ------------------------------------------------
function refreshLabels() {
    for (const e of state.maps) {
        e.labelFeature.set('labelText', shortName(nameOf(e)));
        syncLabel(e);
    }
    lockedLayer.changed();
    activeLayer.changed();
}

// Collapsed rail: one numbered tile per map, same order as the list
function renderRail(focusKey) {
    const ul = el('railMaps');
    ul.innerHTML = '';
    modeMaps().forEach((e, i) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'rail-map';
        b.dataset.key = `rail-${e.id}`;
        b.textContent = tileLabel(e, i);
        if (generatingIds.has(e.id)) b.classList.add('generating');
        else if (downloadedIds.has(e.id)) b.classList.add('done');
        const label = `${nameOf(e)} · ${summaryOf(e)}`;
        b.setAttribute('aria-label', label);
        b.title = label;
        b.setAttribute('aria-pressed', String(e.id === active()?.id));
        b.addEventListener('click', () => selectAndReveal(e));
        li.append(b);
        ul.append(li);
    });
    if (focusKey) ul.querySelector(`[data-key="${focusKey}"]`)?.focus();
}

// Route and atlas sheets show their printed label ("3", "B3"); maps 1…N
function tileLabel(e, i) {
    const l = e.mode === 'maps' ? null : sheetLabel(e.title);
    return l ? ('n' in l ? String(l.n) : l.label) : String(i + 1);
}

// A download button for one sheet, with its generating / done state
function setDownloadButton(btn, e) {
    const name = nameOf(e);
    btn.classList.remove('generating', 'done');
    btn.removeAttribute('aria-disabled');
    if (generatingIds.has(e.id)) {
        btn.classList.add('generating');
        btn.innerHTML = icon('loader');
        btn.setAttribute('aria-label', t('map.generating', { name }));
        btn.setAttribute('aria-disabled', 'true');
    } else if (downloadedIds.has(e.id)) {
        btn.classList.add('done');
        btn.innerHTML = icon('check');
        btn.setAttribute('aria-label', t('map.downloadAgain', { name }));
    } else {
        btn.innerHTML = icon('download');
        btn.setAttribute('aria-label', t('map.download', { name }));
    }
    btn.title = btn.getAttribute('aria-label');
}

function listRow(e) {
    const isActive = e.id === active()?.id;
    const name = nameOf(e);
    const li = document.createElement('li');
    li.dataset.id = e.id;
    if (isActive) li.classList.add('active');

    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'm-select';
    select.dataset.key = `select-${e.id}`;
    select.setAttribute('aria-pressed', String(isActive));
    select.addEventListener('click', () => selectAndReveal(e));

    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.classList.toggle('chip-active', isActive);

    const nameEl = document.createElement('span');
    nameEl.className = 'm-name';
    nameEl.textContent = name;

    const sum = document.createElement('span');
    sum.className = 'm-sum';
    sum.textContent = summaryOf(e);

    select.append(chip, nameEl, sum);

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'icon-btn dl-btn';
    dlBtn.dataset.key = `dl-${e.id}`;
    setDownloadButton(dlBtn, e);
    dlBtn.addEventListener('click', () => downloadSingle(e));

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn del';
    del.dataset.key = `del-${e.id}`;
    del.innerHTML = icon('x');
    del.setAttribute('aria-label', t('map.delete', { name }));
    del.title = t('map.deleteShort');
    del.addEventListener('click', () => deleteEntry(e.id));

    li.append(select, dlBtn, del);
    return li;
}

// Rebuilt on every change; keyboard focus is carried over by data-key
function renderList() {
    const focused = document.activeElement;
    const railFocus = el('railMaps').contains(focused) ? focused.dataset.key : null;
    if (state.mode === 'maps') {
        const ul = el('mapList');
        const listFocus = ul.contains(focused) ? focused.dataset.key : null;
        // Phones: a long list folds to the selected map, so its settings
        // stay close; "Show all" unfolds it
        const maps = modeMaps();
        const fold = sheet.phone.matches && maps.length > MAPS_FOLD;
        const shown = fold && !mapsExpanded ? maps.filter(e => e === active()) : maps;
        ul.replaceChildren(...shown.map(listRow));
        const more = el('mapsShowAll');
        more.hidden = !fold;
        more.textContent = mapsExpanded ? t('maps.showLess') : t('maps.showAll', { count: maps.length });
        more.setAttribute('aria-expanded', String(fold && mapsExpanded));
        if (listFocus) {
            (ul.querySelector(`[data-key="${listFocus}"]`)
                ?? ul.querySelector(`[data-key="select-${active()?.id}"]`))?.focus();
        }
        // Scroll to the selected row only when the selection changed, not on
        // every edit (that would carry the field being typed in out of view)
        if (active() && active().id !== revealedId) {
            ul.querySelector('li.active')?.scrollIntoView({ block: 'nearest' });
            revealedId = active().id;
        }
    } else {
        renderIndex(state.mode);
    }
    renderRail(railFocus);

    const cur = active();
    el('activeName').textContent = cur ? nameOf(cur) : '';
    const summary = el('sheetSummary');
    summary.textContent = '';
    if (cur) {
        const [base, label] = splitSetLabel(nameOf(cur));
        const b = document.createElement('b');
        const baseEl = document.createElement('span');
        baseEl.className = 'sum-base';
        baseEl.textContent = base;
        b.append(baseEl, label);
        const rest = document.createElement('span');
        rest.className = 'sum-rest';
        rest.textContent = ` · ${summaryOf(cur)}`;
        summary.append(b, rest);
    }
    renderOverview();
    refreshLabels();
}

const MAPS_FOLD = 5;   // phones fold the Maps list above this many maps
el('mapsShowAll').addEventListener('click', () => { mapsExpanded = !mapsExpanded; renderList(); });

// --- Route and Atlas: the sheet index ------------------------------------------
// The set as its shape (atlas grid, route strip) with one summary line and
// one line for the selected sheet. Cells show the printed labels.
const indexLayouts = { route: null, atlas: null };

// The Route index's last cell: adds an extra sheet (not one of the radios,
// so the arrows skip it and Tab reaches it)
const addSheetBtn = document.createElement('button');
addSheetBtn.type = 'button';
addSheetBtn.className = 'index-add';
addSheetBtn.innerHTML = icon('plus');
addSheetBtn.addEventListener('click', addExtraSheet);

function renderIndex(mode) {
    const sheets = modeMaps(mode);
    el(`${mode}Set`).hidden = !sheets.length;
    if (!sheets.length) {
        indexLayouts[mode] = null;
        el(`${mode}Index`).replaceChildren();   // no stale cells to focus
        return;
    }
    const idx = el(`${mode}Index`);
    const focusIn = idx.contains(document.activeElement) && document.activeElement !== addSheetBtn;
    const maxCols = indexColumns(idx);
    const layout = indexLayout(mode, sheets, { maxCols });
    indexLayouts[mode] = { ...layout, maxCols };
    el(`${mode}Summary`).textContent = setSummaryLabel(sheets.length, sheets[0], getLang());

    const cur = state.mode === mode ? active() : null;
    const focusId = cur?.id ?? layout.cells[0].id;
    // Route: [+] in the slot after the last sheet (a new row when it is full)
    const last = layout.cells[layout.cells.length - 1];
    const addAt = mode !== 'route' ? null
        : last.col + 1 < maxCols ? [last.row, last.col + 1] : [last.row + 1, 0];
    const cols = addAt ? Math.max(layout.cols, addAt[1] + 1) : layout.cols;
    idx.style.gridTemplateColumns = `repeat(${cols}, var(--cell))`;
    // The same cells as before: update them in place, so a screen reader
    // doesn't announce the focused cell again on every download tick
    const old = [...idx.querySelectorAll('.index-cell')];
    const same = old.length === layout.cells.length && layout.cells.every((c, i) =>
        old[i].dataset.id === String(c.id) && old[i].textContent === c.label
        && old[i].style.gridRow === String(c.row + 1) && old[i].style.gridColumn === String(c.col + 1));
    const cells = layout.cells.map((c, i) => {
        const b = same ? old[i] : document.createElement('button');
        if (!same) {
            b.type = 'button';
            b.className = 'index-cell';
            b.setAttribute('role', 'radio');
            b.textContent = c.label;
            b.style.gridRow = String(c.row + 1);
            b.style.gridColumn = String(c.col + 1);
            b.dataset.id = c.id;
        }
        const e = getEntry(c.id);
        b.tabIndex = c.id === focusId ? 0 : -1;
        b.setAttribute('aria-checked', String(c.id === cur?.id));
        b.setAttribute('aria-label', `${nameOf(e)} · ${summaryOf(e)}`);
        b.classList.toggle('generating', generatingIds.has(c.id));
        b.classList.toggle('done', !generatingIds.has(c.id) && downloadedIds.has(c.id));
        return b;
    });
    const addFocused = document.activeElement === addSheetBtn;   // moving it drops focus
    if (!same) idx.replaceChildren(...cells, ...(addAt ? [addSheetBtn] : []));
    if (addFocused && addAt) addSheetBtn.focus();
    if (addAt) {
        addSheetBtn.style.gridRow = String(addAt[0] + 1);
        addSheetBtn.style.gridColumn = String(addAt[1] + 1);
        addSheetBtn.disabled = sheets.length >= MAX_BATCH;
        addSheetBtn.setAttribute('aria-label', t('cover.addSheet'));
        addSheetBtn.title = t('cover.addSheet');
    }
    if (focusIn) idx.querySelector('[tabindex="0"]')?.focus();

    el(`${mode}Selected`).hidden = !cur;
    if (!cur) return;
    const name = el(`${mode}SelName`);
    name.replaceChildren();
    const b = document.createElement('b');
    b.textContent = nameOf(cur);
    const small = document.createElement('small');
    small.textContent = summaryOf(cur);
    name.append(b, ' ', small);
    setDownloadButton(el(`${mode}SelDl`), cur);
    el(`${mode}SelDel`).setAttribute('aria-label', t('map.delete', { name: nameOf(cur) }));
    el(`${mode}SelDel`).title = t('map.deleteShort');
}

// As many columns as fit the panel (cells are 30 px, 44 px on touch)
function indexColumns(idx) {
    const cell = parseFloat(getComputedStyle(idx).getPropertyValue('--cell')) || 30;
    return fitColumns(idx.clientWidth, cell, INDEX_GAP);
}
const INDEX_GAP = 4;

// Re-lay the index when its width changes (scrollbar, rotation, resize), and
// the Maps fold when the layout switches between phone and desktop
function refitIndex() {
    const mode = state.mode;
    if (mode === 'maps' || !indexLayouts[mode]) return;
    if (indexColumns(el(`${mode}Index`)) !== indexLayouts[mode].maxCols) renderList();
}
const indexWidth = new ResizeObserver(refitIndex);
window.addEventListener('resize', refitIndex);   // also where observers are throttled

for (const mode of ['route', 'atlas']) {
    const idx = el(`${mode}Index`);
    indexWidth.observe(idx);
    idx.addEventListener('click', ev => {
        const b = ev.target.closest('.index-cell');
        const e = b && getEntry(Number(b.dataset.id));
        if (e) selectAndReveal(e);
    });
    // One tab stop; arrows move the selection (over gaps), Home / End
    idx.addEventListener('keydown', ev => {
        const layout = indexLayouts[mode];
        if (!layout || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(ev.key)) return;
        ev.preventDefault();
        const from = Number(ev.target.closest('.index-cell')?.dataset.id ?? active()?.id);
        const e = getEntry(moveInIndex(layout, from, ev.key));
        if (e) selectAndReveal(e);
    });
    el(`${mode}SelDl`).addEventListener('click', () => { const e = active(); if (e) downloadSingle(e); });
    el(`${mode}SelDel`).addEventListener('click', () => { const e = active(); if (e) deleteEntry(e.id); });
}

// The id prefix of each pane's print settings (the Route and Atlas blocks are
// saved under SETS_KEY)
const PANE_PREFIX = { maps: 'maps', route: 'cover', atlas: 'atlas' };
const control = (pane, key) => el(`${PANE_PREFIX[pane]}${CONTROL_SUFFIX[key]}`);
const SETS_KEY = 'fastmap.sets.v1';

// --- Persistence ----------------------------------------------------------------
function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(serialize())); }
    catch { /* storage may be unavailable - ignore */ }
}

function savedSnapshot() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { return null; }
}

// --- Layout: sheet, panes, visible area -------------------------------------
const sheet = createSheet({
    panel: el('panel'),
    head: el('sheetHead'),
    footer: el('panel').querySelector('.download'),
    grabber: el('grabber'),
    stack: document.querySelector('.stack'),
});
const panes = createPanes({
    phone: sheet.phone,
    onNewMap: newMap,
    onDownloadAll: () => el('downloadAllBtn').click(),
    onLayout: setCoveredLeft,   // runs once before `panes` is assigned
});
const covered = () => ({ left: panes.coveredLeft(), bottom: sheet.coveredBottom() });
// Phone <-> desktop: the Maps fold and the index columns follow
sheet.phone.addEventListener('change', () => renderList());

// Centre of the part of the map the user can actually see
// (from the view, so it works before the first frame has rendered)
function visibleCenter() {
    return visibleCenterOf(view.getCenter(), view.getResolution(), covered());
}

// Pixel width of map hidden behind the right-hand controls (zoom, centre)
function coveredRight() {
    const tool = el('centerBtn');
    if (tool.offsetParent === null) return 0;   // hidden (phone sheet fully open)
    return Math.max(0, window.innerWidth - tool.getBoundingClientRect().left);
}

// Zoom to `entries`, clear of the panel, the sheet and the map controls
function fitTo(entries, duration = 300) {
    const ext = entries.map(entryExtent).reduce((a, b) => [
        Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3]),
    ]);
    const c = covered();
    view.fit(ext, { padding: [40, 40 + coveredRight(), 40 + c.bottom, 40 + c.left], duration });
}

// When none of the mode's maps is in view, zoom to them (after a mode
// switch or a reload); otherwise leave the view alone
function fitModeIfHidden(duration = 300) {
    const maps = modeMaps();
    const size = map.getSize();
    if (!maps.length || !size) return;
    const [x0, y0, x1, y1] = visibleExtent(view.getCenter(), view.getResolution(), size, covered());
    const seen = maps.some(e => {
        const [a0, b0, a1, b1] = entryExtent(e);
        return a0 < x1 && a1 > x0 && b0 < y1 && b1 > y0;
    });
    if (!seen) fitTo(maps, duration);
}

// Where the left column ends: the bottom-right stack keeps clear of it
function setCoveredLeft(px) {
    document.documentElement.style.setProperty('--covered-left', `${Math.round(px)}px`);
}
const updateCoveredLeft = () => setCoveredLeft(panes.coveredLeft());
window.addEventListener('resize', updateCoveredLeft);

// Pan so the entry sits in the visible area, if it is not there already
function revealEntry(e) {
    const size = map.getSize() ?? [0, 0];
    const c = covered();
    if (size[1] - c.bottom < 120 || size[0] - c.left < 120) return;
    const res = view.getResolution();
    if (containsExtent(visibleExtent(view.getCenter(), res, size, c), entryExtent(e))) return;
    view.animate({ center: centerToShow(entryCenter(e), res, c), duration: 300 });
}

// --- Map interactions ------------------------------------------------------------
const translate = addTranslate(map, activeLayer, {
    onMove: ids => ids.forEach(id => { const e = getEntry(id); if (e) syncLabel(e); }),
    onEnd: ids => {
        ids.forEach(id => downloadedIds.delete(id));
        persist();
        renderList();
    },
});

// Double-click centres the selected rectangle there (no zoom)
map.on('dblclick', ev => {
    if (routeTools.paused() || areaTools.paused()) return;
    const cur = active();
    if (!cur) return;
    placeEntry(cur, ev.coordinate);
    areaChanged(cur);
});

// A click on a sheet of the current mode selects it (the topmost one); it
// does not move the view. Drawing tools keep their clicks.
const sheetLayers = l => l === activeLayer || l === lockedLayer;
map.on('singleclick', ev => {
    if (routeTools.paused() || areaTools.paused()) return;
    let id = null;
    map.forEachFeatureAtPixel(ev.pixel, f => {
        if (f.get('label') || f.get('mapId') == null) return false;
        id = f.get('mapId');
        return true;
    }, { layerFilter: sheetLayers, hitTolerance: 2 });
    const e = id === null ? null : getEntry(id);
    if (e && e.mode === state.mode && e.id !== active()?.id) setActive(e.id);
});
// A hand over sheets that a click would select
map.on('pointermove', ev => {
    if (ev.dragging || sheet.phone.matches) return;
    if (routeTools.paused() || areaTools.paused()) {   // a click adds a point
        map.getTargetElement().style.cursor = '';
        return;
    }
    const over = map.hasFeatureAtPixel(ev.pixel, { layerFilter: l => l === lockedLayer, hitTolerance: 2 });
    map.getTargetElement().style.cursor = over ? 'pointer' : '';
});

// Move-here button: put the selected map in the centre of the visible map
el('centerBtn').addEventListener('click', () => {
    const cur = active();
    if (!cur) return;
    placeEntry(cur, visibleCenter());
    areaChanged(cur);
});

// --- Start -------------------------------------------------------------------------
// Size the sheet first: newMap() places the first map in the visible area
sheet.setSheet(sheet.state);
state.mode = panes.getMode();
formatOptions();
loadBlocks();
if (!loadSnapshot(savedSnapshot()) && state.mode === 'maps') newMap();
el('margin').value = state.margin;

for (const pane of Object.keys(PANE_PREFIX)) {
    const changed = pane === 'maps' ? panelChanged : () => blockChanged(pane);
    for (const suffix of [...Object.values(CONTROL_SUFFIX), 'Overlap']) {
        const c = el(`${PANE_PREFIX[pane]}${suffix}`);
        if (!c && pane === 'maps' && suffix === 'Overlap') continue;
        c.addEventListener('change', changed);
        if (pane === 'maps') c.addEventListener('input', changed);
    }
}
el('title').addEventListener('input', () => {
    const e = active();
    if (!e) return;
    e.title = el('title').value.trim();
    renderList();
    persist();
});
el('newBtn').addEventListener('click', newMap);

// One margin for every map (Advanced): re-size every sheet in every mode
function marginChanged() {
    state.margin = parseMargin(el('margin').value);
    for (const e of state.maps) {
        if (e.margin === state.margin) continue;
        e.margin = state.margin;
        placeEntry(e);
        downloadedIds.delete(e.id);
    }
    renderList();
    renderCover();
    renderAtlas();
    persist();
}
el('margin').addEventListener('input', marginChanged);
el('margin').addEventListener('change', () => {
    marginChanged();
    el('margin').value = state.margin;   // show the value in use (clamped to 0–30)
});

// --- Modes: Maps, Route, Atlas ----------------------------------------------------
// Each mode keeps its own maps; only the current mode's are on the map, in
// its list and in Download all.
function renderModeUi() {
    const mode = state.mode;
    for (const m of ['maps', 'route', 'atlas']) {
        el(`mode${m[0].toUpperCase()}${m.slice(1)}`).hidden = m !== mode;
    }
    for (const b of el('modeTabs').querySelectorAll('[data-mode]')) {
        const on = b.dataset.mode === mode;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
    }
    for (const b of el('railModes').querySelectorAll('[data-mode]')) {
        b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    }
    el('railNew').hidden = mode !== 'maps';
    areaLayer.setVisible(mode === 'atlas');
}

function setMode(mode) {
    if (mode === state.mode) return;
    routeTools.cancel();
    areaTools.cancel();
    state.mode = mode;
    revealedId = null;
    panes.setModePref(mode);
    renderModeUi();
    showMode();
    if (!modeMaps().length && mode === 'maps') newMap();
    else selectInMode();
    syncPanel();
    renderRoute();
    renderArea();
    renderRouteBar();
    fitModeIfHidden();
}

// Radio group: click, or arrow keys / Home / End move and select
el('modeTabs').addEventListener('click', ev => {
    const b = ev.target.closest('[data-mode]');
    if (b) setMode(b.dataset.mode);
});
el('modeTabs').addEventListener('keydown', ev => {
    const order = ['maps', 'route', 'atlas'];
    const i = order.indexOf(state.mode);
    const next = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: 2 }[ev.key];
    if (next === undefined) return;
    ev.preventDefault();
    setMode(order[(next + 3) % 3]);
    el('modeTabs').querySelector(`[data-mode="${state.mode}"]`).focus();
});
el('railModes').addEventListener('click', ev => {
    const b = ev.target.closest('[data-mode]');
    if (b) setMode(b.dataset.mode);
});
for (const id of ['clearAllBtn', 'routeClearAll', 'atlasClearAll']) el(id).addEventListener('click', clearAll);
el('undoBtn').addEventListener('click', undo);

// Usage hint: dismissible, remembered per browser
try { if (localStorage.getItem(HINT_KEY)) el('hint').hidden = true; } catch { /* ignore */ }
el('hintClose').addEventListener('click', () => {
    el('hint').hidden = true;
    try { localStorage.setItem(HINT_KEY, '1'); } catch { /* ignore */ }
});

// On-screen credit; the PDFs print the full licence line
fetch('/api/attribution')
    .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
    .then(d => {
        el('attribution').textContent = attributionLabel(d.text);
        el('attribution').title = d.text;
    })
    .catch(() => {});

// Usage statistics, only when the server is set up for them (stats.js)
fetch('/api/config')
    .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
    .then(d => { if (loadUmami(d.umami)) el('infoStats').hidden = false; })
    .catch(() => {});

// --- Route -----------------------------------------------------------------------
// One route at a time, uploaded or drawn (route.js: { name, lines, track,
// waypoints }), shown as one feature on gpxLayer and saved in the browser
// with the show-on-printouts choice. setRoute() replaces it whole.
const gpxInput = el('gpxInput');
let route = NO_ROUTE;
// How the route prints and shows on the map; kept when the route goes
let routeStyle = { ...DEFAULT_STYLE };

// The look the route is drawn with: line when it cannot be a course
const routeLook = () => effectiveLook(routeStyle.look, route);
const routeLabel = () => route.name.trim() || t('gpx.myRoute');
const routeInfo = lines => `${routeLabel()} · ${formatKm(routeLengthM(lines), locale())}`;

// The route card opens from the route button, and from Route mode
const routeCard = createRouteCard({
    button: el('routeToolBtn'), card: el('routeCard'), closeBtn: el('routeCardClose'), panel: el('panel'), sheet,
});
el('routeToolBtn').addEventListener('click', () => routeCard.toggle());
el('openRouteToolBtn').addEventListener('click', () => routeCard.open());
el('routeToolLink').addEventListener('click', () => routeCard.open());

function saveRoute() {
    try {
        if (!route.lines.length) localStorage.removeItem(ROUTE_KEY);
        else localStorage.setItem(ROUTE_KEY, JSON.stringify(serializeRoute(route, routeStyle.show)));
    } catch {
        // Storage blocked or full: the route still works until reload, but
        // an older saved route must not come back in its place
        try { localStorage.removeItem(ROUTE_KEY); } catch { /* ignore */ }
    }
}

function renderRoute() {
    const { lines, waypoints } = route;
    const has = lines.length > 0;
    el('routeEmpty').hidden = has;
    el('routeLoaded').hidden = !has;
    el('routeNone').hidden = has;
    el('routeLine').hidden = !has;
    el('routeName').placeholder = t('gpx.myRoute');
    setButton(el('gpxBtn'), 'upload', t('gpx.load'));
    setButton(el('drawBtn'), 'route', t('gpx.draw'));
    setButton(el('editRouteBtn'), 'pen', t('gpx.edit'));
    setButton(el('addLineBtn'), 'plus', t('gpx.addLine'));
    setButton(el('gpxDownloadBtn'), 'download', t('gpx.download'));
    el('gpxInfo').textContent = has ? formatKm(routeLengthM(lines), locale()) : '';   // the name is in the field above
    el('routeLineText').textContent = has ? routeInfo(lines) : '';
    el('gpxWaypoints').textContent = waypoints.length ? t('gpx.waypoints', { n: waypoints.length }) : '';
    el('gpxWaypoints').hidden = !waypoints.length;
    renderLook();
    renderRouteColor();
    renderCover();
}

// The route button's stripe and Route mode's swatch show the route's
// colour; the icon stays dark, so a light colour cannot hide the button
function renderRouteColor() {
    const color = route.lines.length ? routeStyle.color : '';
    el('routeToolBtn').style.setProperty('--route-color', color);
    el('routeToolBtn').toggleAttribute('data-route', !!color);
    el('routeSwatch').style.background = color;
}

// Replace the route; fields left out take NO_ROUTE's, and lines of under two
// points are dropped (no lines = no route). A new route ends the offer to
// undo a Remove: that Undo would throw the new route away.
function setRoute(next) {
    if (undoSnapshot?.route) hideToast();
    const lines = (next.lines ?? []).filter(line => line.length >= 2);
    route = lines.length ? { ...NO_ROUTE, ...next, lines, id: next.id || newRouteId() } : NO_ROUTE;
    const layerSource = gpxLayer.getSource();
    layerSource.clear();
    if (route.lines.length) layerSource.addFeature(routeFeature(route.lines));
    waypointLayer.getSource().clear();
    waypointLayer.getSource().addFeatures(waypointFeatures(route.waypoints));
    el('routeName').value = route.name;
    saveRoute();
    renderRoute();
    renderOverview();
}

const clearRoute = () => setRoute(NO_ROUTE);

// Drawing a route or an area: toolbar at the top right of the map. Sheet
// dragging and double-click-to-centre pause while it is open. One tool is
// open at a time.
let toolShape = [];   // route: lines; area: one ring
let addingLine = false;   // the route drawing is one more line (Add line)
const anyTool = () => routeTools.active() || areaTools.active();
const openTool = () => (areaTools.active() ? areaTools : routeTools);

function renderRouteBar() {
    const mode = anyTool();
    renderCover();
    renderAtlas();
    el('routeBar').hidden = !mode;
    document.body.toggleAttribute('data-route-mode', !!mode);
    // The route card waits until the drawing is finished or cancelled
    for (const id of ['routeToolBtn', 'openRouteToolBtn', 'routeToolLink']) el(id).disabled = !!mode;
    if (!mode) return;
    if (areaTools.active()) {
        const area = formatKm2(ringAreaM2(toolShape), locale());
        el('routeStatus').textContent = t(mode === 'draw' ? 'atlas.drawing' : 'atlas.editing', { area });
        el('routeFinish').disabled = mode === 'draw' && toolShape.length < 3;
    } else {
        const km = formatKm(routeLengthM(toolShape), locale());
        const status = mode !== 'draw' ? 'gpx.editing' : addingLine ? 'gpx.addingLine' : 'gpx.drawing';
        el('routeStatus').textContent = t(status, { km });
        el('routeFinish').disabled = mode === 'draw' && !(toolShape[0]?.length >= 2);
    }
    el('routeUndo').hidden = mode !== 'draw';
}

let lastTool = 'route';   // the tool that was open last: where focus goes after

function toolModeChanged() {
    const on = !!anyTool();
    if (on) lastTool = areaTools.active() ? 'area' : 'route';
    translate.setActive(!on);
    panes.foldWhileDrawing(on);
    toolShape = [];
    renderRouteBar();
    // The button that started it (in the card or the folded panel) is gone:
    // keep keyboard focus on something visible
    if (document.activeElement !== document.body && shown(document.activeElement)) return;
    if (on) el('routeStatus').focus();
    else if (lastTool === 'route') focusFirst(el('routeToolBtn'));
    else focusFirst(el('areaEditBtn'), el('areaDrawBtn'), el('grabber'));
}

const routeTools = createRouteTools(map, gpxLayer, {
    onChange: lines => { toolShape = lines; renderRouteBar(); },
    // A drawn route has no waypoints; an edited one, or one with a line
    // added, keeps its name, waypoints and whether it is a track
    onDone: (mode, lines) => {
        const adding = addingLine && route.lines.length > 0;
        setRoute(routeAfterDrawing(route, lines, { mode, adding, defaultName: t('gpx.myRoute') }));
        if (mode === 'draw' && !adding) track('route-drawn');
    },
    onModeChange: toolModeChanged,
    sketchColor: () => routeStyle.color,
});

const areaTools = createShapeTools(map, areaLayer, {
    type: 'Polygon',
    onChange: ring => { toolShape = ring; renderRouteBar(); },
    onDone: (mode, ring) => setArea(mode === 'draw' ? t('atlas.defaultName') : areaName, ring),
    onModeChange: toolModeChanged,
});

// Phones: get the sheets out of the way of the map
function showMapForRoute() {
    if (!sheet.phone.matches) return;
    sheet.setSheet('peek');
}
// The card makes way for the map while drawing or editing
el('drawBtn').addEventListener('click', () => {
    addingLine = false;
    areaTools.cancel(); routeCard.close({ focus: false }); showMapForRoute(); routeTools.startDraw();
});
el('addLineBtn').addEventListener('click', () => {
    addingLine = true;
    areaTools.cancel(); routeCard.close({ focus: false }); showMapForRoute(); routeTools.startDraw();
});
el('editRouteBtn').addEventListener('click', () => {
    addingLine = false;
    areaTools.cancel(); routeCard.close({ focus: false }); showMapForRoute(); routeTools.startEdit();
});
el('routeUndo').addEventListener('click', () => openTool().removeLast());
el('routeFinish').addEventListener('click', () => openTool().finish());
el('routeCancel').addEventListener('click', () => openTool().cancel());

el('gpxBtn').addEventListener('click', () => gpxInput.click());
// Remove is the way to a new route, so it can be undone; the sheets stay
function removeRoute() {
    routeTools.cancel();
    const snapshot = { route };
    clearRoute();
    offerUndo(() => t('route.removed'), snapshot);
    if (routeCard.isOpen()) el('drawBtn').focus();   // the Remove button is gone
}
el('gpxRemoveBtn').addEventListener('click', removeRoute);

// --- Route style ----------------------------------------------------------------
// The card's "On printouts" fields. A change applies at once to the map, the
// preview strip, the route button, the saved style and the next PDF.
// `save: false` only redraws, for each step of a colour or opacity drag; the
// drag's end (its change event) saves
function setRouteStyle(patch, { save = true } = {}) {
    routeStyle = sanitizeRouteStyle({ ...routeStyle, ...patch });
    renderLook();
    renderRouteColor();
    if (!save) return;
    try { localStorage.setItem(ROUTE_STYLE_KEY, JSON.stringify(routeStyle)); } catch { /* ignore */ }
    saveRoute();   // the route also keeps its show choice (older versions read it)
    renderCover();
    renderOverview();
}

// The look the card shows and the map draws: the route's look (line when it
// cannot be a course), or the chosen one when there is no route yet
const shownLook = () => (route.lines.length ? routeLook() : routeStyle.look);

// The map layers and the card's preview draw the look in effect, each look
// with its own width
function applyRouteLook(look) {
    const { color, opacity } = routeStyle;
    const px = screenWidthPx(lookWidthMm(routeStyle, look));
    gpxLayer.setStyle(routeLayerStyle(rgba(color, opacity), px, look));
    waypointLayer.setStyle(waypointLayerStyle(rgba(color, opacity), px));
    const preview = el('routePreview');
    preview.toggleAttribute('data-course', look === 'course');
    const strip = preview.firstElementChild;
    strip.style.background = color;
    strip.style.opacity = String(opacity / 100);
    strip.style.height = `${px}px`;
    const course = el('routePreviewCourse');
    course.style.color = color;
    course.style.opacity = String(opacity / 100);
    course.setAttribute('stroke-width', String(Math.min(3, Math.max(1, px / 2))));
}

// The Width field shows the width of the look in use
function writeWidthField(look = shownLook()) {
    // In the language's decimal mark ("1,1" in Finnish); either mark is read
    el('gpxWidth').value = formatNumber(lookWidthMm(routeStyle, look), locale(), { maximumFractionDigits: 1 });
}

// The Line / Course choice: Course is offered when the route can be one;
// otherwise a note says why, and the chosen look waits for a route that can
function renderLook() {
    const ok = !route.lines.length || courseable(route);
    el('gpxLookCourse').disabled = !ok;
    el(ok && routeStyle.look === 'course' ? 'gpxLookCourse' : 'gpxLookLine').checked = true;
    const note = el('gpxLookNote');
    note.hidden = ok;
    const why = route.lines.length ? courseBlock(route) : null;
    note.textContent = why === 'track' ? t('gpx.courseTrack') : why === 'lines' ? t('gpx.courseLines')
        : why === 'points' ? t('gpx.courseTooMany', { max: COURSE_MAX_POINTS }) : '';
    const look = shownLook();
    applyRouteLook(look);
    if (document.activeElement !== el('gpxWidth')) writeWidthField(look);
}

// The fields show the style in use (at start, and a width made valid)
function writeStyleForm() {
    renderLook();
    el('gpxShow').checked = routeStyle.show;
    el('gpxColor').value = routeStyle.color;
    writeWidthField();
    el('gpxOpacity').value = String(routeStyle.opacity);
    el('gpxOpacityVal').textContent = `${routeStyle.opacity} %`;
}

el('gpxShow').addEventListener('change', () => setRouteStyle({ show: el('gpxShow').checked }));
for (const id of ['gpxLookLine', 'gpxLookCourse']) {
    el(id).addEventListener('change', () => setRouteStyle({ look: el(id).value }));
}
for (const type of ['input', 'change']) {
    const save = type === 'change';
    el('gpxColor').addEventListener(type, () => setRouteStyle({ color: el('gpxColor').value }, { save }));
    el('gpxOpacity').addEventListener(type, () => {
        setRouteStyle({ opacity: Number(el('gpxOpacity').value) }, { save });
        el('gpxOpacityVal').textContent = `${routeStyle.opacity} %`;
    });
}
// The Width field sets the width of the look in use: each look keeps its own
const widthPatch = mm => (shownLook() === 'course' ? { courseWidthMm: mm } : { widthMm: mm });
// While typing, only a readable number applies; leaving the field settles it
el('gpxWidth').addEventListener('input', () => {
    const v = el('gpxWidth').value.trim();
    if (v !== '' && Number.isFinite(Number(v.replace(',', '.')))) setRouteStyle(widthPatch(parseWidthMm(v)));
});
el('gpxWidth').addEventListener('change', () => {
    setRouteStyle(widthPatch(parseWidthMm(el('gpxWidth').value)));
    writeStyleForm();
});

// --- Atlas area ------------------------------------------------------------------
// One area at a time, drawn: one Polygon feature on areaLayer, saved in the
// browser with its name. The atlas (below) covers it with a grid of sheets.
let areaName = '';   // as typed; areaLabel() fills in the default

function areaRing() {
    const feature = areaLayer.getSource().getFeatures()[0];
    return feature ? featureRing(feature) : null;
}
const areaLabel = () => areaName.trim() || t('atlas.defaultName');

function saveArea() {
    const ring = areaRing();
    try {
        if (!ring) localStorage.removeItem(AREA_KEY);
        else localStorage.setItem(AREA_KEY, JSON.stringify(serializeArea({ name: areaName, ring })));
    } catch {
        // Storage blocked or full: an older saved area must not come back
        try { localStorage.removeItem(AREA_KEY); } catch { /* ignore */ }
    }
}

function renderArea() {
    const ring = areaRing();
    el('areaStart').hidden = !!ring;
    el('areaLoaded').hidden = !ring;
    setButton(el('areaDrawBtn'), 'area', t('atlas.draw'));
    setButton(el('areaEditBtn'), 'pen', t('atlas.edit'));
    setButton(el('areaRemoveBtn'), 'x', t('atlas.remove'));
    el('areaInfo').textContent = ring ? `${areaLabel()} · ${formatKm2(ringAreaM2(ring), locale())}` : '';
    renderAtlas();
    renderOverview();
}

// Replace the area (null = no area)
function setArea(name, ring) {
    const source = areaLayer.getSource();
    source.clear();
    if (ring) source.addFeature(areaFeature(ring));
    areaName = ring ? name : '';
    saveArea();
    renderArea();
}

el('areaDrawBtn').addEventListener('click', () => { routeTools.cancel(); showMapForRoute(); areaTools.startDraw(); });
el('areaEditBtn').addEventListener('click', () => { routeTools.cancel(); showMapForRoute(); areaTools.startEdit(); });
el('areaRemoveBtn').addEventListener('click', () => { areaTools.cancel(); setArea('', null); });

// Saved area from an earlier visit; junk is ignored
(() => {
    let saved = null;
    try { saved = sanitizeSavedArea(JSON.parse(localStorage.getItem(AREA_KEY))); } catch { /* ignore */ }
    if (saved) setArea(saved.name, saved.ring);
    else renderArea();
})();

// --- Route and Atlas print blocks -----------------------------------------------
// Each set has its own print settings, saved under SETS_KEY. They set up the
// next Create; the sheets keep the settings they were made with
// (state.madeWith), and the block says so when the two differ.
// A pane's print settings as its controls hold them, unchecked (Route and
// Atlas also their overlap). The Map select holds 'raster' or 'vector'.
function readControls(pane) {
    const c = key => control(pane, key);
    const out = {
        paperSize: c('paperSize').value,
        orientation: c('orientation').value,
        scale: parseInt(c('scale').value, 10),
        layer: c('layer').value === 'vector' ? VECTOR_LAYER : 'maastokartta',
        gridMode: c('gridMode').value,
        gridSpacing: parseInt(c('gridSpacing').value, 10),
        magneticNorth: c('magneticNorth').checked,
        magneticSpacing: Number(c('magneticSpacing').value),
    };
    const overlap = el(`${PANE_PREFIX[pane]}Overlap`);
    if (overlap) out.overlapPct = Number(overlap.value);
    return out;
}

function writeControls(pane, settings) {
    const c = key => control(pane, key);
    c('paperSize').value = settings.paperSize;
    c('orientation').value = settings.orientation;
    c('scale').value = settings.scale;
    c('layer').value = settings.layer === VECTOR_LAYER ? 'vector' : 'raster';
    c('gridMode').value = settings.gridMode;
    c('gridSpacing').value = settings.gridSpacing;
    c('magneticNorth').checked = settings.magneticNorth;
    c('magneticSpacing').value = settings.magneticSpacing;
    const overlap = el(`${PANE_PREFIX[pane]}Overlap`);
    if (overlap) overlap.value = settings.overlapPct;
    updateControls(pane);
}

// The vector option exists only at the scales the vector map supports; a
// spacing only matters while its lines are on
function updateControls(pane) {
    const c = key => control(pane, key);
    const p = PANE_PREFIX[pane];
    const ok = VECTOR_SCALES.includes(parseInt(c('scale').value, 10));
    el(`${p}MapTypeVector`).disabled = !ok;
    el(`${p}MapTypeHint`).hidden = ok;
    if (!ok) c('layer').value = 'raster';
    c('gridSpacing').disabled = c('gridMode').value === 'off';
    c('magneticSpacing').disabled = !c('magneticNorth').checked;
}

function readBlock(mode) {
    return sanitizeSetSettings(mode, readControls(mode));
}

function loadBlocks() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(SETS_KEY)); } catch { /* ignore */ }
    for (const mode of ['route', 'atlas']) writeControls(mode, sanitizeSetSettings(mode, saved?.[mode]));
}

function saveBlocks() {
    try {
        localStorage.setItem(SETS_KEY, JSON.stringify({ route: readBlock('route'), atlas: readBlock('atlas') }));
    } catch { /* ignore */ }
}

function blockChanged(mode) {
    updateControls(mode);
    saveBlocks();
    if (mode === 'route') renderCover(); else renderAtlas();
    if (state.mode === mode) syncPanel();
}

// "Create" or, when the block or the route no longer matches the sheets,
// "Update" (with a note saying which)
function renderSetButton(mode, disabled) {
    const p = PANE_PREFIX[mode];
    const made = state.madeWith[mode];
    const hasSheets = modeMaps(mode).length > 0;
    const routeMoved = hasSheets && mode === 'route' && routeChanged(made, routeKey(route.lines));
    const changed = routeMoved || (hasSheets && settingsChanged(readBlock(mode), made, state.margin));
    el(`${p}Changed`).hidden = !changed;
    el(`${p}Changed`).textContent = t(routeMoved ? 'cover.routeChanged' : 'set.changed');
    el(`${p}Btn`).textContent = t(`${p}.${changed ? 'update' : 'create'}`);
    el(`${p}Btn`).disabled = disabled;
    const todo = changed || !modeMaps(mode).length;
    el(`${p}Btn`).classList.toggle('btn-primary', todo);
    el(`${p}Btn`).classList.toggle('btn-secondary', !todo);
}

// Replace one mode's maps with `items` ([{ center, orientation, title }])
// made with `settings` (the block); the other modes keep theirs. Undo brings
// the old set back.
function replaceSet(mode, items, settings, undoLabel) {
    const snapshot = snapshotOf(mode);
    const base = sheetBase(settings, state.margin, mode);
    // Extra route sheets stay where they are, made with the new settings
    // and named after the route now
    const extras = mode !== 'route' ? [] : extrasToKeep()
        .map(e => ({ center: entryCenter(e), orientation: e.orientation, title: e.title }));
    removeMode(mode);
    const created = [...items, ...extras].map(({ center, orientation, title }) => createEntry(center, { ...base, orientation, title }));
    state.madeWith[mode] = { ...settings, margin: state.margin };
    setActiveId(created[0].id);
    showMode();
    setActive(created[0].id);
    renderCover();
    renderAtlas();

    showMapForRoute();
    fitTo(created);
    offerUndo(undoLabel, snapshot);
}

// --- Route sheets ---------------------------------------------------------------
// Sheets along the route in walking order (cover.js). Shown while a route
// exists and is not being drawn or edited.
const coverSheets = () => planCover(route.lines, { ...readBlock('route'), margin: state.margin });

function renderCover() {
    const section = el('coverSection');
    const show = route.lines.length > 0 && !anyTool();
    section.hidden = !show;
    if (!show) return;
    const n = coverSheets().length;
    const total = n + extrasToKeep().length;
    const over = total > MAX_BATCH;
    el('coverCount').textContent = over ? t('cover.tooMany', { count: formatNumber(total, locale()) })
        : n === 1 ? t('cover.countOne') : t('cover.count', { count: formatNumber(n, locale()) });
    el('coverCount').classList.toggle('warn', over);
    el('coverRouteHidden').hidden = routeStyle.show;
    renderSetButton('route', !n || over);
}

function createCover() {
    const sheets = coverSheets();
    const n = sheets.length;
    if (!n || n + extrasToKeep().length > MAX_BATCH) return;
    const name = routeLabel();
    const items = sheets.map((sheet, i) => ({
        center: sheet.center, orientation: sheet.orientation, title: coverTitle(name, i + 1, n),
    }));
    // The sheets remember the route they cover, to notice a later edit
    const made = { ...readBlock('route'), routeKey: routeKey(route.lines), routeId: route.id };
    replaceSet('route', items, made, () => createdLabel(n, name, getLang()));
}
el('coverBtn').addEventListener('click', createCover);

// The name is used in titles, the info line and the GPX file name; it does
// not change the sheets, so only the info line is redrawn
el('routeName').addEventListener('input', () => {
    if (!route.lines.length) return;
    route = { ...route, name: el('routeName').value };
    saveRoute();
    el('routeLineText').textContent = routeInfo(route.lines);
});

// --- Atlas of the area -------------------------------------------------------------
// A grid of sheets over the drawn area (atlas.js), labelled A1, A2, … Shown
// while an area exists and no drawing tool is open.

// A function declaration: the saved area is restored (and rendered) above
function atlasPlan() {
    return planAtlas(areaRing(), { ...readBlock('atlas'), margin: state.margin });
}

function renderAtlas() {
    const section = el('atlasSection');
    const show = !!areaRing() && !anyTool();
    if (show && section.hidden) el('atlasName').value = areaName;
    section.hidden = !show;
    if (!show) return;
    el('atlasName').placeholder = t('atlas.defaultName');
    const { rows, cols, sheets, atLeast } = atlasPlan();
    const n = sheets ? sheets.length : atLeast;
    el('atlasCount').textContent = atlasCountLabel(n, rows, cols, getLang(), !sheets);
    el('atlasCount').classList.toggle('warn', n > ATLAS_MAX);
    renderSetButton('atlas', !n || n > ATLAS_MAX);
}

// Replace the atlas sheets, in reading order
function createAtlas() {
    const { sheets } = atlasPlan();
    const n = sheets?.length ?? 0;
    if (!n || n > ATLAS_MAX) return;
    const block = readBlock('atlas');
    const items = sheets.map(s => ({
        center: s.center, orientation: block.orientation,
        title: atlasTitle(areaName, s.label, t('atlas.defaultName')),
    }));
    const name = areaLabel();
    replaceSet('atlas', items, block, () => createdLabel(n, name, getLang(), 'atlas'));
}
el('atlasBtn').addEventListener('click', createAtlas);

// The name does not change the layout: update the info line only
el('atlasName').addEventListener('input', () => {
    areaName = el('atlasName').value;
    saveArea();
    const ring = areaRing();
    if (ring) el('areaInfo').textContent = `${areaLabel()} · ${formatKm2(ringAreaM2(ring), locale())}`;
});

el('gpxDownloadBtn').addEventListener('click', () => {
    const text = toGpx(routeLabel(), route.lines, toWgs84,
        { asRoute: routeLook() === 'course', waypoints: route.waypoints });
    saveBlob(new Blob([text], { type: 'application/gpx+xml' }), `${routeLabel()}.gpx`);
});

gpxInput.addEventListener('change', () => {
    const file = gpxInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
        let features;
        try { features = readGpx(reader.result); } catch { features = []; }
        const read = readRouteFeatures(features);
        if (!read) {
            notices.show('gpx', 'error', () => t('gpx.noRoute', { file: file.name }));
            return;
        }
        notices.close('gpx');
        track('gpx-import', { kind: read.track ? 'track' : 'route', waypoints: String(read.waypoints.length > 0) });
        routeTools.cancel();
        // Prefer the track/route name; waypoints (Points) also carry names
        const line = features.find(f => f.getGeometry()?.getType() !== 'Point' && f.get('name'));
        setRoute({ ...read, name: line?.get('name') || file.name.replace(/\.gpx$/i, '') });
        const extent = gpxLayer.getSource().getExtent();
        if (route.waypoints.length) extend(extent, waypointLayer.getSource().getExtent());
        view.fit(extent, { padding: [50, 50, 50, 50] });
    };
    reader.readAsText(file);
    gpxInput.value = '';
});

// Saved route and style from an earlier visit; junk is ignored. A route
// saved before the style had its own key brings its show choice along.
(() => {
    let saved = null;
    let style = null;
    try { saved = sanitizeSavedRoute(JSON.parse(localStorage.getItem(ROUTE_KEY))); } catch { /* ignore */ }
    try { style = JSON.parse(localStorage.getItem(ROUTE_STYLE_KEY)); } catch { /* ignore */ }
    routeStyle = sanitizeRouteStyle(style, saved?.showOnPrint ?? true);
    writeStyleForm();
    if (saved) {
        // Tracks saved before they were simplified on import are simplified
        // now; sheets made along the full track still follow this one
        setRoute(simplifyTrack(saved.route));
        const made = state.madeWith.route;
        const key = routeKey(route.lines);
        if (made?.routeKey === routeKey(saved.route.lines) && made.routeKey !== key) {
            state.madeWith.route = { ...made, routeKey: key };
            persist();
        }
        // A route saved before routes had ids just got one; its set takes
        // it too, so its extras go once another route is drawn or imported
        const now = state.madeWith.route;
        if (!saved.route.id && now && typeof now.routeId !== 'string') {
            state.madeWith.route = { ...now, routeId: route.id };
            persist();
        }
    }
    setRouteStyle({});
})();

// --- PDF downloads -------------------------------------------------------------------
const notices = createNotices(el('notices'), {
    closeLabel: () => t('close'),
    politeRegion: el('livePolite'),
    alertRegion: el('liveAlert'),
});

// Opening /#toggle-stats switches usage statistics off (or back on) for this
// browser, so the owner's own visits stay out of them
function checkStatsToggle() {
    if (location.hash !== '#toggle-stats') return;
    history.replaceState(null, '', location.pathname + location.search);
    let counted = null;
    try { counted = toggleOptOut(localStorage); } catch { /* storage blocked */ }
    if (counted !== null) notices.show('stats', 'success', () => t(counted ? 'stats.on' : 'stats.off'));
}
window.addEventListener('hashchange', checkStatsToggle);
checkStatsToggle();

// One progress card for all running jobs, ticking every second. The ticks
// are not announced: the live regions only hear start, done and error.
let runningJobs = 0;
let jobsStarted = 0;
let progressTimer = null;

function tickProgress() {
    notices.refresh('progress');
}

function jobStarted() {
    if (runningJobs++ === 0) {
        jobsStarted = Date.now();
        progressTimer = setInterval(tickProgress, 1000);
        notices.show('progress', 'progress',
            () => progressLabel(runningJobs, Math.round((Date.now() - jobsStarted) / 1000), getLang()),
            { announcement: t('progress.start') });
    }
    tickProgress();
}

function jobFinished() {
    if (--runningJobs === 0) {
        clearInterval(progressTimer);
        notices.close('progress');
    } else {
        tickProgress();
    }
}

// Settings shared by every map: precision (Advanced) and the route style
function sharedSettings() {
    return {
        dpi: el('dpi').value,
        zoomLevel: el('zoomLevel').value,
        routes: route.lines,
        showRoute: routeStyle.show,
        gpxColor: routeStyle.color,
        gpxWidthMm: lookWidthMm(routeStyle, routeLook()),
        gpxOpacity: routeStyle.opacity,
        look: routeLook(),
        waypoints: route.waypoints,
    };
}

function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

// `resultId` keeps each job's outcome separate: one map's error card is
// not replaced by another job finishing, only by that same job running again.
// `info` ({ kind, mode, format, payloads }) is what usage statistics get.
async function trackJob(url, body, resultId, info) {
    notices.close(resultId);
    jobStarted();
    const started = Date.now();
    try {
        const { blob, filename } = await runJob(url, body);
        saveBlob(blob, filename);
        notices.show(resultId, 'success', () => t('download.done', { file: filename }));
        track('pdf-download', pdfStats(info.payloads, { ...info, seconds: (Date.now() - started) / 1000 }));
        return true;
    } catch (err) {
        track('pdf-failed', { kind: info.kind, mode: info.mode, reason: failureReason(err) });
        const message = () => (err instanceof JobError && err.key ? t(err.key, err.params) : err.message);
        notices.show(resultId, 'error', () => t('download.error', { message: message() }));
        return false;
    } finally {
        jobFinished();
    }
}

async function downloadSingle(entry) {
    if (generatingIds.has(entry.id)) return;
    generatingIds.add(entry.id);
    renderList();
    const payload = buildPayload(entry, entryExtent(entry), sharedSettings());
    const ok = await trackJob('/generate-map-async', payload, `result-${entry.id}`,
        { kind: 'single', mode: state.mode, format: 'pdf', payloads: [payload] });
    generatingIds.delete(entry.id);
    if (ok) downloadedIds.add(entry.id);
    renderList();
}

function setDownloadAllBusy(busy) {
    downloadAllBusy = busy;
    const btn = el('downloadAllBtn');
    const rail = el('railDownload');
    btn.classList.toggle('loading', busy);
    btn.disabled = busy;
    rail.classList.toggle('loading', busy);
    for (const b of [btn, rail]) {
        if (busy) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
    }
    rail.innerHTML = icon(busy ? 'loader' : 'download');
}

// --- Overview page ---------------------------------------------------------------------
// An optional small-scale page (or a few) printed before the sheets in
// Download all: everything the mode's sheets cover, with their frames.

// The plan for the current mode ({ plan, paperSize }; plan null when it is too
// large), or null while the overview is off
function overviewPlan() {
    if (!overviewReady || !overview.on) return null;
    const maps = modeMaps();
    const paperSize = overviewPaper(overview.paper, maps.map(e => e.paperSize));
    const plan = planOverview({
        rects: maps.map(entryExtent),
        lines: state.mode === 'route' && routeStyle.show ? route.lines : [],
        ring: state.mode === 'atlas' ? areaRing() : null,
        paperSize,
        margin: state.margin,
        scale: overview.scale,
        maxPages: BATCH_LIMIT - maps.length,   // Maps mode has no sheet limit of its own
    });
    return { plan, paperSize };
}

// The overview's title: "Overview", or "<route or area name> – overview"
function overviewName() {
    const word = t('overview.title');
    if (state.mode === 'route') return `${routeLabel()} – ${word.toLocaleLowerCase(locale())}`;
    if (state.mode === 'atlas') return `${areaLabel()} – ${word.toLocaleLowerCase(locale())}`;
    return word;
}

// The preview frames, the summary line and the Download all count
function renderOverview() {
    const sheets = modeMaps().length;
    const planned = overviewPlan();
    const plan = planned?.plan ?? null;
    const source = overviewLayer.getSource();
    source.clear();
    if (plan) source.addFeatures(pageFeatures(plan.pages.map(p => p.extent)));
    el('overviewOptions').hidden = !overview.on;
    const summary = el('overviewSummary');
    const tooLarge = !!planned && !plan && sheets > 0;
    summary.classList.toggle('warn', tooLarge);
    if (tooLarge) {
        const { key, params } = tooLargeText(overview.scale);
        summary.textContent = t(key, params.scale ? { scale: `1:${formatNumber(params.scale, locale())}` } : {});
    }
    else if (plan) {
        const n = plan.pages.length;
        summary.textContent = t(n === 1 ? 'overview.onePage' : 'overview.pages',
            { count: n, scale: `1:${formatNumber(plan.scale, locale())}` });
    } else summary.textContent = '';
    const count = sheets + (plan?.pages.length ?? 0);
    el('downloadAllBtn').textContent = count > 1 ? t('download.allCount', { count }) : t('download.one');
    if (!downloadAllBusy) el('downloadAllBtn').disabled = sheets === 0;
}

// The scale choices, labelled with the language's digit grouping
function formatOverviewScales() {
    const select = el('overviewScale');
    select.replaceChildren(new Option(t('overview.scaleAuto'), 'auto'),
        ...OVERVIEW_SCALES.map(n => new Option(`1:${formatNumber(n, locale())}`, n)));
    select.value = String(overview.scale);
}

function writeOverviewForm() {
    el('overviewOn').checked = overview.on;
    el('overviewScale').value = String(overview.scale);
    el('overviewPaper').value = overview.paper;
    el('overviewFrames').checked = overview.frames;
}

function overviewChanged() {
    const scale = el('overviewScale').value;
    overview = sanitizeOverview({
        on: el('overviewOn').checked,
        scale: scale === 'auto' ? 'auto' : Number(scale),
        paper: el('overviewPaper').value,
        frames: el('overviewFrames').checked,
    });
    try { localStorage.setItem(OVERVIEW_KEY, JSON.stringify(overview)); } catch { /* ignore */ }
    renderOverview();
}
for (const id of ['overviewOn', 'overviewScale', 'overviewPaper', 'overviewFrames']) {
    el(id).addEventListener('change', overviewChanged);
}

el('downloadAllBtn').addEventListener('click', async () => {
    const maps = modeMaps();
    if (!maps.length) return;
    setDownloadAllBusy(true);
    const shared = sharedSettings();
    const sheetPayloads = maps.map(e => buildPayload(e, entryExtent(e), shared));
    const planned = overviewPlan();
    const plan = planned?.plan;
    const frames = overview.frames
        ? maps.map((e, i) => ({ bbox: bboxOf(entryExtent(e)), label: frameLabel(state.mode, e.title, i) }))
        : [];
    const overviewPages = plan
        ? overviewPayloads(plan, { paperSize: planned.paperSize, margin: state.margin, name: overviewName(), frames, shared })
        : [];
    const format = el('batchFormat').value;
    await trackJob('/generate-maps-batch-async', { output: format, maps: [...overviewPages, ...sheetPayloads] },
        'result-batch', {
            kind: 'all', mode: state.mode, format, payloads: sheetPayloads,
            overview: plan ? { pages: plan.pages.length, scale: plan.scale } : undefined,
        });
    setDownloadAllBusy(false);
});

// --- Language -------------------------------------------------------------------------
// The scale and spacing options, labelled with the language's digit grouping; the
// selected value is kept (a fresh select shows the default)
function formatOptions() {
    const metres = n => `${formatNumber(n, locale())} m`;
    const label = { Scale: n => `1:${formatNumber(n, locale())}`, GridSpacing: metres, MagneticSpacing: metres };
    const fallback = { Scale: DEFAULTS.scale, GridSpacing: DEFAULTS.gridSpacing, MagneticSpacing: DEFAULTS.magneticSpacing };
    for (const [suffix, values] of Object.entries(OPTION_VALUES)) {
        for (const p of Object.values(PANE_PREFIX)) {
            const select = el(`${p}${suffix}`);
            const keep = select.options.length ? select.value : String(fallback[suffix]);
            select.replaceChildren(...values.map(n => new Option(label[suffix](n), n)));
            select.value = keep;
        }
    }
}

// Globe button + menu; the current language is checked
const langMenu = createLangMenu({
    button: el('langBtn'),
    menu: el('langMenu'),
    current: getLang,
    onPick: setLang,
});

function renderScriptText() {
    setButton(el('newBtn'), 'plus', t('maps.new'));
    if (!el('toast').hidden) el('toastMsg').textContent = toastText();
    notices.refresh();
    formatOptions();
    renderRoute();
    renderArea();
    renderRouteBar();
    writeStyleForm();
    langMenu.sync();
    renderModeUi();
    formatOverviewScales();
    renderList();
}

onLangChange(renderScriptText);
// Saved overview settings from an earlier visit; junk is ignored
try { overview = sanitizeOverview(JSON.parse(localStorage.getItem(OVERVIEW_KEY))); } catch { /* ignore */ }
overviewReady = true;
writeOverviewForm();
renderScriptText();
updateCoveredLeft();
fitModeIfHidden(0);

// Info button and popup; opens by itself on the first visit, after the
// text and icons above are in place
createInfo({ button: el('infoBtn'), dialog: el('infoDialog') });
