import { SEASON_YEARS, useSeason } from './season';
import { useBasePath } from './basePath';
import { useTripleTap } from './useTripleTap';
import './ChugglerHeader.css';

// Shared by the Bets and Stats pages so the title never shifts when switching
// tabs. Triple-clicking the title is a hidden shortcut to the admin page.
export default function ChugglerHeader() {
  const { year, setYear } = useSeason();
  const basePath = useBasePath();
  const isTripleTap = useTripleTap();

  return (
    <header className="chuggler-header">
      <select
        className="chuggler-year-select"
        value={year}
        onChange={(event) => setYear(Number(event.target.value))}
        aria-label="Season year"
      >
        {SEASON_YEARS.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
      <h1
        className="chuggler-title"
        onClick={() => {
          if (isTripleTap('title')) window.location.assign(`${basePath}/cheify`);
        }}
      >
        Chuggler
      </h1>
    </header>
  );
}
