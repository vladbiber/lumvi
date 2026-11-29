// Voice in/out: native bridge in the Android app, Web Speech API in Chrome.
const A = () => window.LumviAndroid;
const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition;

export const canListen = () => !!(A()?.listen || SR());

// onEnd fires exactly once per session; late callbacks from an older session are dropped
let session = 0;
export function listen(onText, onEnd) {
  const id = ++session;
  let done = false;
  const live = () => id === session && !done;
  const end = (err) => { if (!live()) return; done = true; onEnd(err || null); };
  const heard = (t, fin) => { if (live() && t) onText(t, fin); };
  if (A()?.listen) {
    window.__jarvisHeard = heard;
    window.__jarvisListenEnd = end;
    A().listen();
    return () => { if (live()) A().stopListen(); };
  }
  const r = new (SR())();
  r.lang = 'ro-RO'; r.interimResults = true;
  r.onresult = (e) => { const x = e.results[e.results.length - 1]; heard(x[0].transcript, x.isFinal); };
  r.onerror = (e) => end(['no-speech', 'aborted'].includes(e.error) ? null : e.error);
  r.onend = () => end(null);
  try { r.start(); } catch (e) { end(e.message); }
  return () => { try { r.stop(); } catch { end(null); } };
}

const clean = (t) => t.replace(/```[\s\S]*?```/g, ' ').replace(/[*_#`>|]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, '').slice(0, 900);

function device(t, onEnd) {
  if (A()?.speak) { window.__jarvisSpoke = onEnd; A().speak(t); return () => A().hush(); }
  if (!window.speechSynthesis) { onEnd(); return () => {}; }
  const u = new SpeechSynthesisUtterance(t);
  u.lang = 'ro-RO';
  u.voice = speechSynthesis.getVoices().find((v) => v.lang?.startsWith('ro')) || null;
  u.onend = u.onerror = () => onEnd();
  speechSynthesis.cancel(); speechSynthesis.speak(u);
  return () => speechSynthesis.cancel();
}

// server voice (Piper, Romanian) when given, device voice if it fails
export function speak(text, onEnd, server) {
  const t = clean(text);
  let stop = null, off = false, fired = false;
  const once = () => { if (!fired) { fired = true; onEnd(); } };
  onEnd = once;
  if (!server) return device(t, onEnd);
  server(t).then((blob) => {
    if (off) return;
    const url = URL.createObjectURL(blob), a = new Audio(url);
    const end = () => { URL.revokeObjectURL(url); onEnd(); };
    a.onended = a.onerror = end;
    stop = () => { a.pause(); end(); };
    return a.play().catch(() => { if (!off && !fired) { URL.revokeObjectURL(url); stop = device(t, onEnd); } });
  }).catch(() => { if (!off) stop = device(t, onEnd); });
  return () => { off = true; if (stop) stop(); onEnd(); };
}
