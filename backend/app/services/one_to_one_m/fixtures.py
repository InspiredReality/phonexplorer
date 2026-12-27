"""Mock odds for all four leagues. Covers in-range, boundary, out-of-range,
multi-book, one-sided, and underdog-listed-first cases."""
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from app.services.one_to_one_m.models import BookLine, GameOdds


def build_fixtures(now: datetime) -> list[GameOdds]:
    # Spread upcoming games across what's left of today (Chicago) so they are
    # always "today and not started" whatever time this runs; negative = started.
    chi = now.astimezone(ZoneInfo("America/Chicago"))
    midnight = datetime.combine(chi.date() + timedelta(days=1), time(0), tzinfo=chi.tzinfo)
    left = max((midnight - chi) - timedelta(seconds=30), timedelta(seconds=1))
    t = lambda h: now - timedelta(hours=1) if h < 0 else now + left * (h / 10) + timedelta(seconds=1)  # noqa: E731
    B = BookLine
    return [
        GameOdds("NFL:m1", "NFL", "Kansas City Chiefs", "Las Vegas Raiders", t(2), (
            B("DraftKings", -1000, 650, -800, 520), B("FanDuel", -1100, 700), B("BetMGM", -1000, 640),
        )),
        GameOdds("NBA:m2", "NBA", "Denver Nuggets", "Charlotte Hornets", t(3), (
            B("DraftKings", 700, -900), B("FanDuel", 650, -850), B("BetMGM", 640, -900),
        )),
        GameOdds("NCAAF:m3", "NCAAF", "Georgia Bulldogs", "Akron Zips", t(4), (
            B("DraftKings", -1200, 800), B("FanDuel", -1200, 700),
        )),
        GameOdds("NCAAB:m4", "NCAAB", "Houston Cougars", "Prairie View A&M", t(1), (
            B("DraftKings", -800, 560),
        )),
        # boundary: -799 and -1201 must be excluded
        GameOdds("NBA:m5", "NBA", "Boston Celtics", "Utah Jazz", t(5), (B("DraftKings", -799, 560),)),
        GameOdds("NFL:m6", "NFL", "Buffalo Bills", "Houston Texans", t(6), (B("DraftKings", -1201, 800),)),
        # one-sided market: devig impossible -> excluded
        GameOdds("NCAAB:m7", "NCAAB", "Duke Blue Devils", "Wagner Seahawks", t(7), (B("DraftKings", -1000, None),)),
        # already started -> excluded
        GameOdds("NBA:m8", "NBA", "Milwaukee Bucks", "Detroit Pistons", t(-1), (B("DraftKings", -900, 600),)),
        # spread & total at heavy juice (alt-line style) plus normal -110 ones that must not qualify
        GameOdds("NBA:m10", "NBA", "Dallas Mavericks", "Sacramento Kings", t(9), (
            B("DraftKings", -1000, 650, market="spread", line=-7.5),
            B("DraftKings", -900, 600, market="total", line=221.5),
            B("DraftKings", -110, -110),
        )),
        # pick'em -> not a heavy favorite
        GameOdds("NFL:m9", "NFL", "A", "B", t(8), (B("DraftKings", -110, -110),)),
    ]
