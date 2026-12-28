import { useEffect, useRef, useState } from 'react';
import { loadStatsWeeks } from './statsData';
import ChugglerNav from './ChugglerNav';
import { TEAMS } from './teams';
import './ChugglerStats.css';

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
const CHART_HEIGHT = 170;
const PAD = { top: 10, right: 10, bottom: 22, left: 34 };

function formatWeekRange(weekNum) {
  // Mirrors ChugglerBets's own week numbering (Week 1 = Sep 8–14, 2025).
  const start = new Date(Date.UTC(2025, 8, 8) + (weekNum - 1) * 7 * 86400000);
  const end = new Date(start.getTime() + 6 * 86400000);
  const startMonth = start.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const endMonth = end.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return startMonth === endMonth
    ? `${startMonth} ${start.getUTCDate()} - ${end.getUTCDate()}`
    : `${startMonth} ${start.getUTCDate()} - ${endMonth} ${end.getUTCDate()}`;
}

function formatAxisDate(timeMs) {
  return new Date(timeMs).toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
}

function formatTooltipTime(timeMs) {
  return new Date(timeMs).toLocaleString('en-US', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

// Nearest point to targetMs in a points array already sorted by timeMs.
function nearestPoint(points, targetMs) {
  if (!points.length) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].timeMs < targetMs) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(points[lo - 1].timeMs - targetMs) <= Math.abs(points[lo].timeMs - targetMs)) {
    return points[lo - 1];
  }
  return points[lo];
}

function WeekAccordion({ label, meta, expanded, onToggle, children }) {
  return (
    <div className="chug-stats-accordion">
      <button type="button" className="chug-stats-accordion-summary" onClick={onToggle} aria-expanded={expanded}>
        <span className="chug-stats-summary-label">{label}</span>
        <span className="chug-stats-summary-meta">{meta}</span>
        <span className="chug-stats-expand-icon">{expanded ? '▲' : '▾'}</span>
      </button>
      {expanded && <div className="chug-stats-accordion-details">{children}</div>}
    </div>
  );
}

