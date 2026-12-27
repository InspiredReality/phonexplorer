"""Odds providers behind one interface.

EspnProvider uses the same ESPN scoreboard API as Bett Stuff / My Bets (no key).
MockProvider serves fixtures and is what tests use. ODDS_PROVIDER=mock selects it.
"""
import logging
import os
from datetime import date, datetime, timedelta, timezone
from typing import Protocol
from zoneinfo import ZoneInfo

from app.services.http_client import client
from app.services.one_to_one_m.models import BookLine, GameOdds

log = logging.getLogger(__name__)

CHICAGO = ZoneInfo("America/Chicago")

# ESPN path -> our league code; extra query params widen college slates.
ESPN_LEAGUES: dict[str, tuple[str, dict]] = {
    "NFL": ("football/nfl", {}),
    "NCAAF": ("football/college-football", {"groups": "80"}),
    "NBA": ("basketball/nba", {}),
    "NCAAB": ("basketball/mens-college-basketball", {"groups": "50"}),
}
ESPN_URL = "https://site.api.espn.com/apis/site/v2/sports/{path}/scoreboard"


class ProviderError(Exception):
    """Raised when a provider cannot return odds for any league."""


class OddsProvider(Protocol):
    name: str

    async def fetch_games(self, chicago_today: date) -> list[GameOdds]: ...


def _parse_ml(raw) -> int | None:
    """ESPN gives strings like '-175' / '+148' (or sometimes ints)."""
    if raw is None:
        return None
    try:
        v = int(str(raw).strip().replace("+", ""))
    except (TypeError, ValueError):
        return None
    return v or None


def _side_price(odds: dict, side: str, which: str, market: str = "moneyline") -> int | None:
    node = ((odds.get(market) or {}).get(side) or {}).get(which) or {}
    return _parse_ml(node.get("odds"))


def _parse_line(raw) -> float | None:
    """'-17.5' -> -17.5, 'o217.5' / 'u217.5' -> 217.5."""
    if raw is None:
        return None
    try:
        return float(str(raw).strip().lstrip("ouOU").replace("+", ""))
    except ValueError:
        return None


def parse_espn_event(event: dict, league: str) -> GameOdds | None:
    """Turn an ESPN scoreboard event into GameOdds (None if unusable)."""
    comps = event.get("competitions") or []
    if not comps:
        return None
    comp = comps[0]
    competitors = comp.get("competitors") or []
    home = next((c for c in competitors if c.get("homeAway") == "home"), None)
    away = next((c for c in competitors if c.get("homeAway") == "away"), None)
    if not home or not away:
        return None
    try:
        start = datetime.fromisoformat((event.get("date") or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    if start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    # Only pre-game events can be bet on.
    if ((comp.get("status") or {}).get("type") or {}).get("state") not in (None, "pre"):
        return None

    lines = []
    for o in comp.get("odds") or []:
        book = (o.get("provider") or {}).get("name") or "Unknown book"
        home_ml = _side_price(o, "home", "close") or _parse_ml((o.get("homeTeamOdds") or {}).get("moneyLine"))
        away_ml = _side_price(o, "away", "close") or _parse_ml((o.get("awayTeamOdds") or {}).get("moneyLine"))
        if home_ml is not None or away_ml is not None:
            lines.append(BookLine(
                book=book, home_ml=home_ml, away_ml=away_ml,
                home_open=_side_price(o, "home", "open"), away_open=_side_price(o, "away", "open"),
            ))
        # Spread: both sides of one line. ESPN's home line is authoritative.
        ps = "pointSpread"
        sp_line = _parse_line((((o.get(ps) or {}).get("home") or {}).get("close") or {}).get("line"))
        sp_h, sp_a = _side_price(o, "home", "close", ps), _side_price(o, "away", "close", ps)
        if sp_line is not None and (sp_h is not None or sp_a is not None):
            lines.append(BookLine(
                book=book, home_ml=sp_h, away_ml=sp_a, market="spread", line=sp_line,
                home_open=_side_price(o, "home", "open", ps), away_open=_side_price(o, "away", "open", ps),
            ))
        # Total: "home" slot = Over, "away" slot = Under.
        tot_line = _parse_line((((o.get("total") or {}).get("over") or {}).get("close") or {}).get("line"))
        ov, un = _side_price(o, "over", "close", "total"), _side_price(o, "under", "close", "total")
        if tot_line is not None and (ov is not None or un is not None):
            lines.append(BookLine(
                book=book, home_ml=ov, away_ml=un, market="total", line=tot_line,
                home_open=_side_price(o, "over", "open", "total"), away_open=_side_price(o, "under", "open", "total"),
            ))
    if not lines:
        return None

    def name(c):
        t = c.get("team") or {}
        return t.get("displayName") or t.get("shortDisplayName") or t.get("abbreviation") or "Unknown"

    return GameOdds(
        game_id=f"{league}:{event.get('id')}", league=league,
        home=name(home), away=name(away), start=start, lines=tuple(lines),
    )


class EspnProvider:
    name = "espn"

    async def fetch_games(self, chicago_today: date) -> list[GameOdds]:
        # ESPN buckets by US-Eastern day, so a late Chicago game can sit on the
        # next calendar date — fetch today and tomorrow, dedupe by id.
        days = [chicago_today, chicago_today + timedelta(days=1)]
        games: dict[str, GameOdds] = {}
        ok = 0
        errors: list[str] = []
        for league, (path, extra) in ESPN_LEAGUES.items():
            for d in days:
                params = {"dates": d.strftime("%Y%m%d"), "limit": "400", **extra}
                try:
                    r = await client.get(ESPN_URL.format(path=path), params=params)
                    r.raise_for_status()
                    events = r.json().get("events") or []
                except Exception as exc:  # noqa: BLE001
                    log.warning("ESPN %s %s failed: %s", league, d, exc)
                    errors.append(f"{league}: {type(exc).__name__}")
                    continue
                ok += 1
                for ev in events:
                    g = parse_espn_event(ev, league)
                    if g:
                        games[g.game_id] = g
        if ok == 0:
            raise ProviderError("ESPN unreachable (" + ", ".join(sorted(set(errors))) + ")")
        return list(games.values())


class MockProvider:
    """Fixture-backed provider. Start times are relative to 'now' so the
    fixtures stay 'today and upcoming' whenever it runs."""
    name = "mock"

    def __init__(self, now: datetime | None = None):
        self._now = now

    async def fetch_games(self, chicago_today: date) -> list[GameOdds]:
        from app.services.one_to_one_m.fixtures import build_fixtures
        return build_fixtures(self._now or datetime.now(timezone.utc))


def get_provider() -> OddsProvider:
    # ESPN needs no key (same source as Bett Stuff). ODDS_PROVIDER=mock forces fixtures.
    if os.getenv("ODDS_PROVIDER", "espn").strip().lower() == "mock":
        return MockProvider()
    return EspnProvider()
