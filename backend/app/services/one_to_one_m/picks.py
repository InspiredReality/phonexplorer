"""Pipeline (moneyline, spread and total markets): GameOdds -> filter -> aggregate across books -> rank -> rationale."""
import math
from datetime import datetime, timezone
from statistics import median
from zoneinfo import ZoneInfo

from app.services.one_to_one_m.models import LEAGUES, MARKETS, Candidate, GameOdds
from app.services.one_to_one_m.odds_math import devig, implied_prob, overround
from app.services.one_to_one_m.rationale import build_rationale

CHICAGO = ZoneInfo("America/Chicago")
MIN_PRICE = -1200  # inclusive (most negative)
MAX_PRICE = -800   # inclusive (least negative)


def in_price_range(price: int) -> bool:
    """Favorite price qualifies when -1200 <= price <= -800."""
    return MIN_PRICE <= price <= MAX_PRICE


def is_today_and_unstarted(start: datetime, now: datetime) -> bool:
    """Starts today (America/Chicago) and has not started yet."""
    if start <= now:
        return False
    return start.astimezone(CHICAGO).date() == now.astimezone(CHICAGO).date()


def _labels(game: GameOdds, market: str, line: float | None) -> tuple[str, str]:
    """(home-slot label, away-slot label) for a market."""
    if market == "spread" and line is not None:
        return f"{game.home} {line:+g}", f"{game.away} {-line:+g}"
    if market == "total" and line is not None:
        return f"Over {line:g}", f"Under {line:g}"
    return f"{game.home} ML", f"{game.away} ML"


def _aggregate_group(game: GameOdds, market: str, line: float | None, lines) -> Candidate | None:
    """One market/line across books. Only books quoting BOTH sides count (the
    vig can't be removed otherwise); the favorite is the side most of them favor."""
    usable = [b for b in lines if b.home_ml is not None and b.away_ml is not None and b.home_ml != b.away_ml]
    if not usable:
        return None
    home_votes = sum(1 for b in usable if b.home_ml < b.away_ml)
    away_votes = len(usable) - home_votes
    if home_votes == away_votes:
        return None
    fav_side = "home" if home_votes > away_votes else "away"

    rows = []  # (book, fav_ml, opp_ml, fav_open, no_vig)
    for b in usable:
        fav_ml, opp_ml = (b.home_ml, b.away_ml) if fav_side == "home" else (b.away_ml, b.home_ml)
        if fav_ml >= opp_ml:  # this book disagrees about the favorite
            continue
        fav_open = b.home_open if fav_side == "home" else b.away_open
        rows.append((b.book, fav_ml, opp_ml, fav_open, devig(fav_ml, opp_ml)))
    if not rows or any(r[4] is None for r in rows):
        return None

    best = max(rows, key=lambda r: r[1])
    prices = [r[1] for r in rows]
    home_lbl, away_lbl = _labels(game, market, line)
    fav_name, dog_name = (home_lbl, away_lbl) if fav_side == "home" else (away_lbl, home_lbl)
    return Candidate(
        game_id=game.game_id, league=game.league, market=market,
        matchup=f"{game.away} @ {game.home}",
        favorite=fav_name, underdog=dog_name, line=line, start=game.start,
        best_price=best[1], best_book=best[0],
        price_low=min(prices), price_high=max(prices),
        book_count=len(rows),
        prob=median(r[4] for r in rows),
        raw_prob=implied_prob(best[1]),
        vig=overround(best[1], best[2]),
        open_price=best[3],
    )


def aggregate_game(game: GameOdds) -> list[Candidate]:
    """All candidates for a game: one per (market, line) — books are only
    combined when they quote the same market and the same line."""
    groups: dict[tuple, list] = {}
    for b in game.lines:
        groups.setdefault((b.market, b.line), []).append(b)
    out = []
    for (market, line), lines in groups.items():
        if market not in MARKETS:
            continue
        c = _aggregate_group(game, market, line, lines)
        if c:
            out.append(c)
    return out


def select_candidates(games: list[GameOdds], now: datetime) -> list[Candidate]:
    out = []
    for g in games:
        if g.league not in LEAGUES or not is_today_and_unstarted(g.start, now):
            continue
        out.extend(c for c in aggregate_game(g) if in_price_range(c.best_price))
    return out


def rank(cands: list[Candidate]) -> list[Candidate]:
    """Probability desc; ties: more books, then earlier start."""
    return sorted(cands, key=lambda c: (-c.prob, -c.book_count, c.start))


def _tied(a: Candidate, b: Candidate) -> bool:
    return math.isclose(a.prob, b.prob, rel_tol=0, abs_tol=1e-12)


def build_picks(games: list[GameOdds], now: datetime | None = None) -> list[dict]:
    now = now or datetime.now(timezone.utc)
    ranked = rank(select_candidates(games, now))
    picks = []
    for i, c in enumerate(ranked):
        above = ranked[i - 1] if i > 0 else None
        below = ranked[i + 1] if i + 1 < len(ranked) else None
        picks.append({
            "rank": i + 1,
            "pick_id": f"{c.game_id}:{c.market}:{c.line if c.line is not None else ''}:{c.favorite}",
            "game_id": c.game_id,
            "league": c.league,
            "market": c.market,
            "line": c.line,
            "matchup": c.matchup,
            "favorite": c.favorite,
            "underdog": c.underdog,
            "start_time": c.start.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
            "best_price": c.best_price,
            "best_book": c.best_book,
            "win_probability": round(c.prob, 4),
            "book_count": c.book_count,
            "price_range": [c.price_low, c.price_high],
            "rationale": build_rationale(c, i + 1, above, below, tied_above=bool(above and _tied(above, c)),
                                         tied_below=bool(below and _tied(below, c))),
        })
    return picks
