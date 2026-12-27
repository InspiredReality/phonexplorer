"""American-odds math. Pure functions, no I/O."""


def implied_prob(american: float) -> float:
    """Raw implied probability (includes the book's vig).

    o < 0: |o| / (|o| + 100);  o > 0: 100 / (o + 100).
    """
    if american == 0:
        raise ValueError("American odds cannot be 0")
    if american < 0:
        return abs(american) / (abs(american) + 100.0)
    return 100.0 / (american + 100.0)


def devig(fav_odds: float, opp_odds: float | None) -> float | None:
    """No-vig probability of the favorite: normalise both sides to sum to 1.

    Returns None when the opposing price is missing — the vig cannot be removed
    without it, and we never fall back to the raw (vigged) number.
    """
    if opp_odds is None:
        return None
    p_fav = implied_prob(fav_odds)
    p_opp = implied_prob(opp_odds)
    return p_fav / (p_fav + p_opp)


def overround(fav_odds: float, opp_odds: float) -> float:
    """Total implied probability minus 1 (the vig), e.g. 0.04 = 4%."""
    return implied_prob(fav_odds) + implied_prob(opp_odds) - 1.0
