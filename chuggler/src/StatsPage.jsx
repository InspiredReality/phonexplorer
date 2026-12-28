import { useEffect, useMemo, useRef, useState } from 'react';
import { buildGameZones, loadFinalScores, loadStatsWeeks, summarizeFinals, summarizeSnapshots } from './statsData';
import { SEASONS, formatWeekRange, useSeason, weekStartMs } from './season';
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

  const zones = buildGameZones(teams);

  // Each zone owns a fixed slice of the width (Thu / Sun / Mon, the same every
  // week); its events are spread evenly across it, ending at the zone's right
  // edge. The line starts each zone from the score carried in.
  const fx = (frac) => frac * CHART_WIDTH;
  const flat = []; // every real event, left to right, for hover
  const linePoints = []; // { x, pts } including each zone's start/end
  zones.forEach((zone) => {
    linePoints.push({ x: fx(zone.start), pts: zone.startPts });
    zone.events.forEach((event, i) => {
      const x = fx(zone.start + ((i + 1) / zone.events.length) * zone.width);
      flat.push({ ...event, x });
      linePoints.push({ x, pts: event.pts });
    });
    if (!zone.events.length) linePoints.push({ x: fx(zone.start + zone.width), pts: zone.startPts });
  });

  const maxPts = Math.max(...linePoints.flatMap((p) => p.pts));
  const yMax = Math.max(Y_MIN_TOP, Math.ceil(maxPts / 20) * 20);
  const plotHeight = CHART_HEIGHT - PAD.top - PAD.bottom;
  const yScale = (v) => PAD.top + plotHeight - (v / yMax) * plotHeight;

  const handleMove = (event) => {
    if (!flat.length) return;
    const rect = svgRef.current.getBoundingClientRect();
    const clientX = event.touches ? event.touches[0].clientX : event.clientX;
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * CHART_WIDTH;
    let best = 0;
    flat.forEach((e, i) => {
      if (Math.abs(e.x - x) < Math.abs(flat[best].x - x)) best = i;
    });
    setHoverIdx(best);
  };

  const hovered = hoverIdx != null ? flat[hoverIdx] : null;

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
          {zones.slice(1).map((zone) => (
            <line
              key={zone.label}
              className="stats-day-divider"
              x1={fx(zone.start)}
              x2={fx(zone.start)}
              y1={PAD.top}
              y2={CHART_HEIGHT - PAD.bottom}
            />
          ))}

          {teams.map((team, i) => {
            const path = linePoints.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x},${yScale(p.pts[i])}`).join(' ');
            return <path key={team.name} d={path} className="stats-series-line" style={{ stroke: SERIES_COLORS[i] }} />;
          })}

          {hovered && (
            <line className="stats-crosshair" x1={hovered.x} x2={hovered.x} y1={PAD.top} y2={CHART_HEIGHT - PAD.bottom} />
          )}
        </svg>

        {Y_TICKS.map((v) => (
          <span key={v} className="stats-axis-y" style={{ top: `${(yScale(v) / CHART_HEIGHT) * 100}%` }}>
            {v}
          </span>
        ))}
        {zones.map((zone) => (
          <span key={zone.label} className="stats-axis-x" style={{ left: `${(zone.start + zone.width / 2) * 100}%` }}>
            {zone.label}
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
                left: `${(hovered.x / CHART_WIDTH) * 100}%`,
                top: `${(yScale(hovered.pts[i]) / CHART_HEIGHT) * 100}%`,
              }}
            />
          ))}

        {hovered && (
          <div
            className="stats-tooltip"
            style={{
              left: `${(hovered.x / CHART_WIDTH) * 100}%`,
              // Flip to the left of the crosshair on the right half so it isn't clipped.
              transform: hovered.x > CHART_WIDTH / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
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
  // HS / LS come from Yahoo's totals when a week has them, else from the
  // matchup snapshots (when those cover the whole week).
  const summaries = useMemo(() => {
    const fromSnapshots = weeks ? summarizeSnapshots(weeks, SEASONS[year].weekOneStart) : new Map();
    const fromFinals = summarizeFinals(finals);
    const merged = new Map(fromSnapshots);
    for (const [week, summary] of fromFinals) if (summary.usable) merged.set(week, summary);
    return merged;
  }, [finals, weeks, year]);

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
        // Never show a week that hasn't started yet, whatever the data file
        // holds (it once had a stray test pull for week 17 from September).
        const started = data.filter((w) => weekStartMs(w.week, year) <= Date.now());
        setWeeks(started);
        if (started.length) setExpanded({ [started[0].week]: true });
      })
      .catch((err) => {
        console.error('Failed to load stats data', err);
        if (!cancelled) setLoadError('Could not load matchup history.');
      });
    return () => {
      cancelled = true;
    };
  }, [year]);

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
