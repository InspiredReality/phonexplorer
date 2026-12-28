import { useNavigate } from 'react-router-dom';
import './ChugglerNav.css';

const TABS = [
  { id: 'bets', label: 'Bets', path: '/chuggler' },
  { id: 'stats', label: 'Stats', path: '/chuggler/stats' },
];

export default function ChugglerNav({ active }) {
  const navigate = useNavigate();
  return (
    <nav className="chug-nav">
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className={`chug-nav-btn${active === tab.id ? ' chug-nav-btn-active' : ''}`}
          onClick={() => navigate(tab.path)}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  );
}
