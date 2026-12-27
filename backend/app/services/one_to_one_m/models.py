from dataclasses import dataclass, field
from datetime import datetime

LEAGUES = ("NFL", "NCAAF", "NBA", "NCAAB")
SIDES = ("home", "away")


@dataclass(frozen=True)
class BookLine:
    """One book's moneyline for a game. Any price may be None if not posted."""
    book: str
    home_ml: int | None
    away_ml: int | None
    home_open: int | None = None
    away_open: int | None = None


@dataclass(frozen=True)
class GameOdds:
    game_id: str
    league: str
    home: str
    away: str
    start: datetime  # timezone-aware
    lines: tuple[BookLine, ...] = field(default_factory=tuple)


@dataclass
class Candidate:
    """A favorite side of a game after aggregation across books."""
    game_id: str
    league: str
    matchup: str
    favorite: str
    underdog: str
    start: datetime
    best_price: int            # least-negative favorite price across books
    best_book: str
    price_low: int             # most negative favorite price
    price_high: int            # least negative (== best_price)
    book_count: int            # books that quoted both sides (devig possible)
    prob: float                # median no-vig probability
    raw_prob: float            # implied prob of best price, vig included
    vig: float | None          # overround of the best book's market
    open_price: int | None     # best book's opening favorite price, if reported
