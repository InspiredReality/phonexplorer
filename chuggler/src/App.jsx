import { useEffect, useState } from 'react';
import BetsPage from './BetsPage';
import AdminPage from './AdminPage';
import StatsPage from './StatsPage';
import BottomNav from './BottomNav';

function normalizePath(pathname) {
  return pathname.replace(/\/+$/, '') || '/';
}

// No router dependency needed for a handful of routes — just track the path
// directly and push to history ourselves. /cheify is intentionally not
// linked from anywhere in the UI, so it's kept out of the bottom nav.
export default function App() {
  const [path, setPath] = useState(() => normalizePath(window.location.pathname));

  useEffect(() => {
    const onPopState = () => setPath(normalizePath(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (path === '/cheify') return <AdminPage />;

  const navigateTo = (next) => {
    if (next === path) return;
    window.history.pushState({}, '', next);
    setPath(next);
  };

  const active = path === '/stats' ? 'stats' : 'bets';

  return (
    <>
      {active === 'stats' ? <StatsPage /> : <BetsPage />}
      <BottomNav active={active} onNavigate={navigateTo} />
    </>
  );
}
