import { useNavigate } from 'react-router-dom';

function OrgObs() {
  const navigate = useNavigate();

  return (
    <div style={{ minHeight: '100vh', background: '#0a0a0a', color: '#fff', padding: 24 }}>
      <button
        onClick={() => navigate('/')}
        style={{ background: 'transparent', color: '#fff', border: '1px solid #fff', cursor: 'pointer', padding: '6px 14px' }}
      >
        ←
      </button>
      <h1>Org Obs</h1>
    </div>
  );
}

export default OrgObs;
