// Browser-side fetch of ESPN odds for 1to1M.
//
// ESPN answers 403 to the backend's hosting network, so (like the My Bets
// schedule) the browser asks ESPN directly and posts the scoreboards to the
// backend, which does all the odds math and returns the ranked picks.
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const LEAGUES = {
  NFL: ['football/nfl', {}],
  NCAAF: ['football/college-football', { groups: 80 }],
  NBA: ['basketball/nba', {}],
  NCAAB: ['basketball/mens-college-basketball', { groups: 50 }],
};

const ymd = (d) => {
  // Date parts in America/Chicago, as YYYYMMDD
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
  return parts.replaceAll('-', '');
};

// Drop bulky deep-link objects so the POST body stays small.
const strip = (v) => {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === 'link' || k === 'links' || k === 'logos' || k === 'logo') continue;
      out[k] = strip(val);
    }
    return out;
  }
  return v;
};

// Only the fields the backend parser reads.
const slim = (board) => ({
  events: (board.events || []).map((e) => ({
    id: e.id,
    date: e.date,
    competitions: (e.competitions || []).slice(0, 1).map((c) => ({
      status: { type: { state: c.status?.type?.state } },
      competitors: (c.competitors || []).map((t) => ({
        homeAway: t.homeAway,
        team: { displayName: t.team?.displayName, shortDisplayName: t.team?.shortDisplayName, abbreviation: t.team?.abbreviation },
      })),
      odds: strip(c.odds || []),
    })),
  })),
});

export async function fetchScoreboardsViaBrowser() {
  const now = new Date();
  const days = [ymd(now), ymd(new Date(now.getTime() + 24 * 3600 * 1000))];
  const scoreboards = {};
  let ok = 0;
  await Promise.all(
    Object.entries(LEAGUES).flatMap(([league, [path, extra]]) =>
      days.map(async (d) => {
        const qs = new URLSearchParams({ dates: d, limit: 400, ...extra });
        try {
          const res = await fetch(`${ESPN}/${path}/scoreboard?${qs}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          (scoreboards[league] ||= []).push(slim(await res.json()));
          ok += 1;
        } catch (e) {
          console.warn('ESPN fetch failed', league, d, e);
        }
      }),
    ),
  );
  if (ok === 0) throw new Error('could not reach ESPN from the browser either');
  return scoreboards;
}
