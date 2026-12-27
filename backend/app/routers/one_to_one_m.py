"""1to1M API: today's heavy-favorite picks (moneyline, spread, total) priced -800..-1200.

GET /api/1to1m/picks  ->  200
{
  "generated_for": "2026-12-27",          # America/Chicago date
  "fetched_at": "2026-12-27T16:00:00Z",   # when provider data was fetched
  "stale": false,                         # true if data is older than 15 min
  "provider": "espn" | "mock",
  "label": "market-implied win probability",
  "picks": [{
    "rank": 1, "pick_id": "unique id", "game_id": "NBA:401...",
    "league": "NFL|NCAAF|NBA|NCAAB", "market": "moneyline|spread|total",
    "line": null | -7.5 | 221.5,          # spread (home line) or total
    "matchup": "Away @ Home",
    "favorite": "Celtics ML | Celtics -7.5 | Over 221.5",  # the selection
    "underdog": "the opposing selection",
    "start_time": "2026-12-27T20:30:00Z",
    "best_price": -1000, "best_book": "DraftKings",
    "win_probability": 0.9021,           # median no-vig across books
    "book_count": 3, "price_range": [-1100, -1000],
    "rationale": ["...", "..."]          # 2-4 bullets
  }]
}
POST /api/1to1m/picks/ingest  body {"scoreboards": {"NFL": [<ESPN scoreboard JSON>, ...], "NCAAF": [...], ...}}
  The browser fetches ESPN itself (ESPN answers 403 to the hosting network) and
  posts it here; same response shape as GET with provider "espn-browser". The
  payload is used for that request only and never stored in the shared cache.
Errors: 502 {"detail": "..."} when the provider fails and nothing is cached.
If the provider fails but a cache exists, the cached picks are returned
(stale=true once older than 15 minutes).
"""
import logging
import time
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services.one_to_one_m import providers
from app.services.one_to_one_m.picks import CHICAGO, build_picks

router = APIRouter(prefix="/api/1to1m", tags=["1to1m"])
log = logging.getLogger(__name__)

CACHE_TTL_SECONDS = 300   # re-fetch from the provider at most every 5 minutes
STALE_AFTER_SECONDS = 900  # flag data older than 15 minutes

# In-memory cache of the provider's games (raw odds), not of the picks, so
# picks are always recomputed against the current time (games that have since
# started drop out immediately).
_cache: dict = {"games": None, "fetched": 0.0, "date": None, "provider": None}


def reset_cache() -> None:
    _cache.update(games=None, fetched=0.0, date=None, provider=None)


@router.get("/picks")
async def get_picks() -> dict:
    now = datetime.now(timezone.utc)
    today = now.astimezone(CHICAGO).date()
    provider = providers.get_provider()
    age = time.time() - _cache["fetched"]
    fresh = (
        _cache["games"] is not None and _cache["date"] == today
        and _cache["provider"] == provider.name and age < CACHE_TTL_SECONDS
    )
    if not fresh:
        try:
            games = await provider.fetch_games(today)
            _cache.update(games=games, fetched=time.time(), date=today, provider=provider.name)
        except Exception as exc:  # noqa: BLE001
            log.warning("1to1m provider failed: %s", exc)
            if _cache["games"] is None or _cache["date"] != today or _cache["provider"] != provider.name:
                raise HTTPException(status_code=502, detail=f"Odds provider failed: {exc}") from exc
    age = time.time() - _cache["fetched"]
    fetched_at = datetime.fromtimestamp(_cache["fetched"], timezone.utc)
    return {
        "generated_for": today.isoformat(),
        "fetched_at": fetched_at.isoformat().replace("+00:00", "Z"),
        "stale": age > STALE_AFTER_SECONDS,
        "provider": provider.name,
        "label": "market-implied win probability",
        "picks": build_picks(_cache["games"], now),
    }


class IngestBody(BaseModel):
    scoreboards: dict[str, list[dict]]


@router.post("/picks/ingest")
async def ingest_picks(body: IngestBody) -> dict:
    """Compute picks from ESPN scoreboards fetched by the caller's browser."""
    now = datetime.now(timezone.utc)
    games: dict[str, object] = {}
    for league, boards in body.scoreboards.items():
        if league not in providers.ESPN_LEAGUES:
            continue
        for board in boards:
            for ev in board.get("events") or []:
                g = providers.parse_espn_event(ev, league)
                if g:
                    games[g.game_id] = g
    return {
        "generated_for": now.astimezone(CHICAGO).date().isoformat(),
        "fetched_at": now.isoformat().replace("+00:00", "Z"),
        "stale": False,
        "provider": "espn-browser",
        "label": "market-implied win probability",
        "picks": build_picks(list(games.values()), now),
    }
