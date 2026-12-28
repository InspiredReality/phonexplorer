import { createContext, useContext, useEffect, useState } from 'react';

// One entry per season. `weekOneStart` is the first day of Week 1 (every later
// week shifts by 7 days), matching the backend's season_start. Add a new year
// here (and its data) to make it selectable on both pages.
export const SEASONS = {
  2026: { weekOneStart: '2026-09-08' },
};

export const SEASON_YEARS = Object.keys(SEASONS).map(Number).sort((a, b) => b - a);
const DEFAULT_YEAR = SEASON_YEARS[0];
const STORAGE_KEY = 'chuggler-season-year';

export function formatWeekRange(weekNum, year) {
  const [y, m, d] = SEASONS[year].weekOneStart.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d) + (weekNum - 1) * 7 * 86400000);
  const end = new Date(start.getTime() + 6 * 86400000);
  const startMonth = start.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const endMonth = end.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return startMonth === endMonth
    ? `${startMonth} ${start.getUTCDate()} - ${end.getUTCDate()}`
    : `${startMonth} ${start.getUTCDate()} - ${endMonth} ${end.getUTCDate()}`;
}

function loadYear() {
  try {
    const saved = Number(window.localStorage.getItem(STORAGE_KEY));
    if (SEASONS[saved]) return saved;
  } catch {
    // storage unavailable (private window etc.) — fall through to the default
  }
  return DEFAULT_YEAR;
}

export const SeasonContext = createContext({ year: DEFAULT_YEAR, setYear: () => {} });
export const useSeason = () => useContext(SeasonContext);

export function useSeasonState() {
  const [year, setYear] = useState(loadYear);
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(year));
    } catch {
      // ignore
    }
  }, [year]);
  return { year, setYear };
}
