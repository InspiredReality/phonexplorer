import { useEffect } from 'react';
import {
  amountClass,
  computeOdds,
  dateKeyInfo,
  formatMoney,
  loadImagesFor,
  resultProfit,
  sumProfit,
} from '../pages/bettStuffData';
import '../pages/BettStuff.css';

const WHEN_LABEL = { pregame: 'Pregame', live: 'Live' };
const TYPE_LABEL = { single: 'Single', two: '2 Picks', three: '3+' };
const RESULT_LABEL = { live: 'Outcome???', win: 'Win', loss: 'Loss' };

// A read-only field in the same look as the bet page's inputs.
function Field({ label, value, className = '', placeholder = '—' }) {
  return (
    <div className={`bett-cell ${className}`}>
      <span className="bett-cell-label">{label}</span>
      <input type="text" className="bett-text-input" value={value} placeholder={placeholder} disabled readOnly />
    </div>
  );
}

function BetCard({ row }) {
  const settled = row.result === 'win' || row.result === 'loss';
  return (
    <div className="bett-row">
      <Field label="Pick" value={row.text} className="bett-cell-text" placeholder="(no pick text)" />
      {row.image ? (
        <div className="bett-cell bett-cell-image">
          <img src={row.image} alt="" className="bett-image-full" />
        </div>
      ) : (
        row.hasImage && <span className="bett-status-text">Loading photo…</span>
      )}
      <div className="bett-fields-row">
        <Field label="Bet" value={row.bet} placeholder="$0" />
        <Field label="To Win" value={row.toWin} placeholder="$0" />
        <Field label="Profit" value={settled ? String(Math.round(resultProfit(row) * 100) / 100) : ''} />
        <Field label="Odds" value={computeOdds(row)} />
      </div>
      <div className="bett-when-sport-row">
        <Field label="Sport" value={row.sport || 'NFL'} />
        <Field label="When" value={WHEN_LABEL[row.when] || WHEN_LABEL.pregame} />
        <Field label="Type" value={TYPE_LABEL[row.betType] || TYPE_LABEL.single} />
      </div>
      <div className="bett-sportsbook-tags-row">
        <Field label="Sportsbook" value={row.sportsbook} />
        <Field label="Tags" value={row.tags} />
      </div>
      {row.notes && <Field label="Notes" value={row.notes} className="bett-cell-notes" />}
      <div className="bett-toggle-row">
        <span className={`bett-toggle-btn bett-toggle-status bett-toggle-status-${row.status}`}>
          {row.status === 'open' ? 'Open' : 'Closed'}
        </span>
        <span className={`bett-toggle-btn bett-toggle-result bett-toggle-result-${row.result}`}>
          {RESULT_LABEL[row.result] || RESULT_LABEL.live}
        </span>
      </div>
    </div>
  );
}

// Pop-up for one day on the stats page: that day's bets in the bet page's
// layout, read-only. Gets the rows after the stats page's filters, so it
// always adds up to the number on the calendar.
function DayBetsModal({ dateKey, rows, onClose }) {
  const { dayName, dateLabel } = dateKeyInfo(dateKey);
  const total = sumProfit(rows);

  // Screenshots load on demand, same as on the bet page.
  useEffect(() => {
    loadImagesFor([dateKey]);
  }, [dateKey, rows]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="bett-lightbox bett-day-lightbox" onClick={onClose}>
      <div className="bett-open-bets-modal bett-day-modal" onClick={(e) => e.stopPropagation()}>
        <div className="bett-open-bets-header">
          <h2 className="bett-open-bets-title">
            {dayName} ({dateLabel}){' '}
            <span className={amountClass(total)}>{formatMoney(total)}</span>
          </h2>
          <button type="button" className="bett-day-remove" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="bett-day-modal-list">
          {rows.map((row) => (
            <BetCard key={row.id} row={row} />
          ))}
          {rows.length === 0 && <p className="bett-status-text">No bets.</p>}
        </div>
      </div>
    </div>
  );
}

export default DayBetsModal;
