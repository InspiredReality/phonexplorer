// Loads and shapes the Yahoo matchup scoreboard snapshot CSV for the Stats
// page: one row per (week, timestamp, matchup, team) snapshot of that
// matchup's running Fantasy Pts, taken repeatedly over the course of the week.
const CSV_URL = '/data/matchup_scoreboard_snapshot.csv';

// A team was renamed mid-season in the source data; both strings mean the
// same team, so charts should show one name for it.
const TEAM_NAME_ALIASES = {
  'OBtoshi Nakamoto $126280': 'O₿toshi Nakamoto',
};

function canonicalTeamName(name) {
  return TEAM_NAME_ALIASES[name] || name;
}

function parseCsv(text) {
  const lines = text.split('\n');
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const [week, timestamp, matchup, team, winProb, fantasyPts, projectedPts] = line.split(',');
    rows.push({
      week: Number(week),
      timeMs: Date.parse(`${timestamp}Z`.replace(' ', 'T')),
      matchup: Number(matchup),
      team: canonicalTeamName(team),
      winProb: Number(winProb),
      fantasyPts: Number(fantasyPts),
      projectedPts: Number(projectedPts),
    });
  }
  return rows;
}

// Groups into: weeks (descending) -> matchups (in order) -> two team series,
// each a chronological list of { timeMs, fantasyPts } points.
function groupRows(rows) {
  const byWeek = new Map();
  for (const row of rows) {
    if (!byWeek.has(row.week)) byWeek.set(row.week, new Map());
    const byMatchup = byWeek.get(row.week);
    if (!byMatchup.has(row.matchup)) byMatchup.set(row.matchup, new Map());
    const byTeam = byMatchup.get(row.matchup);
    if (!byTeam.has(row.team)) byTeam.set(row.team, []);
    byTeam.get(row.team).push({ timeMs: row.timeMs, fantasyPts: row.fantasyPts });
  }

  const weeks = [...byWeek.keys()].sort((a, b) => b - a);
  return weeks.map((week) => {
    const byMatchup = byWeek.get(week);
    const matchupIds = [...byMatchup.keys()].sort((a, b) => a - b);
    const matchups = matchupIds.map((matchupId) => {
      const byTeam = byMatchup.get(matchupId);
      const teams = [...byTeam.keys()].map((name) => {
        const points = byTeam.get(name).sort((a, b) => a.timeMs - b.timeMs);
        return { name, points, finalPts: points[points.length - 1]?.fantasyPts ?? 0 };
      });
      return { matchupId, teams };
    });
    return { week, matchups };
  });
}

let cachedPromise = null;

export function loadStatsWeeks() {
  if (!cachedPromise) {
    cachedPromise = fetch(CSV_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load stats data (${res.status})`);
        return res.text();
      })
      .then((text) => groupRows(parseCsv(text)));
  }
  return cachedPromise;
}

// End-of-week totals, straight from Yahoo. historic_weekly_winners.csv is
// written by scratch-bets' `python yahoo_weekly.py -f weekly` (columns: Week,
// Matchup, Team, Score, Projected Score, Win, High Score) and copied into
// public/data/. The snapshot CSV above is for charting only — its last point
// for a week can be stale (the scraper has stopped early, or recorded zeros).
const FINALS_CSV_URL = '/data/historic_weekly_winners.csv';

function parseFinalsCsv(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // A missing file can come back as the app's index.html; treat it as "no data".
  if (!lines.length || !lines[0].startsWith('Week,')) return new Map();
  const header = lines[0].split(',');
  const col = (name) => header.indexOf(name);
  const [iWeek, iTeam, iScore] = [col('Week'), col('Team'), col('Score')];
  if (iWeek < 0 || iTeam < 0 || iScore < 0) return new Map();

  const finals = new Map(); // week -> Map(team name -> final pts)
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const week = Number(cells[iWeek]);
    const score = Number(cells[iScore]);
    if (!week || Number.isNaN(score)) continue;
    if (!finals.has(week)) finals.set(week, new Map());
    finals.get(week).set(canonicalTeamName(cells[iTeam]), score);
  }
  return finals;
}

let cachedFinals = null;

// Resolves to Map(week -> Map(team name -> final pts)); empty if the file
// isn't there yet, so the pages simply fall back to "no final scores".
export function loadFinalScores() {
  if (!cachedFinals) {
    cachedFinals = fetch(FINALS_CSV_URL)
      .then((res) => (res.ok ? res.text() : ''))
      .then(parseFinalsCsv)
      .catch(() => new Map());
  }
  return cachedFinals;
}

// Per-week low/high from final scores, keyed by week number. A week only counts
// as `usable` once all ten teams have a final score. `lowNames` / `highNames`
// hold every team tied for the extreme.
export function summarizeFinals(finals) {
  const summaries = new Map();
  for (const [week, scores] of finals) {
    if (scores.size !== 10) {
      summaries.set(week, { usable: false, lowNames: [], highNames: [] });
      continue;
    }
    const values = [...scores.values()];
    const low = Math.min(...values);
    const high = Math.max(...values);
    summaries.set(week, {
      usable: true,
      lowNames: [...scores].filter(([, pts]) => pts === low).map(([name]) => name),
      highNames: [...scores].filter(([, pts]) => pts === high).map(([name]) => name),
    });
  }
  return summaries;
}

// Game-day events for a matchup chart. The timestamps are the scraper host's
// wall-clock time (stored without a zone), so weekday/time are read as stored.
// Only Thursday, Sunday and Monday snapshots are kept, and a snapshot becomes
// an event only if either team's score differs from the previous event (the
// first kept snapshot always is, as the starting point). Scores at each event
// are each team's latest value up to then, so an off-day correction still
// shows up at the next game day. The chart spaces events evenly instead of by
// clock time, so quiet stretches take no room.
const GAME_DAYS = new Set([4, 0, 1]); // Thu, Sun, Mon (Date#getUTCDay)

export function buildGameEvents(teams) {
  const times = [...new Set(teams.flatMap((t) => t.points.map((p) => p.timeMs)))].sort((a, b) => a - b);
  const cursors = teams.map(() => 0);
  const current = teams.map(() => 0);
  const events = [];
  for (const timeMs of times) {
    teams.forEach((team, i) => {
      while (cursors[i] < team.points.length && team.points[cursors[i]].timeMs <= timeMs) {
        current[i] = team.points[cursors[i]].fantasyPts;
        cursors[i] += 1;
      }
    });
    if (!GAME_DAYS.has(new Date(timeMs).getUTCDay())) continue;
    const last = events[events.length - 1];
    if (last && last.pts.every((v, i) => v === current[i])) continue;
    events.push({ timeMs, pts: [...current] });
  }
  return events;
}
