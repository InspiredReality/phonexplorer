import './BottomNav.css';

const TABS = [
  { id: 'bets', label: 'Bets', path: '/' },
  { id: 'stats', label: 'Stats', path: '/stats' },
];

export default function BottomNav({ active, onNavigate }) {
  return (
    <nav className="bottom-nav">
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className={`bottom-nav-btn${active === tab.id ? ' bottom-nav-btn-active' : ''}`}
          onClick={() => onNavigate(tab.path)}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  );
}
