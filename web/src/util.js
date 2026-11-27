export const today = (d = new Date()) => d.toLocaleDateString('sv-SE');
export const addDays = (iso, n) => { const d = new Date(iso.slice(0, 10) + 'T12:00:00'); d.setDate(d.getDate() + n); return today(d); };
const DOW = ['dum.', 'lun.', 'mar.', 'mie.', 'joi', 'vin.', 'sâm.'];
const MON = ['ian.', 'feb.', 'mar.', 'apr.', 'mai', 'iun.', 'iul.', 'aug.', 'sept.', 'oct.', 'nov.', 'dec.'];
export const MONTHS = ['Ianuarie', 'Februarie', 'Martie', 'Aprilie', 'Mai', 'Iunie', 'Iulie', 'August', 'Septembrie', 'Octombrie', 'Noiembrie', 'Decembrie'];

export function fmtDay(iso, now = today()) {
  const d = iso.slice(0, 10);
  if (d === now) return 'Azi';
  if (d === addDays(now, 1)) return 'Mâine';
  if (d === addDays(now, -1)) return 'Ieri';
  const x = new Date(d + 'T12:00:00');
  return `${DOW[x.getDay()]} ${x.getDate()} ${MON[x.getMonth()]}`;
}
export const fmtDue = (due, now) => due ? fmtDay(due, now) + (due.includes('T') ? ' · ' + due.slice(11, 16) : '') : '';

export function ago(iso, now = Date.now()) {
  if (!iso) return '';
  const s = (now - new Date(iso).getTime()) / 1000;
  if (s < 3600) return `acum ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `acum ${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86400);
  if (d < 31) return d === 1 ? 'ieri' : `acum ${d} zile`;
  const m = Math.round(d / 30);
  return m === 1 ? 'acum o lună' : m < 12 ? `acum ${m} luni` : 'acum peste un an';
}

export function left(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

// "Sun la bancă mâine 14:30" -> { title: 'Sun la bancă', due: '<tomorrow>T14:30' }
const WEEK = { luni: 1, marti: 2, miercuri: 3, joi: 4, vineri: 5, sambata: 6, duminica: 0 };
const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export function parseQuick(text, now = today()) {
  let t = ' ' + text + ' ', day = null, time = null;
  t = t.replace(/\s(\d{1,2})[:.](\d{2})(?=\s)/, (_, h, m) => { if (+h < 24 && +m < 60) { time = h.padStart(2, '0') + ':' + m; return ' '; } return _; });
  t = t.replace(/\s(azi|astazi|astăzi|mâine|maine|poimâine|poimaine|luni|marți|marti|miercuri|joi|vineri|sâmbătă|sambata|duminică|duminica)(?=\s)/i, (_, w) => {
    const f = fold(w);
    if (f === 'azi' || f === 'astazi') day = now;
    else if (f === 'maine') day = addDays(now, 1);
    else if (f === 'poimaine') day = addDays(now, 2);
    else { const cur = new Date(now + 'T12:00:00').getDay(); day = addDays(now, ((WEEK[f] - cur + 7) % 7) || 7); }
    return ' ';
  });
  if (time && !day) day = now;
  return { title: t.trim().replace(/\s+/g, ' '), due: day ? day + (time ? 'T' + time : '') : null };
}
