import math
import re
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import one_to_one_m as router_mod
from app.services.one_to_one_m import providers
from app.services.one_to_one_m.fixtures import build_fixtures
from app.services.one_to_one_m.models import BookLine, GameOdds
from app.services.one_to_one_m.odds_math import devig, implied_prob, overround
from app.services.one_to_one_m.picks import (
    aggregate_game as _agg_all, build_picks, in_price_range, is_today_and_unstarted, rank, select_candidates,
)
from app.services.one_to_one_m.rationale import build_rationale

# Noon Chicago on a winter day => 18:00Z.
NOW = datetime(2026, 12, 27, 18, 0, tzinfo=timezone.utc)
B = BookLine


def aggregate_game(g):
    """Single-candidate view for moneyline-only games (None if no candidate)."""
    out = _agg_all(g)
    assert len(out) <= 1
    return out[0] if out else None


def game(gid, books, hours=3, league="NBA", home="H", away="A"):
    return GameOdds(gid, league, home, away, NOW + timedelta(hours=hours), tuple(books))


# ── odds math ──
def test_implied_prob_known_values():
    assert implied_prob(-100) == pytest.approx(0.5)
    assert implied_prob(-1000) == pytest.approx(1000 / 1100)
    assert implied_prob(+100) == pytest.approx(0.5)
    assert implied_prob(+650) == pytest.approx(100 / 750)
    with pytest.raises(ValueError):
        implied_prob(0)


def test_devig_known_values():
    # -1000/+650: 0.909091 / (0.909091 + 0.133333)
    assert devig(-1000, 650) == pytest.approx(0.87209, abs=1e-4)
    assert devig(-110, -110) == pytest.approx(0.5)
    assert overround(-110, -110) == pytest.approx(0.04762, abs=1e-4)


def test_devig_missing_opposing_side_is_none():
    assert devig(-1000, None) is None


def test_devig_sums_to_one():
    p = devig(-900, 600)
    q = devig(600, -900)
    assert p + q == pytest.approx(1.0)


# ── spread / total markets ──
def test_spread_and_total_candidates_and_labels():
    g = game("s", [
        B("DK", -1000, 650, market="spread", line=-7.5),
        B("DK", 600, -900, market="total", line=221.5),
    ], home="Home", away="Away")
    by = {c.market: c for c in _agg_all(g)}
    assert by["spread"].favorite == "Home -7.5" and by["spread"].underdog == "Away +7.5"
    assert by["total"].favorite == "Under 221.5" and by["total"].best_price == -900


def test_books_with_different_lines_are_not_combined():
    g = game("s", [
        B("DK", -1000, 650, market="spread", line=-7.5),
        B("FD", -1000, 650, market="spread", line=-8.5),
    ])
    assert sorted(c.line for c in _agg_all(g)) == [-8.5, -7.5]
    assert all(c.book_count == 1 for c in _agg_all(g))


def test_normal_juice_spread_total_do_not_qualify():
    g = game("s", [B("DK", -110, -110, market="spread", line=-3.5), B("DK", -115, -105, market="total", line=40.5)])
    assert select_candidates([g], NOW) == []


def test_spread_total_picks_ranked_with_moneyline():
    g = game("s", [B("DK", -1000, 650), B("DK", -900, 600, market="total", line=221.5)])
    p = build_picks([g], NOW)
    assert [x["market"] for x in p] == ["moneyline", "total"]
    assert len({x["pick_id"] for x in p}) == 2


# ── filter ──
@pytest.mark.parametrize("price,ok", [(-799, False), (-800, True), (-1000, True), (-1200, True), (-1201, False), (150, False)])
def test_price_boundaries(price, ok):
    assert in_price_range(price) is ok


def test_boundary_games_through_pipeline():
    games = [game(f"g{p}", [B("DK", p, 600)]) for p in (-799, -800, -1200, -1201)]
    ids = {c.game_id for c in select_candidates(games, NOW)}
    assert ids == {"g-800", "g-1200"}


def test_started_and_other_day_excluded():
    assert not is_today_and_unstarted(NOW - timedelta(minutes=1), NOW)
    assert not is_today_and_unstarted(NOW, NOW)
    assert is_today_and_unstarted(NOW + timedelta(hours=1), NOW)
    # 07:00Z next day = 01:00 Chicago next day
    assert not is_today_and_unstarted(datetime(2026, 12, 28, 7, 0, tzinfo=timezone.utc), NOW)
    # 05:30Z next day = 23:30 Chicago today
    assert is_today_and_unstarted(datetime(2026, 12, 28, 5, 30, tzinfo=timezone.utc), NOW)


def test_favorite_side_only_and_one_sided_excluded():
    away_fav = aggregate_game(game("a", [B("DK", 700, -900)], home="Home", away="Away"))
    assert away_fav.favorite == "Away ML" and away_fav.best_price == -900
    assert aggregate_game(game("b", [B("DK", -1000, None)])) is None


