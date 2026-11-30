import logging
import os
from collections.abc import Mapping

from dotenv import load_dotenv

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(levelname)s  %(message)s",
)
# Quiet the tile-proxy access logs (hundreds per request)
logging.getLogger("uvicorn.access").setLevel(logging.WARNING)

MML_API_KEY = os.environ.get("MML_API_KEY", "")

# Tile path template: {z} / {y}=TileRow / {x}=TileCol  (REST order per MML).
MML_WMTS_URL = os.environ.get(
    "MML_WMTS_URL",
    "https://avoin-karttakuva.maanmittauslaitos.fi/avoin/wmts/1.0.0/"
    "{layer}/default/ETRS-TM35FIN/{z}/{y}/{x}.png",
)

# MML open vector tiles (taustakartta); {z} / {y}=TileRow / {x}=TileCol.
MML_VECTOR_URL = os.environ.get(
    "MML_VECTOR_URL",
    "https://avoin-karttakuva.maanmittauslaitos.fi/vectortiles/taustakartta/wmts/1.0.0/"
    "taustakartta/default/v20/ETRS-TM35FIN/{z}/{y}/{x}.pbf",
)

USER_AGENT = "fastmap/0.1 (print-ready maps of Finland)"

DEFAULT_ZOOM = 11
MAX_RENDER_PIXELS = 60_000_000  # safety cap for one raster map image

# Rendering limits (see fastmap.services.jobs). One A4 render holds tens of
# MB of raster, so keep RENDER_WORKERS small on small instances.


def _env_number(env: Mapping[str, str], name: str, default: str, kind: type):
    raw = env.get(name, default)
    try:
        return kind(raw)
    except ValueError:
        raise ValueError(f"{name} must be a {kind.__name__}, got {raw!r}") from None


def parse_render_limits(env: Mapping[str, str]) -> tuple[int, int, float, int]:
    """(RENDER_WORKERS, MAX_PENDING_JOBS, JOB_TTL_S, TILE_FETCH_WORKERS), checked;
    errors name the variable."""
    workers = _env_number(env, "RENDER_WORKERS", "2", int)
    max_pending = _env_number(env, "MAX_PENDING_JOBS", "10", int)
    ttl_s = _env_number(env, "JOB_TTL_S", "1800", float)
    tile_workers = _env_number(env, "TILE_FETCH_WORKERS", "8", int)
    if workers < 1:
        raise ValueError(f"RENDER_WORKERS must be at least 1, got {workers}")
    if max_pending < workers:
        raise ValueError(
            f"MAX_PENDING_JOBS must be at least RENDER_WORKERS ({workers}), got {max_pending}"
        )
    if not ttl_s > 0:
        raise ValueError(f"JOB_TTL_S must be greater than 0, got {ttl_s}")
    if tile_workers < 1:
        raise ValueError(f"TILE_FETCH_WORKERS must be at least 1, got {tile_workers}")
    return workers, max_pending, ttl_s, tile_workers


# JOB_TTL_S: seconds a finished but never downloaded result is kept.
# TILE_FETCH_WORKERS: MML tile downloads in flight at once, process-wide
# (shared by all renders); lower it if MML answers 429.
RENDER_WORKERS, MAX_PENDING_JOBS, JOB_TTL_S, TILE_FETCH_WORKERS = parse_render_limits(os.environ)

UMAMI_DEFAULT_SCRIPT = "https://cloud.umami.is/script.js"


def parse_umami(env: Mapping[str, str]) -> dict | None:
    """Usage statistics: {"website_id", "script_url"} for Umami, or None (the
    default) when UMAMI_WEBSITE_ID is unset, so no analytics loads."""
    website_id = env.get("UMAMI_WEBSITE_ID", "").strip()
    if not website_id:
        return None
    script_url = env.get("UMAMI_SCRIPT_URL", "").strip() or UMAMI_DEFAULT_SCRIPT
    if not script_url.startswith("https://"):
        raise ValueError(f"UMAMI_SCRIPT_URL must be an https:// URL, got {script_url!r}")
    return {"website_id": website_id, "script_url": script_url}


UMAMI = parse_umami(os.environ)
