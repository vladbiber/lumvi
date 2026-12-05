// Tiny markdown for Jarvis answers: returns plain data, rendered by jarvis.jsx without innerHTML.
const LIST = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/, ROW = /^\s*\|.*\|\s*$/, SEP = /^\s*\|?[\s:|-]+\|?\s*$/;

export function blocks(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n'), out = [];
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      out.push({ t: 'code', text: code.join('\n') }); i++;
    } else if (/^#{1,6}\s/.test(l)) { out.push({ t: 'h', text: l.replace(/^#+\s*/, '') }); i++; }
    else if (LIST.test(l)) {
      const ol = !!LIST.exec(l)[1], items = [];
      for (let m; i < lines.length && (m = LIST.exec(lines[i])) && !!m[1] === ol; i++) items.push(m[2]);
      out.push({ t: ol ? 'ol' : 'ul', items, start: ol ? +LIST.exec(l)[1] : 1 });
    } else if (ROW.test(l) && SEP.test(lines[i + 1] || '') && lines[i + 1].includes('-')) {
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const rows = [cells(l)];
      for (i += 2; i < lines.length && ROW.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push({ t: 'table', rows });
    } else if (!l.trim()) i++;
    else {
      const p = [];
      for (; i < lines.length && lines[i].trim() && !/^\s*```|^#{1,6}\s/.test(lines[i]) && !LIST.test(lines[i]) && !(ROW.test(lines[i]) && SEP.test(lines[i + 1] || '')); i++) p.push(lines[i]);
      out.push({ t: 'p', text: p.join('\n') });
    }
  }
  return out;
}

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s][^*]*?)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"»”])/g;
export function inline(s) {
  const out = []; let last = 0;
  for (const m of String(s).matchAll(INLINE)) {
    if (m.index > last) out.push({ t: 'text', v: s.slice(last, m.index) });
    if (m[1]) out.push({ t: 'code', v: m[1] });
    else if (m[2]) out.push({ t: 'b', v: m[2] });
    else if (m[3]) out.push({ t: 'i', v: m[3] });
    else if (m[4]) out.push({ t: 'a', v: m[4], href: m[5] });
    else out.push({ t: 'a', v: m[6], href: m[6] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: 'text', v: s.slice(last) });
  return out;
}
