import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuick, fmtDue, addDays } from './util.js';

test('parseQuick', () => {
  const now = '2026-11-27'; // vineri
  assert.deepEqual(parseQuick('Sun la bancă mâine 14:30', now), { title: 'Sun la bancă', due: '2026-11-28T14:30' });
  assert.deepEqual(parseQuick('cumpără lapte', now), { title: 'cumpără lapte', due: null });
  assert.deepEqual(parseQuick('ședință luni', now), { title: 'ședință', due: '2026-11-30' });
  assert.deepEqual(parseQuick('raport vineri', now), { title: 'raport', due: '2026-12-04' });
  assert.deepEqual(parseQuick('meet 9:05', now), { title: 'meet', due: '2026-11-27T09:05' });
  assert.deepEqual(parseQuick('scor 25:99', now), { title: 'scor 25:99', due: null });
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(fmtDue('2026-11-28T08:00', now), 'Mâine · 08:00');
});
