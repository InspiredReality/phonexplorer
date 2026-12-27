import logging
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.models.nfl_game_cache import NflGameCache
from app.models.nfl_pick import NflPick
from app.services.http_client import client

router = APIRouter(prefix="/api/nfl", tags=["nfl"])

# Mirrors bets.py's WEEK_COUNT — the My Bets page only ever shows the same
# 1-18 week span as the rest of the site.
WEEK_COUNT = 18

MARKETS = ("moneyline", "ats", "total")

ESPN_SCOREBOARD_URL = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard"
ESPN_SUMMARY_URL = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary"

log = logging.getLogger(__name__)


class PickUpdate(BaseModel):
    team_id: str | None = None


def _extract_odds(competition: dict) -> dict:
    """Pull moneyline/spread/total numbers from ESPN's odds block, if present.

    ESPN only publishes odds once a book has posted a line (usually not far
    in advance), so every field here is nullable — the frontend shows
    whatever's available and still lets a pick be made without it. Total
    (over/under) is a single game-level number, not per-team.
    """
    odds_list = competition.get("odds") or []
    if not odds_list:
        return {
            "home_moneyline": None, "away_moneyline": None,
            "home_spread": None, "away_spread": None, "total": None,
        }

    odds = odds_list[0]
    home_ml = (odds.get("homeTeamOdds") or {}).get("moneyLine")
    away_ml = (odds.get("awayTeamOdds") or {}).get("moneyLine")
    # ESPN's top-level "spread" is the home team's line (negative = home favored).
    spread = odds.get("spread")
    home_spread = spread if isinstance(spread, (int, float)) else None
    away_spread = -spread if isinstance(spread, (int, float)) else None
    total = odds.get("overUnder")
    total = total if isinstance(total, (int, float)) else None

    return {
        "home_moneyline": home_ml,
        "away_moneyline": away_ml,
        "home_spread": home_spread,
        "away_spread": away_spread,
        "total": total,
    }


def _score(competitor: dict) -> int | None:
    raw = competitor.get("score")
    try:
        return int(raw) if raw is not None else None
    except (TypeError, ValueError):
        return None


def _team_dict(competitor: dict, moneyline: int | None, spread: float | None) -> dict:
    team = competitor.get("team") or {}
    return {
        "id": team.get("abbreviation"),
        "name": team.get("shortDisplayName") or team.get("displayName") or team.get("abbreviation"),
        "logo": team.get("logo"),
        "moneyline": moneyline,
        "spread": spread,
        "score": _score(competitor),
    }


def _game_dict(event: dict) -> dict | None:
    competitions = event.get("competitions") or []
    if not competitions:
        return None
    competition = competitions[0]
    competitors = competition.get("competitors") or []
    home = next((c for c in competitors if c.get("homeAway") == "home"), None)
    away = next((c for c in competitors if c.get("homeAway") == "away"), None)
    if not home or not away:
        return None

    odds = _extract_odds(competition)
    completed = bool(((competition.get("status") or {}).get("type") or {}).get("completed"))

    return {
        "id": event.get("id"),
        "date": event.get("date"),
        "completed": completed,
        "total": odds["total"],
        "home": _team_dict(home, odds["home_moneyline"], odds["home_spread"]),
        "away": _team_dict(away, odds["away_moneyline"], odds["away_spread"]),
    }


def _row_to_game(row: NflGameCache) -> dict:
    return {
        "id": row.game_id,
        "date": row.date,
        "completed": row.completed,
        "total": row.total,
        "home": {
            "id": row.home_id,
            "name": row.home_name,
            "logo": row.home_logo,
            "moneyline": row.home_moneyline,
            "spread": row.home_spread,
            "score": row.home_score,
        },
        "away": {
            "id": row.away_id,
            "name": row.away_name,
            "logo": row.away_logo,
            "moneyline": row.away_moneyline,
            "spread": row.away_spread,
            "score": row.away_score,
        },
    }


async def _load_cached_week(db: AsyncSession, week: int, season_year: int) -> list[dict] | None:
    """The cached games for this week/season, or None if nothing's cached yet."""
    rows = (
        await db.execute(
            select(NflGameCache).where(NflGameCache.week == week, NflGameCache.season == season_year)
        )
    ).scalars().all()
    if not rows:
        return None
    games = [_row_to_game(r) for r in rows]
    games.sort(key=lambda g: g["date"] or "")
    return games


