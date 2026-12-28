import { useEffect, useMemo, useRef, useState } from 'react';
import { loadFinalScores, loadStatsWeeks, summarizeFinals } from './statsData';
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
    <div className="stats-chart-wrap">
      <div className="stats-plot">
      <svg
        ref={svgRef}
        className="stats-chart-svg"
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
            className="stats-gridline"
            x1={PAD.left}
            x2={CHART_WIDTH - PAD.right}
            y1={yScale(v)}
            y2={yScale(v)}
          />
        ))}
        {teams.map((team, i) => {
          const path = team.points.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xScale(p.timeMs)},${yScale(p.fantasyPts)}`).join(' ');
          return <path key={team.name} d={path} className="stats-series-line" style={{ stroke: SERIES_COLORS[i] }} />;
        })}

        {hoverMs != null && (
          <>
            <line
              className="stats-crosshair"
              x1={xScale(hoverMs)}
              x2={xScale(hoverMs)}
              y1={PAD.top}
              y2={CHART_HEIGHT - PAD.bottom}
            />
          </>
        )}
      </svg>

      {yTicks.map((v, i) => (
        <span key={i} className="stats-axis-y" style={{ top: `${(yScale(v) / CHART_HEIGHT) * 100}%` }}>
          {Math.round(v)}
        </span>
      ))}
      <span className="stats-axis-x stats-axis-x-start">{formatAxisDate(xMin)}</span>
      <span className="stats-axis-x stats-axis-x-end">{formatAxisDate(xMax)}</span>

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
              className="stats-hover-logo"
              style={{
                left: `${(xScale(pt.timeMs) / CHART_WIDTH) * 100}%`,
                top: `${(yScale(pt.fantasyPts) / CHART_HEIGHT) * 100}%`,
              }}
            />
          );
        })}

      {hoverMs != null && (
        <div
          className="stats-tooltip"
          style={{
            left: `${(xScale(hoverMs) / CHART_WIDTH) * 100}%`,
            // Flip to the left of the crosshair on the right half so it isn't clipped.
            transform: xScale(hoverMs) > CHART_WIDTH / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
          }}
        >
          <div className="stats-tooltip-time">{formatTooltipTime(hoverMs)}</div>
          {teams.map((team, i) => {
            const pt = nearestPoint(team.points, hoverMs);
            return (
              <div key={team.name} className="stats-tooltip-row">
                <TeamLogo name={team.name} color={SERIES_COLORS[i]} className="stats-tooltip-dot" />
                <span className="stats-tooltip-name">{team.name}</span>
                <span className="stats-tooltip-value">{pt ? pt.fantasyPts.toFixed(1) : '—'}</span>
              </div>
            );
          })}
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
                <span className="stats-badge stats-badge-low" title="Lowest score of the week">
                  L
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
