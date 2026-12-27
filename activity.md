# activity.md — 1to1M build log

Naming: the PRD calls the feature "Pick-n-Dough"; per the owner it is named **1to1M** here
(route `/1to1m`, API `/api/1to1m/picks`, branch `1to1M`, linked from the Home page).

## Repo conventions (read from the code, not assumed)
- Monorepo: `frontend/` (React 19 + Vite 5, react-router-dom 7, plain per-page CSS files, MUI/zustand present), `backend/` (FastAPI, pydantic-settings, httpx, SQLAlchemy/asyncpg).
- Frontend routing: `frontend/src/App.jsx` (`<Route path=... />`); pages in `frontend/src/pages/<Name>.jsx` + `<Name>.css`. Home nav = buttons in `pages/Home.jsx` styled in `Home.css`.
- API client: `fetch(`${import.meta.env.VITE_API_URL ?? ''}/api/...`)` (`src/api.js`); Vite dev proxies `/api` to :8000; `vercel.json` rewrites `/api/*` to the Railway backend.
- Backend: `backend/app/main.py` registers routers from `app/routers/*.py` (`APIRouter(prefix="/api/...")`); shared httpx client `app/services/http_client.py`; settings in `app/config.py`; CORS allows `ALLOWED_ORIGINS_RAW` + any `*.vercel.app`.
- Odds source used by Bett Stuff / My Bets: ESPN `site.api.espn.com/apis/site/v2/sports/.../scoreboard` (no key) — 1to1M uses the same API.
- Env: backend/.env.example documents vars. Deploy: Railway runs `uvicorn app.main:app`.
- Existing tests: **none**. Existing lint config: **none**. Frontend scripts: `dev`, `start`, `build`, `preview` only.

## Commands
- Backend tests (new): `cd backend && pip install -r requirements-dev.txt && python -m pytest -q`
- Frontend build: `cd frontend && npm install && npm run build`
- Lint: the repo defines no lint command; nothing to run.

## Decisions / deviations from PRD
- Odds provider: ESPN (same as Bett Stuff) instead of a keyed provider, per owner instruction. `ODDS_API_KEY` is therefore unused; `ODDS_PROVIDER=mock` switches to fixtures (used in tests). ESPN is the default (the PRD's "mock when no key" does not apply as no key exists).
- ESPN usually returns one book per game, so `book_count` is often 1 and the rationale says agreement across books is unknown. Multi-book median is implemented and tested.
- The "-800..-1200" filter applies to the best (least negative) favorite price across books that quote both sides.
- Books quoting only one side are excluded (vig cannot be removed).
- Line movement uses ESPN's open vs close price of the best book.
- Cache: raw provider games in memory for 5 min; picks recomputed per request; stale flag at >15 min; on provider failure with a cache the cached data is served (flagged stale), with no cache the API returns 502.
- No DB, no migrations. Existing files touched only to register: `main.py` (router), `App.jsx` (route), `Home.jsx`/`Home.css` (nav button), `backend/requirements.txt` (+tzdata), `backend/.env.example`.
- Browser-side ESPN fallback (used by My Bets when Railway gets 403) is not implemented for 1to1M.

## Task log (all verified; see 1to1m.md `passes`)
1. Inspect repo — done (above).
2. Branch + env example — branch `1to1M` (already existed, based on main); `.env.example` updated, no secrets.
3. Provider + mock + fixtures — `app/services/one_to_one_m/{providers,fixtures}.py`; leagues NFL/NCAAF/NBA/NCAAB mapped; tests pass.
4-8. Odds math, filter (boundaries -799/-800/-1200/-1201), aggregation, ranking+ties, rationale — `odds_math.py`, `picks.py`, `rationale.py`; 28 pytest tests pass.
9. Router — `app/routers/one_to_one_m.py` (JSON shape in module docstring); error/stale tested.
10-13. Page, states, chips, footer — `frontend/src/pages/OneToOneM.{jsx,css}`; phone-width (390px) screenshots checked for loaded, loading, empty, error, stale; league filter keeps global rank numbers; footer is sticky so visible on mobile.
14. Integration test with mock provider through the HTTP route — `test_api_mock_order_and_range`.
15. Regression — no existing tests exist; `git diff main` reviewed: only registration edits to existing files.

## Update: spread/total markets, "Not Found" report
- User saw "Couldn't load picks: Not Found" on the Vercel page. Cause verified: `GET https://phonexplorer-production.up.railway.app/api/1to1m/picks` returns 404 (while `/health` is 200) — Railway is still running code without the new router. Vercel rewrites `/api/*` to that Railway app. Fix = deploy the backend from this branch (or merge). The page now shows an explicit message for 404.
- Per owner request the -800..-1200 filter now applies to moneyline, spread and total (over/under) prices, ranked together; books are combined only when quoting the same market and line. ESPN only exposes each book's main spread/total at about -110, so those markets will rarely (if ever) qualify with live ESPN data; fixtures cover them in tests.

## Update: browser-side ESPN fallback
- After Railway deployed, the page showed "ESPN unreachable (HTTPStatusError)": ESPN 403s the Railway host (same as My Bets). Fix mirrors `services/espnBrowser.js`: on any GET failure the page fetches the 4 leagues from ESPN in the browser (`frontend/src/services/espnOdds.js`, trimmed to ~150 KB) and POSTs them to the new `POST /api/1to1m/picks/ingest`, which runs the same odds math and returns the same JSON (provider `espn-browser`). Ingested data is not stored in the shared cache (so nobody can poison it).
- Verified in a browser at phone width with ESPN responses served from saved files (this sandbox's browser cannot reach ESPN): ingest returned 200 and a pick card rendered. Not verified against live ESPN from a real browser; do that on the deployed page.

## Vercel preview
Not available from this session (no push to the remote branch / no Vercel access). Push the branch to get a preview.
