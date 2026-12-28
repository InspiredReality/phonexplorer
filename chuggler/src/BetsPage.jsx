import { useEffect, useRef, useState } from 'react';
import api from './services/api';
import { useBasePath } from './basePath';
import { TEAMS, orderTeams } from './teams';
import './BetsPage.css';

const TRIPLE_TAP_MS = 600;

const WEEK_COUNT = 15;
const STORAGE_KEY = 'phonexplorer-bets-tracker-v2';
const SAVE_DEBOUNCE_MS = 500;

const WEEKS = Array.from({ length: WEEK_COUNT }, (_, i) => `week${i + 1}`);

// Week 1 runs Sep 8-14; every later week just shifts by 7 days from there.
const WEEK1_START_UTC = Date.UTC(2025, 8, 8);

function formatWeekRange(weekNum) {
  const start = new Date(WEEK1_START_UTC + (weekNum - 1) * 7 * 86400000);
  const end = new Date(start.getTime() + 6 * 86400000);
  const startMonth = start.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const endMonth = end.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const startDay = start.getUTCDate();
  const endDay = end.getUTCDate();
  return startMonth === endMonth
    ? `${startMonth} ${startDay} - ${endDay}`
    : `${startMonth} ${startDay} - ${endMonth} ${endDay}`;
}

const STATUS_CYCLE = ['pending', 'won', 'loss'];
const STATUS_CONFIG = {
  pending: { symbol: '?', label: 'Pending', className: 'bets-status--pending' },
  won: { symbol: '✅', label: 'Won', className: 'bets-status--won' },
  loss: { symbol: '✕', label: 'Loss', className: 'bets-status--loss' },
};

function loadLocalEntries() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function persistLocalEntries(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // e.g. private browsing / storage quota — used only as a local cache anyway
  }
}

// Older saved data stored just the pick text as a plain string; normalize
// both that and the current { pick, status } shape into one object so the
// rest of the page never has to care which one it's looking at.
function normalizeCell(raw) {
  if (typeof raw === 'string') return { pick: raw, status: 'pending' };
  if (raw && typeof raw === 'object') return { pick: raw.pick ?? '', status: raw.status ?? 'pending' };
  return { pick: '', status: 'pending' };
}

function weekNumber(weekId) {
  return Number(weekId.slice(4));
}

function saveCellToBackend(weekId, teamId, patch) {
  return api.put(`/api/bets/${weekNumber(weekId)}/${teamId}`, patch);
}

function saveFunderToBackend(weekId, teamId) {
  return api.put(`/api/bets/${weekNumber(weekId)}/funder`, { team_id: teamId });
}

function WeekAccordion({ label, meta, expanded, onToggle, children }) {
  return (
    <div className="bets-accordion">
      <button
        type="button"
        className="bets-accordion-summary"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        <span className="bets-summary-label">{label}</span>
        <span className="bets-summary-meta">{meta}</span>
        <span className="bets-expand-icon">{expanded ? '▲' : '▾'}</span>
      </button>
      {expanded && <div className="bets-accordion-details">{children}</div>}
    </div>
  );
}

