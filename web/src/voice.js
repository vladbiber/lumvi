// Voice in/out: native bridge in the Android app, Web Speech API in Chrome.
const A = () => window.LumviAndroid;
const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition;

export const canListen = () => !!(A()?.listen || SR());

export function listen(onText, onEnd) {
  if (A()?.listen) {
    window.__jarvisHeard = onText;
    window.__jarvisListenEnd = (err) => { window.__jarvisHeard = null; onEnd(err); };
    A().listen();
    return () => A().stopListen();
  }
  const r = new (SR())();
  r.lang = 'ro-RO'; r.interimResults = true;
  r.onresult = (e) => { const x = e.results[e.results.length - 1]; onText(x[0].transcript, x.isFinal); };
  r.onerror = (e) => onEnd(e.error === 'no-speech' ? null : e.error);
  r.onend = () => onEnd(null);
  r.start();
  return () => r.stop();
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
  let stop = null, off = false;
  if (!server) return device(t, onEnd);
  server(t).then((blob) => {
    if (off) return;
    const url = URL.createObjectURL(blob), a = new Audio(url);
    const end = () => { URL.revokeObjectURL(url); onEnd(); };
    a.onended = a.onerror = end;
    stop = () => { a.pause(); end(); };
    return a.play();
  }).catch(() => { if (!off) stop = device(t, onEnd); });
  return () => { off = true; stop ? stop() : onEnd(); };
}