# ── aggregation ──
def test_aggregate_multi_book():
    c = aggregate_game(game("g", [B("DK", -1000, 650, -800, 500), B("FD", -1100, 700), B("MGM", -1000, 640)]))
    assert c.book_count == 3
    assert c.best_price == -1000 and c.best_book == "DK"
    assert (c.price_low, c.price_high) == (-1100, -1000)
    probs = sorted([devig(-1000, 650), devig(-1100, 700), devig(-1000, 640)])
    assert c.prob == pytest.approx(probs[1])  # median
    assert c.open_price == -800


def test_aggregate_ignores_book_missing_opposing_side():
    c = aggregate_game(game("g", [B("DK", -1000, 650), B("FD", -900, None)]))
    assert c.book_count == 1 and c.best_book == "DK"


def test_aggregate_even_count_median_and_disagreeing_book():
    c = aggregate_game(game("g", [B("a", -900, 600), B("b", -1000, 650), B("c", 400, -500)]))
    assert c.book_count == 2  # book c favors the other side, majority wins
    assert c.prob == pytest.approx((devig(-900, 600) + devig(-1000, 650)) / 2)


# ── ranking ──
def _cands(*specs):
    out = []
    for gid, books, hours in specs:
        c = aggregate_game(game(gid, books, hours))
        out.append(c)
    return out


def test_rank_by_probability_desc():
    a, b = _cands(("lo", [B("DK", -800, 560)], 2), ("hi", [B("DK", -1200, 700)], 3))
    assert [c.game_id for c in rank([a, b])] == ["hi", "lo"]


def test_rank_ties_books_then_start():
    one = [B("DK", -1000, 650)]
    two = [B("DK", -1000, 650), B("FD", -1000, 650)]
    x, y, z = _cands(("1book_early", one, 1), ("2books_late", two, 5), ("1book_late", one, 4))
    assert math.isclose(x.prob, y.prob)
    assert [c.game_id for c in rank([x, y, z])] == ["2books_late", "1book_early", "1book_late"]


# ── rationale ──
def _picks_for_rationale():
    games = [
        game("g1", [B("DK", -1200, 700), B("FD", -1200, 700), B("MGM", -1200, 700)], 2),
        game("g2", [B("DK", -1000, 650, -900, 500), B("FD", -1100, 700)], 3),
        game("g3", [B("DK", -800, 560)], 4),
    ]
    return build_picks(games, NOW)


def test_rationale_count_and_neighbors():
    p = _picks_for_rationale()
    assert [x["game_id"] for x in p] == ["g1", "g2", "g3"]
    for x in p:
        assert 2 <= len(x["rationale"]) <= 4
    assert "higher than #2" in p[0]["rationale"][0]
    assert "lower than #1" in p[1]["rationale"][0] and "higher than #3" in p[1]["rationale"][1]
    assert any("Priced consistently across 3 of 3" in r for r in p[0]["rationale"])
    assert any("opened at -900" in r for r in p[1]["rationale"])


def test_rationale_only_uses_present_data():
    p = _picks_for_rationale()
    last = p[2]["rationale"]  # single book, no open price
    text = " ".join(last).lower()
    assert "opened" not in text and "moved" not in text
    assert "unknown" in text  # says single-book agreement is unknown
    # no causal / outside-data claims anywhere
    banned = ["injur", "weather", "form", "because", "due to", "momentum", "trend", "sharp", "public"]
    for x in p:
        t = " ".join(x["rationale"]).lower()
        t = t.replace("ranked lower because", "").replace("ranked higher because", "")
        assert not any(b in t for b in banned), t


def test_rationale_numbers_come_from_input():
    games = [game("g1", [B("DK", -1000, 650)], 2)]
    x = build_picks(games, NOW)[0]
    allowed = {"1", "1000", "87.2", "90.9", "0"}
    c = aggregate_game(games[0])
    allowed |= {f"{c.raw_prob*100:.1f}", f"{c.prob*100:.1f}", "1000"}
    for r in x["rationale"]:
        for num in re.findall(r"\d+(?:\.\d+)?", r):
            assert num in allowed, (num, r)


def test_rationale_tie_explained():
    one = [B("DK", -1000, 650)]
    two = [B("DK", -1000, 650), B("FD", -1000, 650)]
    p = build_picks([game("a", one, 1), game("b", two, 2)], NOW)
    assert p[0]["game_id"] == "b"
    assert "Tied with #2" in p[0]["rationale"][0] and "2 books vs 1" in p[0]["rationale"][0]
    assert "Tied with #1" in p[1]["rationale"][0]


def test_rationale_only_pick():
    x = build_picks([game("a", [B("DK", -900, 600)])], NOW)[0]
    assert x["rationale"][0] == "Only qualifying pick today"


# ── ESPN parsing ──
ESPN_EVENT = {
    "id": "99", "date": "2026-12-27T20:30Z",
    "competitions": [{
        "status": {"type": {"state": "pre"}},
        "competitors": [
            {"homeAway": "home", "team": {"displayName": "Houston Rockets"}},
            {"homeAway": "away", "team": {"displayName": "Oklahoma City Thunder"}},
        ],
        "odds": [{
            "provider": {"name": "DraftKings"},
            "moneyline": {
                "home": {"close": {"odds": "+790"}, "open": {"odds": "+500"}},
                "away": {"close": {"odds": "-1300"}, "open": {"odds": "-800"}},
            },
        }],
    }],
}


