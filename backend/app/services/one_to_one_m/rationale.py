"""Rationale bullets. Built ONLY from Candidate fields: price, no-vig prob,
book count, price spread, vig, opening price. Never states a cause."""
from app.services.one_to_one_m.models import Candidate


def _pts(a: float, b: float) -> str:
    return f"{abs(a - b) * 100:.1f}"


def _fmt(p: int) -> str:
    return f"{p:+d}"


def _vs_above(c: Candidate, above: Candidate, rank: int, tied: bool) -> str:
    if tied:
        if above.book_count != c.book_count:
            why = f"it has {above.book_count} books vs {c.book_count}"
        else:
            why = "it starts earlier"
        return f"Tied with #{rank - 1} on probability; ranked lower because {why}"
    return f"{_pts(above.prob, c.prob)} pts lower than #{rank - 1} after vig removal"


def _vs_below(c: Candidate, below: Candidate, rank: int, tied: bool) -> str:
    if tied:
        if c.book_count != below.book_count:
            why = f"it has {c.book_count} books vs {below.book_count}"
        else:
            why = "it starts earlier"
        return f"Tied with #{rank + 1} on probability; ranked higher because {why}"
    return f"{_pts(c.prob, below.prob)} pts higher than #{rank + 1} after vig removal"


def build_rationale(c: Candidate, rank: int, above: Candidate | None, below: Candidate | None,
                    tied_above: bool = False, tied_below: bool = False) -> list[str]:
    """2-4 bullets, in priority order."""
    out: list[str] = []
    if above:
        out.append(_vs_above(c, above, rank, tied_above))
    if below:
        out.append(_vs_below(c, below, rank, tied_below))
    if not above and not below:
        out.append("Only qualifying pick today")

    n = c.book_count
    if n == 1:
        out.append(f"Only 1 book ({c.best_book}) quoted both sides; agreement across books is unknown")
    elif c.price_low == c.price_high:
        out.append(f"Priced consistently across {n} of {n} books ({_fmt(c.best_price)})")
    else:
        out.append(f"Prices range {_fmt(c.price_low)} to {_fmt(c.price_high)} across {n} books")

    if c.open_price is not None and c.open_price != c.best_price:
        out.append(f"{c.best_book} opened at {_fmt(c.open_price)}; now {_fmt(c.best_price)}")
    elif c.vig is not None:
        out.append(f"Best price implies {c.raw_prob * 100:.1f}% before vig removal; median no-vig is {c.prob * 100:.1f}%")
    return out[:4]
