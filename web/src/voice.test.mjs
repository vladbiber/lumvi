import assert from 'node:assert';
let last; globalThis.window = { SpeechRecognition: class { constructor() { last = this; } start() {} stop() { this.onend(); } } };
const { listen } = await import('./voice.js');
let ends = [], texts = [];
listen((t, f) => texts.push([t, f]), (e) => ends.push(e));
const a = last; a.onresult({ results: [Object.assign([{ transcript: 'salut' }], { isFinal: false })] });
a.onerror({ error: 'no-speech' }); a.onend();
assert.deepEqual(ends, [null], 'web: onerror+onend fire onEnd once');
listen((t) => texts.push(['B', t]), (e) => ends.push('B' + e));
a.onresult({ results: [Object.assign([{ transcript: 'vechi' }], { isFinal: true })] }); a.onend();
assert.equal(ends.length, 1, 'stale recognizer ignored');
assert.ok(!texts.some(([t]) => t === 'vechi'));
window.LumviAndroid = { listen() {}, stopListen() {} };
const got = []; listen(() => {}, (e) => got.push(e));
window.__jarvisListenEnd(''); window.__jarvisListenEnd('cod 5');
assert.deepEqual(got, [null], 'android end once');