def test_parse_espn_event():
    g = providers.parse_espn_event(ESPN_EVENT, "NBA")
    assert g.home == "Houston Rockets" and g.lines[0] == B("DraftKings", 790, -1300, 500, -800)
    assert g.start == datetime(2026, 12, 27, 20, 30, tzinfo=timezone.utc)


def test_parse_espn_skips_started_and_no_odds():
    import copy
    ev = copy.deepcopy(ESPN_EVENT)
    ev["competitions"][0]["status"]["type"]["state"] = "in"
    assert providers.parse_espn_event(ev, "NBA") is None
    ev = copy.deepcopy(ESPN_EVENT)
    ev["competitions"][0]["odds"] = []
    assert providers.parse_espn_event(ev, "NBA") is None


def test_parse_espn_spread_and_total():
    import copy
    ev = copy.deepcopy(ESPN_EVENT)
    ev["competitions"][0]["odds"][0]["pointSpread"] = {
        "home": {"close": {"line": "+17.5", "odds": "+650"}}, "away": {"close": {"line": "-17.5", "odds": "-1000"}}}
    ev["competitions"][0]["odds"][0]["total"] = {
        "over": {"close": {"line": "o217.5", "odds": "-115"}}, "under": {"close": {"line": "u217.5", "odds": "-105"}}}
    g = providers.parse_espn_event(ev, "NBA")
    by = {b.market: b for b in g.lines}
    assert (by["spread"].line, by["spread"].home_ml, by["spread"].away_ml) == (17.5, 650, -1000)
    assert (by["total"].line, by["total"].home_ml, by["total"].away_ml) == (217.5, -115, -105)


def test_league_mapping():
    assert set(providers.ESPN_LEAGUES) == {"NFL", "NCAAF", "NBA", "NCAAB"}


# ── integration: API with the mock provider ──
@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("ODDS_PROVIDER", "mock")
    router_mod.reset_cache()
    app = FastAPI()
    app.include_router(router_mod.router)
    yield TestClient(app)
    router_mod.reset_cache()


def test_api_mock_order_and_range(client):
    r = client.get("/api/1to1m/picks")
    assert r.status_code == 200
    body = r.json()
    assert body["provider"] == "mock" and body["stale"] is False
    picks = body["picks"]
    assert picks, "mock fixtures should yield picks"
    probs = [p["win_probability"] for p in picks]
    assert probs == sorted(probs, reverse=True)
    assert [p["rank"] for p in picks] == list(range(1, len(picks) + 1))
    for p in picks:
        assert -1200 <= p["best_price"] <= -800
        assert p["league"] in {"NFL", "NCAAF", "NBA", "NCAAB"}
        assert 2 <= len(p["rationale"]) <= 4
    ids = {p["game_id"] for p in picks}
    assert not ids & {"NBA:m5", "NFL:m6", "NCAAB:m7", "NBA:m8", "NFL:m9"}
    assert {p["market"] for p in picks if p["game_id"] == "NBA:m10"} == {"spread", "total"}


async def _async(v):
    return v


def test_api_provider_error_and_stale_cache(client, monkeypatch):
    async def boom(self, d):
        raise providers.ProviderError("down")
    monkeypatch.setattr(providers.MockProvider, "fetch_games", boom)
    assert client.get("/api/1to1m/picks").status_code == 502

    monkeypatch.setattr(providers.MockProvider, "fetch_games", lambda self, d: _async([]))
    assert client.get("/api/1to1m/picks").json()["picks"] == []  # empty state
    # provider fails after cache expires -> serve cache, flagged stale once >15min
    monkeypatch.setattr(providers.MockProvider, "fetch_games", boom)
    router_mod._cache["fetched"] -= 1000
    body = client.get("/api/1to1m/picks").json()
    assert body["stale"] is True and body["picks"] == []


def test_ingest_from_browser_payload(client):
    import copy
    ev = copy.deepcopy(ESPN_EVENT)
    start = datetime.now(timezone.utc).replace(hour=0, minute=0) + timedelta(hours=1)
    # a start time that is today (Chicago) and in the future may not exist late
    # in the day, so only assert structure + range filtering here.
    ev["date"] = (datetime.now(timezone.utc) + timedelta(seconds=30)).strftime("%Y-%m-%dT%H:%MZ")
    out = copy.deepcopy(ev); out["id"] = "100"
    out["competitions"][0]["odds"][0]["moneyline"]["away"]["close"]["odds"] = "-1300"  # out of range
    r = client.post("/api/1to1m/picks/ingest", json={"scoreboards": {"NBA": [{"events": [ev, out]}], "XXX": [{"events": [ev]}]}})
    assert r.status_code == 200
    body = r.json()
    assert body["provider"] == "espn-browser" and body["stale"] is False
    for p in body["picks"]:
        assert -1200 <= p["best_price"] <= -800
    assert not any(p["game_id"] == "NBA:100" for p in body["picks"])
