// Loads and shapes the Yahoo matchup scoreboard snapshot CSV for the Chuggler
// Stats page: one row per (week, timestamp, matchup, team) snapshot of that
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