def _merge_cached_fields(games: list[dict], cached_games: list[dict]) -> None:
    """Fill any null field in a freshly-fetched game from what was cached
    for it before — this is what keeps a spread available once ESPN stops
    returning odds for a game that's no longer upcoming."""
    cached_by_id = {g["id"]: g for g in cached_games}
    for g in games:
        cached = cached_by_id.get(g["id"])
        if not cached:
            continue
        if g.get("total") is None and cached.get("total") is not None:
            g["total"] = cached["total"]
        for side in ("home", "away"):
            live_team, cached_team = g[side], cached[side]
            for field in ("id", "name", "logo", "score", "moneyline", "spread"):
                if live_team.get(field) is None and cached_team.get(field) is not None:
                    live_team[field] = cached_team[field]


async def _save_week_cache(db: AsyncSession, week: int, season_year: int, games: list[dict]) -> None:
    """Upsert this call's games into the cache. Only overwrites a field when
    the new value is non-null, so a score/odds ESPN no longer returns (e.g.
    the spread on a since-completed game) doesn't get clobbered with None."""
    game_ids = [g["id"] for g in games]
    if not game_ids:
        return
    existing = {
        row.game_id: row
        for row in (
            await db.execute(select(NflGameCache).where(NflGameCache.game_id.in_(game_ids)))
        ).scalars().all()
    }
    for g in games:
        row = existing.get(g["id"])
        if not row:
            row = NflGameCache(game_id=g["id"], week=week, season=season_year)
            db.add(row)
        row.week = week
        row.season = season_year
        row.date = g["date"]
        row.completed = g["completed"]
        if g.get("total") is not None:
            row.total = g["total"]
        for side in ("home", "away"):
            team = g[side]
            if team["id"] is not None:
                setattr(row, f"{side}_id", team["id"])
            if team["name"] is not None:
                setattr(row, f"{side}_name", team["name"])
            if team["logo"] is not None:
                setattr(row, f"{side}_logo", team["logo"])
            if team["score"] is not None:
                setattr(row, f"{side}_score", team["score"])
            if team["moneyline"] is not None:
                setattr(row, f"{side}_moneyline", team["moneyline"])
            if team["spread"] is not None:
                setattr(row, f"{side}_spread", team["spread"])
    await db.commit()


def _odds_from_summary(payload: dict) -> dict:
    """Closing odds out of an ESPN per-event summary payload (all fields
    nullable). Shared by the server-side backfill and the browser ingest."""
    empty = {
        "home_moneyline": None, "away_moneyline": None,
        "home_spread": None, "away_spread": None, "total": None,
    }
    entries = payload.get("pickcenter") or []
    if not entries:
        competitions = (payload.get("header") or {}).get("competitions") or []
        if competitions:
            entries = competitions[0].get("odds") or []
    if not entries:
        return empty

    entry = entries[0]
    home_ml = (entry.get("homeTeamOdds") or {}).get("moneyLine")
    away_ml = (entry.get("awayTeamOdds") or {}).get("moneyLine")
    spread = entry.get("spread")
    home_spread = spread if isinstance(spread, (int, float)) else None
    away_spread = -spread if isinstance(spread, (int, float)) else None
    total = entry.get("overUnder")
    total = total if isinstance(total, (int, float)) else None
    return {
        "home_moneyline": home_ml,
        "away_moneyline": away_ml,
        "home_spread": home_spread,
        "away_spread": away_spread,
        "total": total,
    }


async def _fetch_event_closing_odds(game_id: str) -> dict:
    """Last-resort fallback for a completed game whose spread is already
    gone from the weekly scoreboard (and was never captured in our cache,
    e.g. because this game finished before that caching existed). ESPN's
    per-event summary endpoint tends to keep a game's line around after the
    fact, unlike the scoreboard, which drops it once the game airs.

    ESPN has used more than one shape for this over time, so both are
    tried. Never raises — a miss here just leaves the spread blank, same
    as before this existed.
    """
    empty = {
        "home_moneyline": None, "away_moneyline": None,
        "home_spread": None, "away_spread": None, "total": None,
    }
    try:
        resp = await client.get(ESPN_SUMMARY_URL, params={"event": game_id})
        resp.raise_for_status()
        payload = resp.json()
    except Exception as exc:
        log.warning("Could not backfill closing odds for event %s: %s", game_id, exc)
        return empty

    return _odds_from_summary(payload)


