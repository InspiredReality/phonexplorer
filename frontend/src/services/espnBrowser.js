// Browser-side fallback for the NFL schedule.
//
// The backend normally fetches each week from ESPN itself. ESPN answers 403
// to requests from the backend's hosting network, so when the backend can't
// get a week (it errors, or only has a stale cached copy) the browser asks
// ESPN directly — ESPN allows cross-origin reads — and hands the data to the
// backend's /ingest endpoint, which parses and caches it exactly as if it had
// fetched it itself.
import api from './api';

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';

async function espnJson(path, params) {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const res = await fetch(`${ESPN_BASE}/${path}?${qs}`);
  if (!res.ok) throw new Error(`ESPN ${path} returned HTTP ${res.status}`);
  return res.json();
}

export async function fetchWeekViaBrowser(week, season) {
  const scoreboard = await espnJson('scoreboard', { week, seasontype: 2, dates: season });
  const path = `/api/nfl/schedule/${week}/ingest?season=${season}`;

  let { data } = await api.post(path, { scoreboard });

  // ESPN drops a game's spread/total from the scoreboard once it is final;
  // the per-event summary usually still has it.
  const missing = data.missing_odds || [];
  if (missing.length > 0) {
    const fetched = await Promise.allSettled(
      missing.map(async (id) => [id, await espnJson('summary', { event: id })])
    );
    const summaries = {};
    for (const r of fetched) if (r.status === 'fulfilled') summaries[r.value[0]] = r.value[1];
    if (Object.keys(summaries).length > 0) {
      ({ data } = await api.post(path, { scoreboard, summaries }));
    }
  }
  return data.games || [];
}