export default function BetsPage() {
  const [expanded, setExpanded] = useState(() =>
    Object.fromEntries(WEEKS.map((weekId) => [weekId, false]))
  );
  const [entries, setEntries] = useState(loadLocalEntries);
  const [locks, setLocks] = useState({});
  const [funders, setFunders] = useState({});
  // Admin-settable via the /cheify "Team order" table. Empty until the
  // backend answers, so orderTeams() below just falls back to TEAMS' own
  // built-in order in the meantime.
  const [teamOrder, setTeamOrder] = useState([]);
  // Default to only Week 1 visible until the real value loads, so a future
  // week never flashes on screen even briefly.
  const [activeWeek, setActiveWeek] = useState(1);
  const [loadError, setLoadError] = useState(null);
  // key: 'wins' | 'legs' | 'recent' | null. dir only applies to wins/legs —
  // 'recent' is a one-shot "last week's winners to the top" grouping, not a
  // ranking, so it has no ascending direction.
  const [sort, setSort] = useState({ key: null, dir: null });
  const pickSaveTimers = useRef({});
  const recentRows = useRef(new Set());
  const tapState = useRef({});
  const basePath = useBasePath();

  // True on the third tap of the same target within TRIPLE_TAP_MS of each
  // other. Counted by hand because mobile Safari doesn't report a running
  // click-count in event.detail for taps (it works in the installed app and
  // desktop browsers, which is why it only broke in a regular mobile tab).
  const isTripleTap = (key) => {
    const now = Date.now();
    const prev = tapState.current[key];
    const count = prev && now - prev.last <= TRIPLE_TAP_MS ? prev.count + 1 : 1;
    tapState.current[key] = count >= 3 ? undefined : { count, last: now };
    return count >= 3;
  };

  // Every row's icon strip scrolls independently by default; mirror the
  // touched row's offset onto the rest so the column moves as one. Setting
  // an equal scrollLeft is a no-op, so the echoed scroll events settle.
  const handleRecentScroll = (event) => {
    const { scrollLeft } = event.currentTarget;
    recentRows.current.forEach((el) => {
      if (!el.isConnected) recentRows.current.delete(el);
      else if (el.scrollLeft !== scrollLeft) el.scrollLeft = scrollLeft;
    });
  };
  const registerRecentRow = (el) => {
    if (el) recentRows.current.add(el);
  };

  // Backend is the source of truth once it answers. Anything that only
  // exists in this browser's localStorage (from before the backend existed)
  // gets pushed up once so it isn't silently lost.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const { data } = await api.get('/api/bets');
        if (cancelled) return;
        let backendEntries = data.entries || {};

        const local = loadLocalEntries();
        const migrations = [];
        for (const weekId of Object.keys(local)) {
          for (const teamId of Object.keys(local[weekId] || {})) {
            if (backendEntries[weekId]?.[teamId]) continue; // backend already has this cell
            const cell = normalizeCell(local[weekId][teamId]);
            if (!cell.pick && cell.status === 'pending') continue; // nothing worth migrating
            migrations.push(saveCellToBackend(weekId, teamId, cell));
            backendEntries = {
              ...backendEntries,
              [weekId]: { ...backendEntries[weekId], [teamId]: cell },
            };
          }
        }
        if (migrations.length) await Promise.allSettled(migrations);
        if (cancelled) return;

        setEntries(backendEntries);
        setLocks(data.locks || {});
        setFunders(data.funders || {});
        setTeamOrder((data.team_standings || []).map((row) => row.team_id));
        setActiveWeek(data.season?.active_week ?? 1);
        persistLocalEntries(backendEntries);
        setLoadError(null);
      } catch (err) {
        console.error('Failed to load bet entries from backend', err);
        if (!cancelled) {
          setLoadError('Could not reach the server — showing picks saved on this device only.');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const updateCell = (weekId, teamId, patch) => {
    setEntries((prev) => {
      const cell = normalizeCell(prev[weekId]?.[teamId]);
      const next = {
        ...prev,
        [weekId]: { ...prev[weekId], [teamId]: { ...cell, ...patch } },
      };
      persistLocalEntries(next);
      return next;
    });
  };

  const handlePickChange = (weekId, teamId) => (event) => {
    const value = event.target.value;
    updateCell(weekId, teamId, { pick: value });

    const key = `${weekId}:${teamId}`;
    clearTimeout(pickSaveTimers.current[key]);
    pickSaveTimers.current[key] = setTimeout(() => {
      saveCellToBackend(weekId, teamId, { pick: value }).catch((err) =>
        console.error('Failed to save pick', weekId, teamId, err)
      );
    }, SAVE_DEBOUNCE_MS);
  };

  const handleStatusCycle = (weekId, teamId) => () => {
    const cell = normalizeCell(entries[weekId]?.[teamId]);
    const nextStatus = STATUS_CYCLE[(STATUS_CYCLE.indexOf(cell.status) + 1) % STATUS_CYCLE.length];
    updateCell(weekId, teamId, { status: nextStatus });
    saveCellToBackend(weekId, teamId, { status: nextStatus }).catch((err) =>
      console.error('Failed to save status', weekId, teamId, err)
    );
  };

  // Triple-clicking a team's icon in a week's picks table marks them as the
  // funder for that week's parlay; triple-clicking the current funder again
  // clears it.
  const handleFunderClick = (weekId, teamId) => () => {
    if (!isTripleTap(`funder:${weekId}:${teamId}`) || locks[weekId]) return;
    const nextTeamId = funders[weekId] === teamId ? null : teamId;
    setFunders((prev) => ({ ...prev, [weekId]: nextTeamId }));
    saveFunderToBackend(weekId, nextTeamId).catch((err) =>
      console.error('Failed to save funder', weekId, teamId, err)
    );
  };

  // Clicking a sortable column header cycles: off -> descending -> ascending
  // -> off for Wins/Legs, and off -> on -> off for Weekly Results (there's
  // no meaningful "ascending" for a last-week-winners grouping).
  const handleSortClick = (key) => {
    setSort((prev) => {
      if (prev.key !== key) return { key, dir: 'desc' };
      if (key === 'recent') return { key: null, dir: null };
      if (prev.dir === 'desc') return { key, dir: 'asc' };
      return { key: null, dir: null };
    });
  };

  // Only tally weeks that are actually visible right now. Weeks beyond
  // activeWeek may still hold leftover data (e.g. from before week
  // visibility was restricted) that shouldn't count toward a season total
  // no one can currently see or edit. Week 1 never had any entries, so it's
  // left out of the Weekly Results icons entirely rather than showing a
  // pending "?" for every team.
  const visibleWeekIds = WEEKS.slice(1, activeWeek);
  const orderedTeams = orderTeams(teamOrder);

  const standings = orderedTeams.map((team) => {
    let wins = 0;
    let submissions = 0;
    for (const weekId of WEEKS.slice(0, activeWeek)) {
      const cell = normalizeCell(entries[weekId]?.[team.id]);
      const hasPick = !!cell.pick.trim();
      if (hasPick) submissions += 1;
      // Require a visible pick too — clearing the pick text intentionally
      // keeps the underlying status (see handlePickChange), so without this
      // a cleared-out week could still count as a "win" with nothing to show for it.
      if (hasPick && cell.status === 'won') wins += 1;
    }

    const weeklyResults = visibleWeekIds.map((weekId) => {
      const cell = normalizeCell(entries[weekId]?.[team.id]);
      const hasPick = !!cell.pick.trim();
      // A cleared pick always reads as unsubmitted, even if a status
      // happened to be set on it before — see the note above.
      const status = hasPick ? cell.status : 'pending';
      return { weekId, weekNum: weekNumber(weekId), status, ...STATUS_CONFIG[status] };
    });

    return { ...team, wins, submissions, weeklyResults };
  });

  // The current week is still being picked (unlocked), so it's never a
  // meaningful "who won" signal — walk backward from it to find the most
  // recent week that's actually locked.
  const lastLockedWeekId = [...visibleWeekIds].reverse().find((weekId) => locks[weekId]);

  const sortedStandings = (() => {
    if (!sort.key) return standings;
    const list = [...standings];
    if (sort.key === 'recent') {
      // Won at top, then Loss, then Pending (no result yet) at the bottom.
      // Stable sort, so teams keep their relative order within each group.
      const rank = { won: 0, loss: 1, pending: 2 };
      list.sort((a, b) => {
        const aStatus = a.weeklyResults.find((w) => w.weekId === lastLockedWeekId)?.status ?? 'pending';
        const bStatus = b.weeklyResults.find((w) => w.weekId === lastLockedWeekId)?.status ?? 'pending';
        return rank[aStatus] - rank[bStatus];
      });
    } else {
      const field = sort.key === 'wins' ? 'wins' : 'submissions';
      list.sort((a, b) => (sort.dir === 'asc' ? a[field] - b[field] : b[field] - a[field]));
    }
    return list;
  })();

  return (
    <div className="bets-page">
      <h1
        className="bets-heading"
        onClick={() => {
          // Hidden shortcut to the admin page: triple-click the title.
          if (isTripleTap('title')) window.location.assign(`${basePath}/cheify`);
        }}
      >
        Chuggler Bets
      </h1>
      {loadError && <p className="bets-load-error">{loadError}</p>}

      <h2 className="bets-section-heading">Parlay Picks</h2>
      <div className="bets-accordions">
        {WEEKS.slice(0, activeWeek)
          .map((weekId, weekIdx) => ({ weekId, weekIdx }))
          .reverse() // most recent week on top
          .map(({ weekId, weekIdx }) => {
          const locked = !!locks[weekId];
          const funder = TEAMS.find((team) => team.id === funders[weekId]);
          return (
            <WeekAccordion
              key={weekId}
              label={
                <>
                  <span className="bets-week-label-main">Week {weekIdx + 1}</span>
                  <span className="bets-week-label-dates">({formatWeekRange(weekIdx + 1)})</span>
                </>
              }
              meta={
                <>
                  {funder && (
                    <span className="bets-funder">
                      <span className="bets-funder-caption">funded by:</span>
                      <span className="bets-funder-chip">
                        <span className="bets-funder-name">{funder.name}</span>
                        <img className="bets-funder-icon" src={funder.logo} alt="" />
                      </span>
                    </span>
                  )}
                  {/* Always rendered so the funder logo lines up across weeks. */}
                  <span
                    className="bets-lock-icon"
                    role={locked ? 'img' : undefined}
                    aria-label={locked ? 'Locked' : undefined}
                    aria-hidden={locked ? undefined : true}
                  >
                    {locked ? '🔒' : ''}
                  </span>
                </>
              }
              expanded={!!expanded[weekId]}
              onToggle={() => setExpanded((prev) => ({ ...prev, [weekId]: !prev[weekId] }))}
            >
              <table className="bets-table">
                <tbody>
                  {orderedTeams.map((team) => {
                    const cell = normalizeCell(entries[weekId]?.[team.id]);
                    const status = STATUS_CONFIG[cell.status];
                    return (
                      <tr key={team.id}>
                        <td className="bets-table-label">
                          <img
                            className="bets-team-logo"
                            src={team.logo}
                            alt=""
                            width={48}
                            height={48}
                            loading="lazy"
                            onClick={handleFunderClick(weekId, team.id)}
                            title={
                              locked
                                ? undefined
                                : '3x to set Low Score'
                            }
                          />
                          <span>{team.name}</span>
                        </td>
                        <td className="bets-table-input-cell">
                          <input
                            type="text"
                            className="bets-table-input"
                            value={cell.pick}
                            onChange={handlePickChange(weekId, team.id)}
                            placeholder="Enter pick..."
                            disabled={locked}
                          />
                        </td>
                        <td className="bets-table-status-cell">
                          {cell.pick.trim() && (
                            <button
                              type="button"
                              className={`bets-status-btn ${status.className}`}
                              onClick={handleStatusCycle(weekId, team.id)}
                              title={`${status.label}${locked ? ' (locked)' : ' — click to change'}`}
                              aria-label={`${team.name} status: ${status.label}.${locked ? '' : ' Click to change.'}`}
                              disabled={locked}
                            >
                              {status.symbol}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </WeekAccordion>
          );
        })}
      </div>

      <div className="bets-standings">
        <h2 className="bets-section-heading">Hit Rate</h2>
        <table className="bets-standings-table">
          <thead>
            <tr>
              <th className="bets-standings-team-header">Team</th>
              <th
                className="bets-standings-recent-col"
                aria-sort={sort.key === 'recent' ? 'descending' : 'none'}
              >
                <button
                  type="button"
                  className="bets-standings-sort-btn"
                  onClick={() => handleSortClick('recent')}
                >
                  Weekly Results
                  {sort.key === 'recent' && <span className="bets-sort-arrow">▾</span>}
                </button>
              </th>
              <th
                className="bets-standings-num-col"
                aria-sort={
                  sort.key === 'wins' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'
                }
              >
                <button
                  type="button"
                  className="bets-standings-sort-btn"
                  onClick={() => handleSortClick('wins')}
                >
                  Wins
                  {sort.key === 'wins' && (
                    <span className="bets-sort-arrow">{sort.dir === 'asc' ? '▴' : '▾'}</span>
                  )}
                </button>
              </th>
              <th
                className="bets-standings-num-col"
                aria-sort={
                  sort.key === 'legs' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'
                }
              >
                <button
                  type="button"
                  className="bets-standings-sort-btn"
                  onClick={() => handleSortClick('legs')}
                >
                  Legs
                  {sort.key === 'legs' && (
                    <span className="bets-sort-arrow">{sort.dir === 'asc' ? '▴' : '▾'}</span>
                  )}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedStandings.map((team) => (
              <tr key={team.id}>
                <td className="bets-standings-team">
                  <div className="bets-standings-team-inner">
                    <img
                      className="bets-team-logo"
                      src={team.logo}
                      alt=""
                      width={48}
                      height={48}
                      loading="lazy"
                    />
                    <span>{team.name}</span>
                  </div>
                </td>
                <td className="bets-standings-recent-col">
                  <div
                    className="bets-standings-recent"
                    ref={registerRecentRow}
                    onScroll={handleRecentScroll}
                  >
                    {team.weeklyResults.map((week) => (
                      <span
                        key={week.weekId}
                        className={`bets-recent-icon ${week.className}`}
                        title={`Week ${week.weekNum}: ${week.label}`}
                      >
                        {week.symbol}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="bets-standings-num-col">{team.wins}</td>
                <td className="bets-standings-num-col">{team.submissions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
