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

// Per-week low/high summary, keyed by week number. A week only counts as
// `usable` (safe to hand out an L / HS badge or to derive the next week's
// funder from) when its numbers are final and complete:
//  - a later week's snapshots started after this week's last one (so it is
//    over, not still being scored), and
//  - the snapshots run to the end of the week (last one within
//    MAX_GAP_TO_WEEK_END_MS of it). The scraper sometimes stopped early, e.g.
//    before the Monday night games, and a score from then isn't the final one, and
//  - all ten teams have a score, none of them 0 (it also left zeros when it
//    missed a stretch).
// weekOneStart is the season's first day ('YYYY-MM-DD'); week N ends 7*N days after it.
// `lowNames` / `highNames` hold every team tied for the extreme.
const MAX_GAP_TO_WEEK_END_MS = 6 * 3600000;

export function summarizeWeeks(weeks, weekOneStart) {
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
    const weekEndMs = startMs + week * 7 * 86400000;
    const reachesEnd = lastTs.get(week) >= weekEndMs - MAX_GAP_TO_WEEK_END_MS;
    const usable = over && reachesEnd && scores.length === 10 && scores.every((s) => s.pts > 0);
    if (!usable) {
      summaries.set(week, { usable: false, lowNames: [], highNames: [] });
      continue;
    }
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
