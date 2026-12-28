import { useEffect, useMemo, useRef, useState } from 'react';
import { buildGameEvents, loadFinalScores, loadStatsWeeks, summarizeFinals } from './statsData';
import { formatWeekRange, useSeason } from './season';
import ChugglerHeader from './ChugglerHeader';
import { TEAMS } from './teams';
import './StatsPage.css';

// Two categorical slots from the app's validated dark-surface palette — fixed
// per matchup (first team listed gets blue, second gets orange), never
// reassigned by score or rank.
const SERIES_COLORS = ['#338ced', '#e76624'];

const LOGO_BY_NAME = new Map(TEAMS.map((team) => [team.name, team.logo]));

// Round team logo, ringed in the team's line color so it still reads as the
// key for its line. Falls back to a plain colored dot for an unknown name.
function TeamLogo({ name, color, className, style }) {
  const src = LOGO_BY_NAME.get(name);
  if (!src) return <span className={className} style={{ ...style, background: color }} />;
  return <img className={className} src={src} alt="" style={{ ...style, borderColor: color }} />;
}

const CHART_WIDTH = 600;
const CHART_HEIGHT = 220;
// Axis labels live in HTML around the plot (so they can be large and aren't
// squashed by the stretched SVG); the SVG itself is just the plot area.
const PAD = { top: 8, right: 0, bottom: 8, left: 0 };

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// The stored timestamps are wall-clock, so read them back in UTC (no shift).
function dayName(timeMs) {
  return DAY_NAMES[new Date(timeMs).getUTCDay()];
}

function formatTooltipTime(timeMs) {
  const d = new Date(timeMs);
  const hour = d.getUTCHours() % 12 || 12;
  const minute = String(d.getUTCMinutes()).padStart(2, '0');
  return `${dayName(timeMs)} ${hour}:${minute} ${d.getUTCHours() < 12 ? 'AM' : 'PM'}`;
}

// Fixed y scale for every chart: ticks at 0 / 100 / 200, with headroom above
// 200 so bigger scores rise a bit above the top line (more only if needed).
const Y_TICKS = [0, 100, 200];
const Y_MIN_TOP = 240;

function WeekAccordion({ label, meta, expanded, onToggle, children }) {
  return (
    <div className="stats-accordion">
      <button type="button" className="stats-accordion-summary" onClick={onToggle} aria-expanded={expanded}>
        <span className="stats-summary-label">{label}</span>
        <span className="stats-summary-meta">{meta}</span>
        <span className="stats-expand-icon">{expanded ? '▲' : '▾'}</span>
      </button>
      {expanded && <div className="stats-accordion-details">{children}</div>}
    </div>
  );
}