function MatchupChart({ teams }) {
  const [hoverMs, setHoverMs] = useState(null);
  const svgRef = useRef(null);

  const allPoints = teams.flatMap((t) => t.points);
  if (allPoints.length === 0) return null;

  const xMin = Math.min(...allPoints.map((p) => p.timeMs));
  const xMax = Math.max(...allPoints.map((p) => p.timeMs));
  const yValues = allPoints.map((p) => p.fantasyPts);
  const yMin = Math.min(0, ...yValues);
  const yMaxRaw = Math.max(1, ...yValues);
  const yMax = Math.ceil(yMaxRaw / 10) * 10;

  const plotWidth = CHART_WIDTH - PAD.left - PAD.right;
  const plotHeight = CHART_HEIGHT - PAD.top - PAD.bottom;

  const xScale = (t) => PAD.left + (xMax === xMin ? 0 : ((t - xMin) / (xMax - xMin)) * plotWidth);
  const yScale = (v) => PAD.top + plotHeight - ((v - yMin) / (yMax - yMin || 1)) * plotHeight;

  const handleMove = (event) => {
    const rect = svgRef.current.getBoundingClientRect();
    const clientX = event.touches ? event.touches[0].clientX : event.clientX;
    const fracX = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const svgX = fracX * CHART_WIDTH;
    const t = xMin + ((svgX - PAD.left) / plotWidth) * (xMax - xMin);
    setHoverMs(Math.min(xMax, Math.max(xMin, t)));
  };

  const yTicks = [yMin, (yMin + yMax) / 2, yMax];

  return (
    <div className="chug-stats-chart-wrap">
      <svg
        ref={svgRef}
        className="chug-stats-chart-svg"
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        preserveAspectRatio="none"
        onMouseMove={handleMove}
        onTouchMove={handleMove}
        onMouseLeave={() => setHoverMs(null)}
        onTouchEnd={() => setHoverMs(null)}
      >
        {yTicks.map((v, i) => (
          <line
            key={i}
            className="chug-stats-gridline"
            x1={PAD.left}
            x2={CHART_WIDTH - PAD.right}
            y1={yScale(v)}
            y2={yScale(v)}
          />
        ))}
        {yTicks.map((v, i) => (
          <text key={i} className="chug-stats-axis-label" x={PAD.left - 6} y={yScale(v)} textAnchor="end" dy="0.32em">
            {Math.round(v)}
          </text>
        ))}
        <text className="chug-stats-axis-label" x={PAD.left} y={CHART_HEIGHT - 6} textAnchor="start">
          {formatAxisDate(xMin)}
        </text>
        <text className="chug-stats-axis-label" x={CHART_WIDTH - PAD.right} y={CHART_HEIGHT - 6} textAnchor="end">
          {formatAxisDate(xMax)}
        </text>

        {teams.map((team, i) => {
          const path = team.points.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xScale(p.timeMs)},${yScale(p.fantasyPts)}`).join(' ');
          return <path key={team.name} d={path} className="chug-stats-series-line" style={{ stroke: SERIES_COLORS[i] }} />;
        })}

        {hoverMs != null && (
          <>
            <line
              className="chug-stats-crosshair"
              x1={xScale(hoverMs)}
              x2={xScale(hoverMs)}
              y1={PAD.top}
              y2={CHART_HEIGHT - PAD.bottom}
            />
          </>
        )}
      </svg>

      {hoverMs != null &&
        teams.map((team, i) => {
          const pt = nearestPoint(team.points, hoverMs);
          if (!pt) return null;
          // Positioned in HTML (not SVG) because the chart's SVG is stretched
          // non-uniformly, which would squash a logo drawn inside it.
          return (
            <TeamLogo
              key={team.name}
              name={team.name}
              color={SERIES_COLORS[i]}
              className="chug-stats-hover-logo"
              style={{
                left: `${(xScale(pt.timeMs) / CHART_WIDTH) * 100}%`,
                top: `${(yScale(pt.fantasyPts) / CHART_HEIGHT) * 100}%`,
              }}
            />
          );
        })}

      {hoverMs != null && (
        <div
          className="chug-stats-tooltip"
          style={{ left: `${((xScale(hoverMs) - PAD.left) / plotWidth) * 100}%` }}
        >
          <div className="chug-stats-tooltip-time">{formatTooltipTime(hoverMs)}</div>
          {teams.map((team, i) => {
            const pt = nearestPoint(team.points, hoverMs);
            return (
              <div key={team.name} className="chug-stats-tooltip-row">
                <TeamLogo name={team.name} color={SERIES_COLORS[i]} className="chug-stats-tooltip-dot" />
                <span className="chug-stats-tooltip-name">{team.name}</span>
                <span className="chug-stats-tooltip-value">{pt ? pt.fantasyPts.toFixed(1) : '—'}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MatchupCard({ matchupIndex, matchup }) {
  const [teamA, teamB] = matchup.teams;
  const winner =
    teamA && teamB
      ? teamA.finalPts === teamB.finalPts
        ? null
        : teamA.finalPts > teamB.finalPts
          ? teamA.name
          : teamB.name
      : null;

  return (
    <div className="chug-stats-matchup-card">
      <div className="chug-stats-matchup-header">
        <span className="chug-stats-matchup-label">Matchup {matchupIndex + 1}</span>
      </div>
      <div className="chug-stats-matchup-teams">
        {matchup.teams.map((team, i) => (
          <div key={team.name} className={`chug-stats-team-score${team.name === winner ? ' chug-stats-team-score-winner' : ''}`}>
            <TeamLogo name={team.name} color={SERIES_COLORS[i]} className="chug-stats-team-dot" />
            <span className="chug-stats-team-name">{team.name}</span>
            <span className="chug-stats-team-points">{team.finalPts.toFixed(1)}</span>
          </div>
        ))}
      </div>
      <MatchupChart teams={matchup.teams} />
    </div>
  );
}

export default function ChugglerStats() {
  const [weeks, setWeeks] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [expanded, setExpanded] = useState({});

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
    <div className="chug-stats-page">
      <h1 className="chug-stats-heading">Chuggler Stats</h1>
      {loadError && <p className="chug-stats-load-error">{loadError}</p>}
      {!weeks && !loadError && <p className="chug-stats-status-text">Loading matchup history…</p>}

      <div className="chug-stats-accordions">
        {weeks?.map(({ week, matchups }) => (
          <WeekAccordion
            key={week}
            label={
              <>
                <span className="chug-stats-week-label-main">Week {week}</span>
                <span className="chug-stats-week-label-dates">({formatWeekRange(week)})</span>
              </>
            }
            meta={<span className="chug-stats-matchup-count">{matchups.length} matchups</span>}
            expanded={!!expanded[week]}
            onToggle={() => setExpanded((prev) => ({ ...prev, [week]: !prev[week] }))}
          >
            <div className="chug-stats-matchup-list">
              {matchups.map((matchup, idx) => (
                <MatchupCard key={matchup.matchupId} matchupIndex={idx} matchup={matchup} />
              ))}
            </div>
          </WeekAccordion>
        ))}
      </div>

      <ChugglerNav active="stats" />
    </div>
  );
}
