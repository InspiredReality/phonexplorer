import { useEffect, useState } from 'react';
import BetsPage from './BetsPage';
import AdminPage from './AdminPage';
import StatsPage from './StatsPage';
import BottomNav from './BottomNav';
import { BasePathContext } from './basePath';
import { SeasonContext, useSeasonState } from './season';

function normalizePath(pathname, basePath) {
  const trimmed = pathname.replace(/\/+$/, '');
  const local = basePath && trimmed.startsWith(basePath) ? trimmed.slice(basePath.length) : trimmed;
  return local || '/';
}

// No router dependency needed for a handful of routes — just track the path
// directly and push to history ourselves. /cheify is intentionally not
// linked from anywhere in the UI, so it's kept out of the bottom nav.
export default function App({ basePath = '' }) {
  const season = useSeasonState();
  const [path, setPath] = useState(() => normalizePath(window.location.pathname, basePath));

  useEffect(() => {
    const onPopState = () => setPath(normalizePath(window.location.pathname, basePath));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [basePath]);

  if (path === '/cheify') {
    return (
      <BasePathContext.Provider value={basePath}>
        <AdminPage />
      </BasePathContext.Provider>
    );
  }

  const navigateTo = (next) => {
    if (next === path) return;
    window.history.pushState({}, '', basePath + (next === '/' && basePath ? '' : next));
    setPath(next);
  };

  const active = path === '/stats' ? 'stats' : 'bets';

  return (
    <BasePathContext.Provider value={basePath}>
      <SeasonContext.Provider value={season}>
        {active === 'stats' ? <StatsPage /> : <BetsPage />}
        <BottomNav active={active} onNavigate={navigateTo} />
      </SeasonContext.Provider>
    </BasePathContext.Provider>
  );
}