function MatchupChart({ teams }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const svgRef = useRef(null);

  const events = buildGameEvents(teams);
  if (events.length === 0) return null;

  const maxPts = Math.max(...events.flatMap((e) => e.pts));
  const yMax = Math.max(Y_MIN_TOP, Math.ceil(maxPts / 20) * 20);
  const plotHeight = CHART_HEIGHT - PAD.top - PAD.bottom;

  const xScale = (i) => (events.length === 1 ? CHART_WIDTH / 2 : (i / (events.length - 1)) * CHART_WIDTH);
  const yScale = (v) => PAD.top + plotHeight - (v / yMax) * plotHeight;

  // First event of each game day: where its label and divider go.
  const dayStarts = events
    .map((e, i) => ({ i, day: dayName(e.timeMs), key: Math.floor(e.timeMs / 86400000) }))
    .filter((d, idx, all) => idx === 0 || d.key !== all[idx - 1].key);

  // Labels sit at their day's first event, nudged right where a quiet day
  // (e.g. a short Thursday) would otherwise put two labels on top of each other.
  const MIN_LABEL_GAP = 0.17;
  let prevPos = -Infinity;
  const dayLabels = dayStarts.map((d) => {
    const pos = Math.max(xScale(d.i) / CHART_WIDTH, prevPos + MIN_LABEL_GAP);
    prevPos = pos;
    return { ...d, pos };
  });

  const handleMove = (event) => {
    const rect = svgRef.current.getBoundingClientRect();
    const clientX = event.touches ? event.touches[0].clientX : event.clientX;
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    setHoverIdx(Math.round(frac * (events.length - 1)));
  };

  const hovered = hoverIdx != null ? events[hoverIdx] : null;

  return (
    <div className="stats-chart-wrap">
      <div className="stats-plot">
        <svg
          ref={svgRef}
          className="stats-chart-svg"
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          preserveAspectRatio="none"
          onMouseMove={handleMove}
          onTouchMove={handleMove}
          onMouseLeave={() => setHoverIdx(null)}
          onTouchEnd={() => setHoverIdx(null)}
        >
          {Y_TICKS.map((v) => (
            <line key={v} className="stats-gridline" x1={0} x2={CHART_WIDTH} y1={yScale(v)} y2={yScale(v)} />
          ))}
          {dayStarts.slice(1).map((d) => (
            <line
              key={d.i}
              className="stats-day-divider"
              x1={xScale(d.i)}
              x2={xScale(d.i)}
              y1={PAD.top}
              y2={CHART_HEIGHT - PAD.bottom}
            />
          ))}

          {teams.map((team, i) => {
            const path = events.map((e, idx) => `${idx === 0 ? 'M' : 'L'}${xScale(idx)},${yScale(e.pts[i])}`).join(' ');
            return <path key={team.name} d={path} className="stats-series-line" style={{ stroke: SERIES_COLORS[i] }} />;
          })}

          {hovered && (
            <line
              className="stats-crosshair"
              x1={xScale(hoverIdx)}
              x2={xScale(hoverIdx)}
              y1={PAD.top}
              y2={CHART_HEIGHT - PAD.bottom}
            />
          )}
        </svg>

        {Y_TICKS.map((v) => (
          <span key={v} className="stats-axis-y" style={{ top: `${(yScale(v) / CHART_HEIGHT) * 100}%` }}>
            {v}
          </span>
        ))}
        {dayLabels.map((d) => (
          <span key={d.i} className="stats-axis-x" style={{ left: `${d.pos * 100}%` }}>
            {d.day}
          </span>
        ))}

        {hovered &&
          teams.map((team, i) => (
            // Positioned in HTML (not SVG) because the chart's SVG is stretched
            // non-uniformly, which would squash a logo drawn inside it.
            <TeamLogo
              key={team.name}
              name={team.name}
              color={SERIES_COLORS[i]}
              className="stats-hover-logo"
              style={{
                left: `${(xScale(hoverIdx) / CHART_WIDTH) * 100}%`,
                top: `${(yScale(hovered.pts[i]) / CHART_HEIGHT) * 100}%`,
              }}
            />
          ))}

        {hovered && (
          <div
            className="stats-tooltip"
            style={{
              left: `${(xScale(hoverIdx) / CHART_WIDTH) * 100}%`,
              // Flip to the left of the crosshair on the right half so it isn't clipped.
              transform: xScale(hoverIdx) > CHART_WIDTH / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
            }}
          >
            <div className="stats-tooltip-time">{formatTooltipTime(hovered.timeMs)}</div>
            {teams.map((team, i) => (
              <div key={team.name} className="stats-tooltip-row">
                <TeamLogo name={team.name} color={SERIES_COLORS[i]} className="stats-tooltip-dot" />
                <span className="stats-tooltip-name">{team.name}</span>
                <span className="stats-tooltip-value">{hovered.pts[i].toFixed(1)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function MatchupCard({ matchupIndex, matchup, summary, finalScores }) {
  // Final Yahoo total when the week is over; otherwise the latest snapshot.
  const pointsOf = (team) => finalScores?.get(team.name) ?? team.finalPts;
  const [teamA, teamB] = matchup.teams;
  const winner =
    teamA && teamB
      ? pointsOf(teamA) === pointsOf(teamB)
        ? null
        : pointsOf(teamA) > pointsOf(teamB)
          ? teamA.name
          : teamB.name
      : null;

  return (
    <div className="stats-matchup-card">
      <div className="stats-matchup-header">
        <span className="stats-matchup-label">Matchup {matchupIndex + 1}</span>
      </div>
      <div className="stats-matchup-teams">
        {matchup.teams.map((team, i) => (
          <div key={team.name} className={`stats-team-score${team.name === winner ? ' stats-team-score-winner' : ''}`}>
            <TeamLogo name={team.name} color={SERIES_COLORS[i]} className="stats-team-dot" />
            <span className="stats-badge-slot">
              {summary?.highNames.includes(team.name) && (
                <span className="stats-badge stats-badge-high" title="Highest score of the week">
                  HS
                </span>
              )}
              {summary?.lowNames.includes(team.name) && (
                <span className="stats-badge stats-badge-low" title="Low score of the week">
                  LS
                </span>
              )}
            </span>
            <span className="stats-team-name">{team.name}</span>
            <span className="stats-team-points">{pointsOf(team).toFixed(1)}</span>
          </div>
        ))}
      </div>
      <MatchupChart teams={matchup.teams} />
    </div>
  );
}

export default function StatsPage() {
  const [weeks, setWeeks] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [expanded, setExpanded] = useState({});
  const { year } = useSeason();
  // Yahoo's end-of-week totals (week -> team name -> pts). The chart data
  // above is snapshots only; the numbers shown per team come from here once a
  // week is final.
  const [finals, setFinals] = useState(new Map());
  const summaries = useMemo(() => summarizeFinals(finals), [finals]);

  useEffect(() => {
    let cancelled = false;
    loadFinalScores().then((data) => {
      if (!cancelled) setFinals(data);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadStatsWeeks()
      .then((data) => {
        if (cancelled) return;
        setWeeks(data);
        if (data.length) setExpanded({ [data[0].week]: true });
      })
      .catch((err) => {
        console.error('Failed to load stats data', err);
        if (!cancelled) setLoadError('Could not load matchup history.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="stats-page">
      <ChugglerHeader />
      {loadError && <p className="stats-load-error">{loadError}</p>}
      {!weeks && !loadError && <p className="stats-status-text">Loading matchup history…</p>}

      <div className="stats-accordions">
        {weeks?.map(({ week, matchups }) => (
          <WeekAccordion
            key={week}
            label={
              <>
                <span className="stats-week-label-main">Week {week}</span>
                <span className="stats-week-label-dates">({formatWeekRange(week, year)})</span>
              </>
            }
            meta={<span className="stats-matchup-count">{matchups.length} matchups</span>}
            expanded={!!expanded[week]}
            onToggle={() => setExpanded((prev) => ({ ...prev, [week]: !prev[week] }))}
          >
            <div className="stats-matchup-list">
              {matchups.map((matchup, idx) => (
                <MatchupCard
                  key={matchup.matchupId}
                  matchupIndex={idx}
                  matchup={matchup}
                  summary={summaries.get(week)}
                  finalScores={finals.get(week)}
                />
              ))}
            </div>
          </WeekAccordion>
        ))}
      </div>
    </div>
  );
}
