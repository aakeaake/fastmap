# FastMap

Print-ready PDF maps of Finland. Draw an A4/A3-sized rectangle anywhere on a
map of Finland in your browser, pick a paper size and scale, and download a
geometrically exact, 300-dpi PDF built from [MML](https://www.maanmittauslaitos.fi/)
(National Land Survey of Finland) raster data.

## Why the maps are true to scale

Everything is computed in **EPSG:3067** (ETRS-TM35FIN), a metric projection:

1. Paper size minus margins gives a content area in millimetres.
2. `content_mm / 1000 × scale` gives the ground extent in metres.
3. That extent is rendered at `mm / 25.4 × dpi` pixels and placed at *exactly*
   that rectangle on the PDF page — no aspect-ratio fitting, no Web-Mercator
   distortion.

A map labelled 1 : 20 000 measures exactly 1 : 20 000 on paper.

## Architecture

```
frontend/                  Static UI, no build step (OpenLayers v10 via CDN)
├── index.html             Markup and the CDN import map
├── styles.css             Tokens, components, touch and phone layers
└── js/
    ├── main.js            Wiring: map list, selection, undo, downloads
    ├── map.js             OpenLayers: EPSG:3067 tiles, layers, rectangle styles
    ├── state.js           Maps, selection, save / restore
    ├── sheet.js, panes.js Phone bottom sheet; desktop rail and route pane
    ├── i18n.js            Current language; swaps data-i18n text in the markup
    ├── lang-menu.js       Globe button and language menu
    ├── info.js            Info button and help popup (first-visit open)
    ├── notices.js         Pop-up cards for downloads and errors, plus the
    │                      screen-reader live regions
    └── strings.js, geometry.js, saved.js, payload.js, jobs.js, text.js,
        sheet-math.js      Pure logic and the English / Finnish strings,
                           unit-tested in tests/frontend with
                           `node --test "tests/frontend/*.test.mjs"`
src/fastmap/
├── api/routes.py          POST /generate-map, POST /generate-maps-batch,
│                          GET /api/nls-tiles proxy, GET /api/attribution,
│                          GET /health
├── schemas/               Pydantic request models + validation
├── services/
│   ├── print_layout.py    Pure maths: paper sizes, extents, pixel dims
│   ├── mml_source.py      MML WMTS tile stitching (open data)
│   └── pdf_generator.py   ReportLab page composition, grid lines, text overlays
└── core/config.py         Env-based configuration
```

The browser never sees the MML API key: preview tiles are proxied through
`/api/nls-tiles/{z}/{x}/{y}.png`.

## Features

* **True-to-scale PDFs** — content area matches the printed rectangle exactly.
* **Multiple rectangles** — draw several maps on one session; click a list row
  to edit, drag to move, double-click to re-centre.
* **Scale presets** — 10 000 / 15 000 / 20 000 / 25 000 / 30 000 / 40 000 / 50 000.
* **Optional grid lines** — south-north (vertical) or full (vertical +
  horizontal), each with optional coordinate labels. Spacing selectable: 500 /
  1 000 / 2 000 / 5 000 m.
* **Batch export** — download all rectangles as one multi-page PDF (mixed page
  sizes allowed) or a ZIP of individual files.
* **Layers** — the UI prints Maastokartta (topographic); the API also accepts
  Taustakartta, Selkokartta and Ortoilmakuva.
* **Timestamped filenames** — downloads include date/time to avoid collisions.
* **Persistent state** — rectangle list saved in your browser and restored on
  the next visit.
* **GPX track overlay** — upload a GPX file to display the track on the preview
  map and render it on exported PDFs. Customisable colour, width, and opacity.
  Waypoints show as named circles.
* **Course look** — draw a route or import a GPX route (`<rte>`) or waypoints
  and print it as an orienteering course: start triangle, numbered controls
  and finish circle (up to 100 points).
* **Built-in help** — the info button at the top right explains what the
  tool is for and how to use each feature; it opens by itself on the first
  visit.
* **English and Finnish UI** — English by default; switch with the globe
  button next to the info button.
  The choice is remembered in the browser. PDFs are unaffected.
* **Works on phones** — the settings become a bottom sheet; touch targets are
  44 px.

## MML open-data service notes

* The free "Karttakuva avoin" service is **WMTS-only** (WMS GetMap requires a
  contract licence), so FastMap stitches WMTS tiles.
* The `ETRS-TM35FIN` matrix set is served at levels 0–13
  (resolution 8192 m/px → 1 m/px); FastMap caps rendering accordingly.
* Areas outside Finland's map coverage render as blank white — e.g. a bbox
  accidentally centred across the eastern border.

## Setup

Requires Python ≥ 3.10 and [uv](https://docs.astral.sh/uv/).

```bash
uv sync --extra dev        # creates .venv from the committed uv.lock
cp .env.example .env       # then paste your own MML API key into it
```

Without uv:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

Get a free API key for the Karttakuva service at
<https://www.maanmittauslaitos.fi/kartat-ja-aineistot-rajapinnassa/palvelut-ja-rajapinnat>.

## Run

```bash
uv run uvicorn fastmap.main:app --reload      # or: uv run python run_server.py
```

Open <http://127.0.0.1:8000/> — the UI is served by the same server.

At most `RENDER_WORKERS` maps (default 2) render at once; up to
`MAX_PENDING_JOBS` (default 10) may be queued or rendering, and further
requests get **503** with `Retry-After`. Finished results that are never
downloaded are deleted after `JOB_TTL_S` (default 30 min). Map tiles download
in parallel, at most `TILE_FETCH_WORKERS` (default 8) at once for the whole
process, shared by all renders; lower it if MML starts answering 429. Failed
MML requests are retried up to 3 attempts (not read timeouts). See
`.env.example`.

### Usage statistics

Off unless `UMAMI_WEBSITE_ID` is set (the website ID from
[Umami](https://umami.is)); then the UI loads Umami's script
(`UMAMI_SCRIPT_URL`, default Umami Cloud). Umami sets no cookies. It counts
page loads itself (referrer, country, device, browser, language), and FastMap
adds these events:

* `pdf-download` — one per download, "Download all" included: `kind`
  (single / all), `mode` (maps / route / atlas), `maps` (count), `format`,
  `scale`, `paper`, `orientation`, `layer`, `grid`, `magnetic`, `route`,
  `look`, `waypoints`, `title` (whether there is one), `seconds`, and
  `region`, the map centre rounded to a 10 km grid. For "Download all" each
  setting lists the distinct values of its maps; `overview` (pages, 0 without
  one) and `overviewScale` describe the overview page.
* `pdf-failed` — `kind`, `mode`, `reason` (busy / status / download / render /
  network).
* `gpx-import` (track or route, with waypoints or not) and `route-drawn`.

Never sent: route coordinates, map titles, waypoint names, file names.

To leave your own visits out, open `/#toggle-stats` once in each browser you
use; a notice says whether that browser is counted. Opening it again counts it
again.

## Usage

* **Three modes** at the top of the settings pane: **Maps** (place sheets by
  hand), **Route** (sheets along a route) and **Atlas** (a grid of sheets over
  an area). Each mode keeps its own sheets: only the current mode's sheets are
  on the map, in its list and in **Download all**, and creating sheets in one
  mode never touches another's.
* **Maps mode.** The **Maps** list shows every map; click a row to
  select it. The **selected map** is drawn as a solid blue frame (drag it to
  move it); the others are dark dashed frames. Both sit on a white outline so
  they stay visible over any part of the map. ✕ deletes a map, and **Undo**
  brings it back for a few seconds; **Clear all** works the same way.
* **New map** adds a map in the middle of the visible area, copying the
  selected map's settings. Paper, orientation, scale, map type, grid and title
  are stored per map.
* The frame shows the printable *content area* (paper minus margins and the
  footer line), so what you see is exactly what prints.
* **Grid** turns on grid lines (vertical, or full, each with optional
  coordinates) with a selectable spacing.
* **Magnetic north lines** add north–south lines turned to magnetic north,
  with their own spacing, in black. With a grid on as well, the grid turns
  light blue.
* **Footer:** title, scale and the total correction from grid north to
  magnetic north ("KOK +12°": the Finnish Meteorological Institute's
  declination grid plus the TM35FIN grid convergence, for the sheet's
  centre and the print date). Left out for a sheet outside Finland.
* **Route mode.** Load or draw a **GPX route** (shown on the preview and,
  unless turned off under *Route on printouts*, printed on every map with
  your colour, width and opacity). Pick paper, orientation (per sheet, or the
  same for all), scale, map type, grid and overlap, then **Create maps**:
  sheets in walking order, titled "My route 1/8" …
* **Atlas mode.** Draw an area on the map (click the corners, double-click to
  finish; edit or remove it later). **Create atlas** fills it with a grid of
  sheets titled by row and column ("Atlas A1", "Atlas B3": rows from the
  north, columns from the west), with your paper, orientation, scale, map
  type, grid and overlap (0–20 %).
* In Route and Atlas mode the settings set up the next run: when they no
  longer match the sheets, the button becomes **Update maps** / **Update
  atlas**. Both hold at most 25 maps; **Undo** brings the previous sheets
  back.
* **Overview page** (above Download, every mode): Download all starts with
  a small-scale overview of everything the mode's sheets cover — the route in
  Route mode, the area in Atlas mode — with each sheet's frame and label
  (`A1`, `3`, or the list number in Maps mode; *Show sheet layout*). Scale
  **Auto** takes the fewest pages (at most 5), then the most detailed of
  1:100 000 / 150 000 / 200 000 / 250 000; or pick one of those. Its paper is
  the maps' own (the largest, in Maps mode) or A4 / A3. Printed with the raster
  topographic map; the preview shows its page(s) as purple dashed frames.
* **Advanced** (bottom of the pane, every mode): the page **margin** (one for
  all maps), print **DPI** and **map level**.
* **Download** at the bottom of the pane: the list's ↓ button downloads one
  map; **Download all** renders every map as one multi-page PDF (mixed page
  sizes allowed) or a ZIP of separate PDFs. Progress, the finished file and
  any error pop up as cards in the bottom-right corner (above the sheet on
  phones); errors stay until closed.
* The collapse button in the pane header shrinks it to a **sidebar** with the
  three mode buttons, one numbered tile per map of the current mode, and new
  map and download buttons.
* **Map controls (right), top to bottom:** the **globe** button, which opens a
  small menu to pick English or Suomi; zoom **+ / −**; and the **centre**
  button (moves the selected map to the middle of the visible area;
  double-clicking the map does the same at the clicked spot).
* **On a phone** the settings become a bottom sheet: drag or tap its header to
  move between peek (selected map, modes and download), half and full height.
  The map always stays north up (no two-finger rotation).
* Maps and layout choices are saved in your browser and restored on the next
  visit.

### PDF output

Each generated PDF contains:

* The map raster filling the area inside the margins exactly, except for a
  3 mm band at the bottom (no frame or border).
* **Footer line** in that band, below the map, in Courier:
  `title · scale · KOK +12°` on the left (without a title, the rest; a long
  title is shortened with "…") and `© Maanmittauslaitos MM/YYYY` on the right.
* **Grid lines** (optional) — thin grey lines at the selected spacing, with
  optional coordinate labels in TM35FIN metres ÷ 100 (E 385 500 → `3855`,
  N 6 672 500 → `66725`). Labels sit outside the map, in the margin: east
  labels above the top edge, north labels left of the map, rotated 90°
  anticlockwise. In a margin under 3 mm they go inside the map edges.
* **GPX route** (optional) — coloured polyline clipped to the content area,
  with configurable colour, width, and opacity; or, as a course, start
  triangle, numbered control circles and finish double circle in fixed paper
  sizes (6 mm circles). Named waypoints as circles with their names.

### API

```bash
curl -X POST http://127.0.0.1:8000/generate-map \
  -H 'Content-Type: application/json' \
  -d '{
        "bbox": {"minx": 428100, "miny": 6665230, "maxx": 431900, "maxy": 6670770},
        "scale": 20000,
        "paper_size": "A4",
        "orientation": "portrait"
      }' \
  -o map.pdf

# Batch: up to 30 maps as one multi-page PDF ("output":"pdf", default)
# or a ZIP of individual files ("output":"zip")
curl -X POST http://127.0.0.1:8000/generate-maps-batch \
  -H 'Content-Type: application/json' \
  -d '{
        "output": "pdf",
        "maps": [
          {"bbox": {"minx": 640220, "miny": 6998835, "maxx": 650220, "maxy": 7013405}, "scale": 20000},
          {"center_x": 379667, "center_y": 6673891, "scale": 25000, "orientation": "landscape"}
        ]
      }' \
  -o batch.pdf
```

Either `bbox` (EPSG:3067 metres) or `center_x`, `center_y` + `scale` must be
given per map. Optional fields: `dpi` (default 300), `margin_mm` (default 7),
`title`, `grid_mode` (`"off"` / `"vertical"` / `"vertical_coords"` / `"full"` /
`"full_coords"`, default `"off"`),
`grid_spacing_m` (500 / 1000 / 2000 / 5000, default 1000),
`magnetic_north` (magnetic north lines, default `false`),
`magnetic_spacing_m` (250 / 500 / 1000 / 2000, default 1000),
`gpx_routes` (list of coordinate arrays in EPSG:3067),
`gpx_color` (hex, default `"#ff00ff"`),
`gpx_width` (1–20 pt, default 5),
`gpx_opacity` (0.1–1.0, default 0.6),
`gpx_look` (`"line"` / `"course"`, default `"line"`; a course needs one line
of 2–100 points),
`gpx_waypoints` (up to 500 `{x, y, name}` in EPSG:3067, names up to 40
characters),
`sheet_frames` (up to 30 `{bbox, label}`: other sheets' frames drawn on the
page with their labels, up to 12 characters — what the overview page uses).
See `/docs` for the interactive schema.

## Translations

UI text lives in `frontend/js/strings.js`, one table per language (`en`,
`fi`). Markup elements name their key with `data-i18n="key"` (text) or
`data-i18n-attr="aria-label:key;title:key"` (attributes); text built in
scripts calls `t('key', { param })`. To add or change a string, edit both
tables: a unit test fails if their keys or `{placeholders}` differ, and
another fails if `index.html` names a key that is missing.

To add a language (say Swedish, `sv`):

1. In `strings.js`, add `'sv'` to `LANGS`, its number-format locale to
   `LOCALES` (`sv: 'sv-SE'`), and an `sv` table with every key. Include
   `lang.code` (the code shown on the globe button, `SV`) and `lang.button`
   (its accessible name, which must start with that code: `SV – Språk:
   svenska`).
2. In `index.html`, add a menu item to `#langMenu`, with the language's
   name written in that language:
   `<button type="button" role="menuitemradio" data-lang="sv" aria-checked="false" tabindex="-1"><span data-icon="check"></span>Svenska</button>`.
3. In the inline script in `index.html`'s `<head>`, allow the new code so the
   saved choice is applied before first paint.

## Tests

```bash
uv run pytest
```

Unit tests cover the scale/pixel maths, WMTS tile-index geometry and offline
PDF generation; no network access is needed for the test
suite. The GPX test uses `pdftoppm` (`poppler-utils`).

Frontend logic that needs no browser (paper geometry, saved-data checks,
request payloads, job polling, labels, sheet snapping, and that English and
Finnish have the same strings) is tested with Node's
built-in runner (Node 22+, nothing to install):

```bash
node --test "tests/frontend/*.test.mjs"
```

## Development workflow

FastMap uses [GitHub Flow](https://docs.github.com/en/get-started/using-github/github-flow):
`main` is always deployable and is what Render deploys.

1. Branch off `main`: `feat/…`, `fix/…`, `chore/…` or `docs/…`.
2. Before pushing, run the same checks as CI:
   ```bash
   uv run ruff check . && uv run ruff format --check . && uv run pytest
   ```
3. Open a pull request to `main`. CI runs tests (Python 3.10 and 3.12), ruff,
   the frontend unit tests and a Docker build; all must pass before merging.
4. **Squash merge.** Render deploys `main` automatically once checks pass.

**Releases:** in one PR, bump `version` in `pyproject.toml` (the only place it
lives) and add an entry to `CHANGELOG.md`; merge it, then tag the merge commit:

```bash
git switch main && git pull
git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z
```

## License notes

Map data © Maanmittauslaitos, licensed CC BY 4.0. Every generated PDF carries
the required attribution.

Magnetic declination: [Finnish Meteorological Institute
(Ilmatieteenlaitos)](https://www.ilmatieteenlaitos.fi/eranto-suomessa),
"Suomen erantohila" 2026, licensed CC BY 4.0, bundled unchanged as
`src/fastmap/services/fmi_declination_2026.csv`. The app credits it in the info
popup. The values are moved forward with each point's yearly change;
replace the file with a newer one about every five years.