def _needs_odds(g: dict) -> bool:
    """A completed game still missing its spread or total."""
    if not g["completed"]:
        return False
    missing_spread = g["home"]["spread"] is None and g["away"]["spread"] is None
    missing_total = g.get("total") is None
    return missing_spread or missing_total


def _apply_odds(g: dict, odds: dict) -> None:
    if odds["home_moneyline"] is not None:
        g["home"]["moneyline"] = odds["home_moneyline"]
    if odds["away_moneyline"] is not None:
        g["away"]["moneyline"] = odds["away_moneyline"]
    if odds["home_spread"] is not None:
        g["home"]["spread"] = odds["home_spread"]
    if odds["away_spread"] is not None:
        g["away"]["spread"] = odds["away_spread"]
    if odds.get("total") is not None:
        g["total"] = odds["total"]


async def _backfill_missing_odds(games: list[dict]) -> None:
    """One per-event lookup for any completed game that still has no spread
    or total after the scoreboard fetch and cache merge — only ever needed
    once per game, since the result gets cached and a fully-completed week
    stops calling out to ESPN at all afterward."""
    for g in games:
        if not _needs_odds(g):
            continue
        _apply_odds(g, await _fetch_event_closing_odds(g["id"]))


def _games_from_payload(payload: dict) -> list[dict]:
    games = [g for g in (_game_dict(e) for e in payload.get("events", [])) if g]
    games.sort(key=lambda g: g["date"] or "")
    return games


async def _fetch_week_games(week: int, season_year: int) -> list[dict]:
    try:
        resp = await client.get(
            ESPN_SCOREBOARD_URL,
            params={"week": week, "seasontype": 2, "dates": season_year},
        )
        resp.raise_for_status()
        payload = resp.json()
    except Exception as exc:  # network hiccup, upstream format change, etc.
        status = getattr(getattr(exc, "response", None), "status_code", None)
        log.error(
            "Failed to fetch NFL schedule for week %s (%s): %s: %r (http status: %s)",
            week, season_year, type(exc).__name__, exc, status,
        )
        # Include the exception type / upstream status so the failure is
        # diagnosable from the UI without digging through server logs.
        hint = type(exc).__name__ + (f" HTTP {status}" if status else "")
        raise HTTPException(
            status_code=502, detail=f"Could not reach the NFL schedule source [{hint}]"
        ) from exc

    return _games_from_payload(payload)


@router.get("/schedule/{week}")
async def get_week_schedule(week: int, season: int | None = None, db: AsyncSession = Depends(get_db)):
    """Real NFL head-to-head matchups for one week.

    Cache-first: once every game in a week is completed, that week is
    permanent, so it's served straight from nfl_game_cache with no full
    ESPN scoreboard call at all — reopening the same week over and over
    costs nothing (a still-missing spread may trigger a one-off per-event
    backfill; see below). A week still in progress (or never seen before)
    always goes live, so scores keep updating until it settles; whatever
    comes back is upserted into the cache (never overwriting a field with a
    null one), which is also what keeps a game's spread available for ATS
    grading after ESPN stops returning odds for a game that's no longer
    upcoming.

    If ESPN can't be reached and there's nothing better, a stale cached
    copy is served rather than failing outright.
    """
    if not 1 <= week <= WEEK_COUNT:
        raise HTTPException(status_code=404, detail="Week out of range")
    season_year = season or date.today().year

    cached_games = await _load_cached_week(db, week, season_year)
    if cached_games and all(g["completed"] for g in cached_games):
        # Settled, so no ESPN call — but a week cached as complete before
        # the odds backfill existed can still be sitting on a permanently
        # missing spread, and this early return is the only place that will
        # ever look at it again. Patch those gaps in place, once.
        await _backfill_missing_odds(cached_games)
        await _save_week_cache(db, week, season_year, cached_games)
        return {"week": week, "season": season_year, "games": cached_games}

    try:
        games = await _fetch_week_games(week, season_year)
    except HTTPException:
        if cached_games:
            log.warning("ESPN unreachable for week %s (%s); serving stale cache", week, season_year)
            # `stale` tells the frontend ESPN couldn't be reached from here, so
            # it can try fetching from the browser instead (see /ingest).
            return {"week": week, "season": season_year, "games": cached_games, "stale": True}
        raise

    if cached_games:
        _merge_cached_fields(games, cached_games)

    await _backfill_missing_odds(games)

    await _save_week_cache(db, week, season_year, games)
    return {"week": week, "season": season_year, "games": games}


