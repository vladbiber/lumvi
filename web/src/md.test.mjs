import test from 'node:test';
import assert from 'node:assert/strict';
import { blocks, inline } from './md.js';

test('markdown blocks', () => {
  const b = blocks('# Titlu\nUn rând\nal doilea\n\n- a\n- b\n2. doi\n3. trei\n\n```js\nx = 1\n```\n| A | B |\n|---|---|\n| 1 | 2 |\nfinal');
  assert.deepEqual(b.map((x) => x.t), ['h', 'p', 'ul', 'ol', 'code', 'table', 'p']);
  assert.equal(b[1].text, 'Un rând\nal doilea');
  assert.deepEqual(b[2].items, ['a', 'b']);
  assert.equal(b[3].start, 2);
  assert.equal(b[4].text, 'x = 1');
  assert.deepEqual(b[5].rows, [['A', 'B'], ['1', '2']]);
  assert.deepEqual(blocks('- doar | pipe |'), [{ t: 'ul', items: ['doar | pipe |'], start: 1 }]);
});

test('markdown inline, only http links', () => {
  assert.deepEqual(inline('**gata** cu `x` și *asta*, vezi [site](https://a.ro/x) sau https://b.ro.'), [
    { t: 'b', v: 'gata' }, { t: 'text', v: ' cu ' }, { t: 'code', v: 'x' }, { t: 'text', v: ' și ' }, { t: 'i', v: 'asta' },
    { t: 'text', v: ', vezi ' }, { t: 'a', v: 'site', href: 'https://a.ro/x' }, { t: 'text', v: ' sau ' }, { t: 'a', v: 'https://b.ro', href: 'https://b.ro' }, { t: 'text', v: '.' },
  ]);
  assert.deepEqual(inline('[x](javascript:alert(1))'), [{ t: 'text', v: '[x](javascript:alert(1))' }]);
  assert.deepEqual(inline('2 * 3 * 4'), [{ t: 'text', v: '2 * 3 * 4' }]);
});
