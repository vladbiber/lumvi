import { useEffect } from 'react';

const P = {
  more: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  board: 'M3 4h18v14H3zM7 8h3.5v3.5H7zM14 7.5h3v4.5h-3zM9 10.5l6-1M9 18l-2 3M15 18l2 3',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 15l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeoff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  label: 'M3 7h13l5 5-5 5H3z',
  string: 'M5 5.5a1.5 1.5 0 1 0 0 .1M19 5.5a1.5 1.5 0 1 0 0 .1M5 7c2 9 12 9 14 0',
  today: 'M12 3v2M12 19v2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M3 12h2M19 12h2M5.6 18.4 7 17M17 7l1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  notes: 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5',
  tasks: 'M4 6.5 6 8.5l3.5-4M4 13.5l2 2 3.5-4M13 7h7M13 14h7M4 19.5h16',
  cal: 'M4 6h16v15H4zM4 10h16M8 3v5M16 3v5',
  proj: 'M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4',
  clip: 'M9 4h6v3H9zM7 5.5H5V21h14V5.5h-2M8.5 12h7M8.5 16h5',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5 10 17 19 7',
  x: 'M6 6l12 12M18 6 6 18',
  cloud: 'M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6 9.5 4.3 4.3 0 0 0 7 18z',
  device: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.4c1.8.9 3 2.9 3 5.6',
  pin: 'M15 3l6 6-4 2-4 4 1 5-3 1-4-5-4 4M9 9l6 6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 2.7-1.1V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7h.1a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01',
  mail: 'M3 6h18v12H3zM3.5 6.5 12 13l8.5-6.5',
  send: 'M21 3 10 14M21 3l-7 18-4-7-7-4z',
  archive: 'M3 5h18v4H3zM5 9v10h14V9M10 13h4',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  google: 'M20 12.2c0-.6 0-1.1-.1-1.7H12v3.3h4.5a3.9 3.9 0 0 1-1.7 2.5v2h2.7c1.6-1.4 2.5-3.6 2.5-6.1zM12 20.5c2.3 0 4.2-.8 5.5-2.1l-2.7-2a5 5 0 0 1-7.5-2.7H4.5v2.1a8.5 8.5 0 0 0 7.5 4.7zM7.3 13.7a5 5 0 0 1 0-3.3V8.3H4.5a8.5 8.5 0 0 0 0 7.5zM12 6.9c1.3 0 2.5.4 3.4 1.3l2.5-2.5A8.5 8.5 0 0 0 4.5 8.3l2.8 2.1A5 5 0 0 1 12 6.9z',
};
export const Icon = ({ n, size = 20, ...r }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...r}>
    <path d={P[n]} />
  </svg>
);

export function Sheet({ open, onClose, children, title, wide }) {
  useEffect(() => {
    if (!open) return;
    const k = (e) => e.key === 'Escape' && onClose();
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'sheet' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-grab" />
        {title && <div className="sheet-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Închide"><Icon n="x" /></button></div>}
        {children}
      </div>
    </div>
  );
}

export const Where = ({ it, small }) => {
  const n = it.where === 'local' ? 'device' : it.shared ? 'users' : 'cloud';
  const label = it.where === 'local' ? 'Doar pe acest dispozitiv' : it.shared ? 'Comun pentru toate profilele' : 'Pe server';
  return <span className={'where w-' + n} title={label}><Icon n={n} size={small ? 14 : 16} />{!small && label}</span>;
};

export const Empty = ({ icon, title, text }) => (
  <div className="empty"><div className="empty-ic"><Icon n={icon} size={28} /></div><h3>{title}</h3>{text && <p>{text}</p>}</div>
);

export function Check({ done, onChange, label }) {
  return (
    <button className={'check' + (done ? ' on' : '')} onClick={(e) => { e.stopPropagation(); onChange(!done); }} aria-label={label} aria-pressed={done}>
      {done && <Icon n="check" size={14} strokeWidth="3" />}
    </button>
  );
}

export function Toast({ msg }) { return msg ? <div className="toast" role="status">{msg}</div> : null; }
