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
        const points = removeTransientDips(byTeam.get(name).sort((a, b) => a.timeMs - b.timeMs));
        return { name, points, finalPts: points[points.length - 1]?.fantasyPts ?? 0 };
      });
      return { matchupId, teams };
    });
    return { week, matchups };
  });
}

// The scoreboard API occasionally returns one bad reading: every team drops
// well below its previous score and the very next snapshots are back to where
// they were (e.g. 2026-09-21 04:13, week 2). A point that is below the running
// high but gets back to at least that high within a few snapshots is that
// kind of blip, so it's held at the earlier score. A drop that sticks (a real
// stat correction) is left alone.
const GLITCH_LOOKAHEAD = 3;

function removeTransientDips(points) {
  let high = -Infinity;
  return points.map((point, i) => {
    if (point.fantasyPts >= high) {
      high = point.fantasyPts;
      return point;
    }
    const recovers = points.slice(i + 1, i + 1 + GLITCH_LOOKAHEAD).some((p) => p.fantasyPts >= high);
    return recovers ? { ...point, fantasyPts: high } : point;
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

// Game-window layout for a matchup chart: always five equal sections, so every
// week's chart is laid out identically no matter how much data it has.
//   TNF    Thursday
//   Sun 1  Sunday before 3pm   (1pm ET games)
//   Sun 4  Sunday 3pm - 7pm    (4pm ET games)
//   SNF    Sunday from 7pm
//   MNF    Monday
// The snapshot timestamps are the scraper host's wall-clock time (Central,
// stored without a zone — scoring surges at 7pm Thu/Mon and noon Sun), so the
// windows below are in that clock.
//
// Within a section, a snapshot only becomes an event if either team's score
// differs from the previous one; each team's score is its latest value up to
// then, so an off-window correction still shows up at the next window. A
// section with no data carries the previous score across, flat.
export const GAME_ZONES = ['TNF', 'Sun 1', 'Sun 4', 'SNF', 'MNF'].map((label, i) => ({
  label,
  start: i * 0.2,
  width: 0.2,
}));

function zoneIndexFor(timeMs) {
  const d = new Date(timeMs);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  if (day === 4) return 0;
  if (day === 0) return hour < 15 ? 1 : hour < 19 ? 2 : 3;
  if (day === 1) return 4;
  return -1;
}

export function buildGameZones(teams) {
  const times = [...new Set(teams.flatMap((t) => t.points.map((p) => p.timeMs)))].sort((a, b) => a - b);
  const cursors = teams.map(() => 0);
  const current = teams.map(() => 0);
  const zones = GAME_ZONES.map((zone) => ({ ...zone, startPts: null, events: [] }));

  for (const timeMs of times) {
    const zone = zones[zoneIndexFor(timeMs)];
    if (zone && zone.startPts === null) zone.startPts = [...current];
    teams.forEach((team, i) => {
      while (cursors[i] < team.points.length && team.points[cursors[i]].timeMs <= timeMs) {
        current[i] = team.points[cursors[i]].fantasyPts;
        cursors[i] += 1;
      }
    });
    if (!zone) continue;
    const prev = zone.events.length ? zone.events[zone.events.length - 1].pts : zone.startPts;
    if (prev.every((v, i) => v === current[i])) continue;
    zone.events.push({ timeMs, pts: [...current] });
  }

  // Zones with no snapshots at all carry the previous zone's final scores.
  let carried = teams.map(() => 0);
  for (const zone of zones) {
    if (zone.startPts === null) zone.startPts = [...carried];
    carried = zone.events.length ? zone.events[zone.events.length - 1].pts : zone.startPts;
  }
  return zones;
}

// Fallback HS / LS from the matchup snapshots, for weeks with no Yahoo totals
// yet. Only weeks the snapshots cover end to end count: a later week's
// snapshots began after this one's last, the last snapshot is within
// MAX_GAP_TO_WEEK_END_MS of the week's end (the scraper sometimes stopped
// early, and a mid-week score is not the final one), all ten teams have a score
// and none is 0. Never used for funders — those need real finals.
const MAX_GAP_TO_WEEK_END_MS = 6 * 3600000;

export function summarizeSnapshots(weeks, weekOneStart) {
  const startMs = Date.parse(`${weekOneStart}T00:00:00Z`);
  const firstTs = new Map();
  const lastTs = new Map();
  for (const { week, matchups } of weeks) {
    let first = Infinity;
    let last = -Infinity;
    for (const matchup of matchups) {
      for (const team of matchup.teams) {
        if (!team.points.length) continue;
        first = Math.min(first, team.points[0].timeMs);
        last = Math.max(last, team.points[team.points.length - 1].timeMs);
      }
    }
    firstTs.set(week, first);
    lastTs.set(week, last);
  }

  const summaries = new Map();
  for (const { week, matchups } of weeks) {
    const scores = matchups.flatMap((m) => m.teams.map((t) => ({ name: t.name, pts: t.finalPts })));
    const over = firstTs.has(week + 1) && firstTs.get(week + 1) > lastTs.get(week);
    const reachesEnd = lastTs.get(week) >= startMs + week * 7 * 86400000 - MAX_GAP_TO_WEEK_END_MS;
    if (!(over && reachesEnd && scores.length === 10 && scores.every((s) => s.pts > 0))) continue;
    const low = Math.min(...scores.map((s) => s.pts));
    const high = Math.max(...scores.map((s) => s.pts));
    summaries.set(week, {
      usable: true,
      lowNames: scores.filter((s) => s.pts === low).map((s) => s.name),
      highNames: scores.filter((s) => s.pts === high).map((s) => s.name),
    });
  }
  return summaries;
}
