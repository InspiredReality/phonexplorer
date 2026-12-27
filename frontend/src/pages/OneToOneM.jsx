import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchScoreboardsViaBrowser } from '../services/espnOdds';
import './OneToOneM.css';

const BASE = import.meta.env.VITE_API_URL ?? '';
const STALE_MS = 15 * 60 * 1000;
const LEAGUES = ['NFL', 'NCAAF', 'NBA', 'NCAAB'];
const MARKET_LABEL = { moneyline: 'Moneyline', spread: 'Spread', total: 'Total' };
const LEAGUE_LABEL = { NFL: 'NFL', NCAAF: 'NCAA FB', NBA: 'NBA', NCAAB: 'NCAA BB' };

async function fetchPicks() {
  const res = await fetch(`${BASE}/api/1to1m/picks`);
  if (res.status === 404) {
    throw new Error('the server has no 1to1M API yet (the backend needs to be deployed with this branch)');
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).detail || ''; } catch { /* not JSON */ }
    throw new Error(detail || `Request failed (${res.status})`);
  }
  return res.json();
}

// The backend can't reach ESPN from its host (HTTP 403), so on any failure the
// browser fetches ESPN itself and has the backend do the math on it.
async function fetchPicksWithFallback() {
  try {
    return await fetchPicks();
  } catch (serverErr) {
    try {
      const scoreboards = await fetchScoreboardsViaBrowser();
      const res = await fetch(`${BASE}/api/1to1m/picks/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scoreboards }),
      });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res.json();
    } catch (browserErr) {
      console.error('Browser ESPN fallback failed', browserErr);
      throw serverErr;
    }
  }
}

const fmtPrice = (p) => (p > 0 ? `+${p}` : `${p}`);
const fmtTime = (iso) =>
  new Date(iso).toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago', timeZoneName: 'short',
  });

function PickCard({ pick }) {
  return (
    <li className="otm-card">
      <div className="otm-card-top">
        <span className="otm-rank">#{pick.rank}</span>
        <span className="otm-league">{LEAGUE_LABEL[pick.league] ?? pick.league}</span>
        <span className="otm-league">{MARKET_LABEL[pick.market] ?? pick.market}</span>
        <span className="otm-time">{fmtTime(pick.start_time)}</span>
      </div>
      <div className="otm-matchup">{pick.matchup}</div>
      <div className="otm-fav">Pick: <strong>{pick.favorite}</strong></div>
      <div className="otm-stats">
        <div>
          <div className="otm-stat-value">{(pick.win_probability * 100).toFixed(1)}%</div>
          <div className="otm-stat-label">market-implied win probability</div>
        </div>
        <div>
          <div className="otm-stat-value">{fmtPrice(pick.best_price)}</div>
          <div className="otm-stat-label">best price ({pick.best_book})</div>
        </div>
        <div>
          <div className="otm-stat-value">{pick.book_count}</div>
          <div className="otm-stat-label">{pick.book_count === 1 ? 'book' : 'books'}</div>
        </div>
      </div>
      <ul className="otm-why">
        {pick.rationale.map((r) => <li key={r}>{r}</li>)}
      </ul>
    </li>
  );
}

function OneToOneM() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [league, setLeague] = useState('ALL');
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchPicksWithFallback());
    } catch (e) {
      setError(e.message || 'Something went wrong');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const stale = data && (data.stale || now - new Date(data.fetched_at).getTime() > STALE_MS);

  // Filtering never reorders: we filter the already-ranked list, keeping the
  // global rank number on each card.
  const visible = useMemo(
    () => (data ? data.picks.filter((p) => league === 'ALL' || p.league === league) : []),
    [data, league],
  );

  return (
    <div className="otm-page">
      <header className="otm-header">
        <button className="otm-back" onClick={() => navigate('/')}>← back</button>
        <h1>1to1M</h1>
        <button className="otm-refresh" onClick={load} disabled={loading}>refresh</button>
      </header>

      <details className="otm-explainer">
        <summary>What does this number mean?</summary>
        <p>
          It is the <strong>market-implied win probability</strong>: the betting odds converted to
          a probability, with the books' built-in margin (the vig) removed, then the median across
          books. It reflects what the market thinks, not a guarantee and not an edge over the
          books. Only moneyline, spread and total (over/under) bets priced -800 to -1200 today are shown. For spreads and totals the number is the probability of that side winning the bet.
        </p>
      </details>

      <div className="otm-chips" role="group" aria-label="League filter">
        {['ALL', ...LEAGUES].map((l) => (
          <button
            key={l}
            className={`otm-chip${league === l ? ' otm-chip--on' : ''}`}
            onClick={() => setLeague(l)}
          >
            {l === 'ALL' ? 'All' : LEAGUE_LABEL[l]}
          </button>
        ))}
      </div>

      <main className="otm-main">
        {stale && (
          <div className="otm-banner otm-banner--stale" role="status">
            Data may be out of date (fetched {new Date(data.fetched_at).toLocaleTimeString()}).
            Tap refresh.
          </div>
        )}
        {loading && !data && <div className="otm-state otm-loading">Loading picks…</div>}
        {error && (
          <div className="otm-state otm-error" role="alert">
            <p>Couldn't load picks: {error}</p>
            <button className="otm-refresh" onClick={load}>Try again</button>
          </div>
        )}
        {!error && data && visible.length === 0 && (
          <div className="otm-state otm-empty">No picks match today</div>
        )}
        {!error && visible.length > 0 && (
          <ol className="otm-list">
            {visible.map((p) => <PickCard key={p.pick_id} pick={p} />)}
          </ol>
        )}
      </main>

      <footer className="otm-footer">
        Probabilities are market-implied and not guaranteed. No pick is an assurance of any
        outcome. Gamble responsibly. 21+. If you or someone you know has a problem, call 1-800-GAMBLER.
      </footer>
    </div>
  );
}

export default OneToOneM;
