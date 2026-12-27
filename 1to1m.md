# 1to1M: PRD (new page in the phonexplorer repo)

## Purpose
A new page in the existing phonexplorer app that shows today's heavy-favorite moneyline picks, ranked by win probability, with a stated rationale for each rank.

## Stack and placement
- Frontend: React, deployed on Vercel. Add 1to1M as a new route/page at `/1to1m`, alongside the existing Bett Stuff page.
- Backend: FastAPI, deployed on Railway. Add 1to1M as a new router in the existing FastAPI app.
- Before writing code, inspect the repo and match its existing conventions: folder layout, routing, styling, API client, env var naming, how the frontend finds the backend URL, CORS setup, and test tooling. Record what you find in `activity.md`.
- Do not assume anything about the repo that you have not verified by reading it.
- Do not modify Bett Stuff or any other existing page, route, or database table. Only add new files, plus the minimum edits needed to register the new route/router/nav link.
- Work on a git branch named `1to1m`. Do not push to main.
- v1 needs no database. Do not add tables or migrations.

## Scope (fixed)
- Leagues: NFL, NCAA Football, NBA, NCAA Men's Basketball
- Market: moneyline only
- Odds filter: American odds from -800 to -1200 inclusive (favorite side only)
- Date: today in America/Chicago
- Output: qualifying picks sorted by win probability, highest first

## Out of scope (v1)
Accounts, bet placement, bankroll tracking, props/spreads/totals, push notifications, payments, storing results.

## Win probability
- Implied probability for American odds o < 0: p = |o| / (|o| + 100).
- Remove the vig using the opposing side's price in the same market: normalize p_fav and p_dog so they sum to 1.
- With multiple books, use the median no-vig probability across books. Show the book count.
- Label it in the UI as "market-implied win probability". It is not a guarantee and not an edge over the books.
- Any extra signals (injuries, form, etc.) are out of v1 unless a data source is integrated and configured.

## Rationale rules
- Generate rationale ONLY from fields present in the data: odds, no-vig probability, book count, spread of prices across books, line movement if available.
- Never state a cause that is not in the data. If something is unknown, omit it or say it is unknown.
- Each pick shows: rank, matchup, league, start time, best available price, no-vig probability, and 2-4 bullets explaining its rank relative to neighboring picks (e.g., "0.6 pts higher than #4 after vig removal", "priced consistently across 6 of 6 books").

## Open decisions
1. Odds data source and key (must cover all four leagues, moneyline, multiple books). Until a key is supplied, build against a mock provider and fixtures.
2. Refresh cadence and API quota.
3. Whether the page should be linked from the existing nav.

## Non-functional
- Mobile-first; the user mainly views on a phone.
- Footer on the page: responsible-gambling and no-guarantee wording, 21+.
- API keys only in env vars (`ODDS_API_KEY`), documented in `.env.example`, never committed.
- Provider responses cached server-side (in memory is fine); flag data older than 15 minutes as stale in the UI.
- Graceful empty state ("No picks match today") and error state.

## Done means
- `GET /api/1to1m/picks` (or the repo's equivalent path convention) returns only picks within -800..-1200 for the four leagues, sorted by probability desc, each with rationale.
- The `/1to1m` page renders the ranked list plus loading, empty, error, and stale states.
- Unit tests cover the odds filter boundaries, devig math, aggregation, ranking, and rationale generation. All pass.
- The repo's existing build, lint, and test commands exit 0, and existing tests still pass.
- A Vercel preview of the branch loads the page. If previews are not available from the session, say so in `activity.md`.

## Tasks
```json
[
  {"category":"setup","description":"Inspect the repo and record its conventions (frontend structure, routing, styling, API client, backend structure, env vars, CORS, test/lint/build commands) in activity.md","steps":["Read, do not guess","List the exact commands to run tests, lint, and build"],"passes":true},
  {"category":"setup","description":"Create branch 1to1m and add .env.example entry for ODDS_API_KEY following the repo's env convention","steps":["No secrets committed"],"passes":true},
  {"category":"data","description":"Odds provider client behind an interface, plus a mock provider and fixtures for all four leagues","steps":["Mock is the default when no key is set","Provider league keys mapped to NFL, NCAAF, NBA, NCAAB"],"passes":true},
  {"category":"logic","description":"Odds math: American odds to implied probability and no-vig normalization","steps":["Unit tests with known values","Handle a missing opposing side gracefully"],"passes":true},
  {"category":"logic","description":"Filter to favorites priced -800 to -1200 inclusive for today's date in America/Chicago","steps":["Boundary tests at -799, -800, -1200, -1201","Exclude games already started"],"passes":true},
  {"category":"logic","description":"Aggregate across books: median no-vig probability, best price, book count, price spread","steps":["Unit tests with multi-book fixtures"],"passes":true},
  {"category":"logic","description":"Rank by probability desc; tie-break by more books, then earlier start time","steps":["Test ties"],"passes":true},
  {"category":"logic","description":"Rationale generator using only available data fields","steps":["Test that no sentence references data absent from the input"],"passes":true},
  {"category":"api","description":"FastAPI router for picks with server-side caching and a stale-data flag, registered in the existing app","steps":["Error response when the provider fails","Document the JSON shape in the README or a docstring","Existing routes unaffected"],"passes":true},
  {"category":"frontend","description":"New /1to1m route and page: ranked cards with probability, price, matchup, start time, rationale bullets","steps":["Use the repo's existing styling approach","Check at phone width with a screenshot"],"passes":true},
  {"category":"frontend","description":"Loading, empty, error, and stale-data states","steps":["Verify each visually"],"passes":true},
  {"category":"frontend","description":"League filter chips and a short 'what does this number mean' explainer","steps":["Filtering must not change ranking order"],"passes":true},
  {"category":"compliance","description":"Footer with responsible-gambling and no-guarantee wording on the page","steps":["Visible without scrolling past content on mobile"],"passes":true},
  {"category":"testing","description":"End-to-end or integration test with the mock provider","steps":["Picks appear in correct order","Out-of-range odds never appear"],"passes":true},
  {"category":"regression","description":"Confirm Bett Stuff and other existing pages and tests are unchanged and passing","steps":["Run the full existing test suite","Review git diff for unintended edits"],"passes":true}
]
```