class IngestBody(BaseModel):
    scoreboard: dict
    summaries: dict[str, dict] = {}


@router.post("/schedule/{week}/ingest")
async def ingest_week_schedule(
    week: int, body: IngestBody, season: int | None = None, db: AsyncSession = Depends(get_db)
):
    """Same result as GET /schedule/{week}, but with the ESPN data supplied
    by the caller (the browser) instead of fetched by the server.

    ESPN answers 403 to requests from the server's hosting network, so the
    frontend falls back to fetching the scoreboard itself (ESPN allows
    cross-origin reads) and posts it here. The payload goes through the
    exact same parsing, cache merge and cache write as a server-side fetch.

    Completed games whose spread/total are still missing are listed in
    `missing_odds`; the caller may re-post with `summaries` (ESPN per-event
    summary payloads keyed by game id) to fill them in.
    """
    if not 1 <= week <= WEEK_COUNT:
        raise HTTPException(status_code=404, detail="Week out of range")
    season_year = season or date.today().year

    # Reject a payload that is clearly for some other week/season.
    payload_week = (body.scoreboard.get("week") or {}).get("number")
    payload_season = (body.scoreboard.get("season") or {}).get("year")
    if payload_week is not None and payload_week != week:
        raise HTTPException(status_code=400, detail="Scoreboard is for a different week")
    if payload_season is not None and payload_season != season_year:
        raise HTTPException(status_code=400, detail="Scoreboard is for a different season")

    games = _games_from_payload(body.scoreboard)
    if not games:
        raise HTTPException(status_code=400, detail="Scoreboard has no games")

    cached_games = await _load_cached_week(db, week, season_year)
    if cached_games:
        _merge_cached_fields(games, cached_games)

    for g in games:
        summary = body.summaries.get(g["id"])
        if summary and _needs_odds(g):
            _apply_odds(g, _odds_from_summary(summary))

    await _save_week_cache(db, week, season_year, games)
    return {
        "week": week,
        "season": season_year,
        "games": games,
        "missing_odds": [g["id"] for g in games if _needs_odds(g)],
    }


@router.get("/picks")
async def list_picks(db: AsyncSession = Depends(get_db)):
    """Returns { picks: { week1: { <game_id>: { moneyline: <team_id>, ats: <team_id>, total: "over"|"under" } } } }."""
    rows = (await db.execute(select(NflPick))).scalars().all()
    picks: dict[str, dict[str, dict[str, str]]] = {}
    for row in rows:
        week_picks = picks.setdefault(f"week{row.week}", {})
        week_picks.setdefault(row.game_id, {})[row.market] = row.team_id
    return {"picks": picks}


@router.put("/picks/{week}/{game_id}/{market}")
async def set_pick(
    week: int, game_id: str, market: str, body: PickUpdate, db: AsyncSession = Depends(get_db)
):
    """Set (or, with team_id omitted, clear) the pick for one game's moneyline,
    ATS, or total market. For "total", team_id holds "over" or "under"
    rather than a team abbreviation — same field, reused for a game-level
    pick that has no team."""
    if market not in MARKETS:
        raise HTTPException(status_code=404, detail="Unknown market")

    row = await db.scalar(
        select(NflPick).where(NflPick.week == week, NflPick.game_id == game_id, NflPick.market == market)
    )

    if body.team_id is None:
        if row:
            await db.delete(row)
            await db.commit()
        return {"week": week, "game_id": game_id, "market": market, "team_id": None}

    if not row:
        row = NflPick(week=week, game_id=game_id, market=market, team_id=body.team_id)
        db.add(row)
    else:
        row.team_id = body.team_id
    await db.commit()
    return {"week": week, "game_id": game_id, "market": market, "team_id": row.team_id}
