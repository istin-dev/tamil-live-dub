/* Offscreen audio player — plays dub audio with pitch-preserving speed-up to fit time slots. */
let cur = null;
let token = 0;

function emit(reqId, event, extra = {}) {
  chrome.runtime.sendMessage({ target: 'bg-player', reqId, event, ...extra }).catch(() => {});
}

function stop() {
  token++;
  if (cur) {
    cur.audios.forEach((a) => {
      a.pause();
      a.removeAttribute('src');
    });
    const id = cur.reqId;
    cur = null;
    emit(id, 'ended', { interrupted: true });
  }
}

async function play(m) {
  stop();
  const my = ++token;
  const audios = (m.parts || []).map((p) => {
    const a = new Audio(p.url || `data:${p.mime || 'audio/mpeg'};base64,${p.b64}`);
    a.preload = 'auto';
    a.preservesPitch = true;
    a.volume = Math.max(0, Math.min(1, m.volume ?? 1));
    return a;
  });
  cur = { reqId: m.reqId, audios, idx: 0, started: false, paused: false };
  if (!audios.length) {
    cur = null;
    emit(m.reqId, 'ended');
    return;
  }
  await Promise.all(
    audios.map(
      (a) =>
        new Promise((r) => {
          if (a.readyState >= 1) return r();
          a.addEventListener('loadedmetadata', r, { once: true });
          a.addEventListener('error', r, { once: true });
          setTimeout(r, 4000);
        })
    )
  );
  if (my !== token) return;

  const dur = audios.reduce((s, a) => s + (isFinite(a.duration) ? a.duration : 0), 0);
  let rate = m.baseRate || 1;
  if (m.slot > 0 && dur > 0) rate = Math.min(m.maxRate || 1.5, Math.max(rate, dur / m.slot));
  audios.forEach((a) => {
    a.defaultPlaybackRate = rate;
    a.playbackRate = rate;
  });

  const playIdx = (i) => {
    if (my !== token || !cur) return;
    if (i >= audios.length) {
      const id = cur.reqId;
      cur = null;
      emit(id, 'ended');
      return;
    }
    cur.idx = i;
    const a = audios[i];
    a.onended = () => playIdx(i + 1);
    a.onerror = () => playIdx(i + 1);
    if (!cur.paused) a.play().catch(() => playIdx(i + 1));
  };
  cur.started = true;
  emit(m.reqId, 'started', { duration: dur, rate, overflow: m.slot ? dur / rate - m.slot : 0 });
  playIdx(0);
}

chrome.runtime.onMessage.addListener((m) => {
  if (!m || m.target !== 'offscreen') return;
  if (m.type === 'play') play(m);
  else if (m.type === 'stop') stop();
  else if (m.type === 'pause' && cur) {
    cur.paused = true;
    cur.audios[cur.idx]?.pause();
  } else if (m.type === 'resume' && cur) {
    cur.paused = false;
    if (cur.started) cur.audios[cur.idx]?.play().catch(() => {});
  }
});
