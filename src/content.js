/* Tamil Live Dub — content script: finds the video, gets captions (or listens live),
   translates ahead of playback and plays the Tamil voice in sync. */
(() => {
  if (window.__tldLoaded) return;
  window.__tldLoaded = true;

  const IS_YT = /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname);
  const FRAME = Math.random().toString(36).slice(2, 7);
  const RETRANSLATE_KEYS = ['style', 'subtitleScript', 'translator', 'keepTerms'];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let S = { ...TLD_DEFAULTS };
  tldGetSettings().then((v) => (S = v));

  const st = {
    active: false,
    video: null,
    mode: null, // captions | track | live
    segs: [],
    segSeq: 0,
    cursor: 0,
    speakingId: null,
    speakingSeg: null,
    speakDeadline: 0,
    idSeq: 0,
    translating: false,
    ducked: false,
    savedVol: 1,
    slowed: false,
    savedRate: 1,
    autoPaused: false,
    autoPausedAt: 0,
    selfPlay: false,
    waitingSeg: null,
    status: '',
    err: false,
    engine: '',
    videoKey: '',
    timers: [],
    track: null,
    trackSeen: 0,
    live: null,
    liveSub: null,
    userStopped: false
  };

  const send = (msg) =>
    new Promise((res) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => {
          const err = chrome.runtime.lastError;
          res(r || { ok: false, error: (err && err.message) || 'No response' });
        });
      } catch (e) {
        res({ ok: false, error: e.message });
      }
    });

  /* ================= settings changes ================= */
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [k, { newValue }] of Object.entries(changes)) S[k] = newValue === undefined ? TLD_DEFAULTS[k] : newValue;
    if (!st.active) return;
    applyLook();
    if (Object.keys(changes).some((k) => RETRANSLATE_KEYS.includes(k))) {
      for (const s of st.segs) if (s.status !== 'pending' && !s.native) { s.status = 'new'; s.tries = 0; s.pf = false; }
    }
  });

  /* ================= video helpers ================= */
  function findVideo() {
    let best = null, area = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      const a = r.width * r.height;
      if (r.width >= 160 && r.height >= 90 && a > area) { best = v; area = a; }
    }
    return best;
  }

  function currentVideoKey() {
    if (IS_YT) {
      const u = new URL(location.href);
      return u.searchParams.get('v') || location.pathname;
    }
    return location.href.split('#')[0] + '|' + (st.video ? st.video.currentSrc : '');
  }

  const onPause = () => {
    if (st.autoPaused) return;
    send({ type: 'pause' });
  };
  const onPlay = () => {
    if (st.autoPaused && !st.selfPlay) {
      // user pressed play while we waited: don't wait for this line
      st.autoPaused = false;
      if (st.waitingSeg) st.waitingSeg.spoken = true;
    }
    st.selfPlay = false;
    send({ type: 'resume' });
  };
  const onSeeking = () => {
    send({ type: 'stop' });
    st.speakingId = null;
    st.speakingSeg = null;
    duck(false);
    setSlow(false);
    const t = st.video.currentTime;
    for (const s of st.segs) s.spoken = s.end < t;
    st.cursor = 0;
  };
  const onMeta = () => {
    const k = currentVideoKey();
    if (k !== st.videoKey) { st.videoKey = k; resetForNewVideo(); }
  };

  function attachVideo(v) {
    st.video = v;
    st.savedVol = v.volume;
    v.addEventListener('pause', onPause);
    v.addEventListener('play', onPlay);
    v.addEventListener('seeking', onSeeking);
    v.addEventListener('loadedmetadata', onMeta);
  }
  function detachVideo() {
    const v = st.video;
    if (!v) return;
    v.removeEventListener('pause', onPause);
    v.removeEventListener('play', onPlay);
    v.removeEventListener('seeking', onSeeking);
    v.removeEventListener('loadedmetadata', onMeta);
  }

  function duck(on) {
    const v = st.video;
    if (!v) return;
    if (on && !st.ducked) {
      st.savedVol = v.volume;
      v.volume = Math.max(0, Math.min(1, st.savedVol * S.duck));
      st.ducked = true;
    } else if (!on && st.ducked) {
      v.volume = st.savedVol;
      st.ducked = false;
    }
  }

  // on = true → 0.85×, or a number = exact slow-down factor (e.g. 0.75)
  function setSlow(on) {
    const v = st.video;
    if (!v) return;
    if (on && S.smartSync) {
      const f = typeof on === 'number' ? Math.max(0.7, Math.min(1, on)) : 0.85;
      if (!st.slowed) st.savedRate = v.playbackRate;
      const target = Math.max(0.5, st.savedRate * f);
      if (!st.slowed || target < v.playbackRate) v.playbackRate = target;
      st.slowed = true;
    } else if (!on && st.slowed) {
      v.playbackRate = st.savedRate;
      st.slowed = false;
    }
  }

  /* ================= overlay UI ================= */
  let ui = null;
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function buildUI() {
    if (ui) return;
    const root = el('div', 'tld-root');
    const pill = el('div', 'tld-pill');
    const dot = el('span', 'tld-dot');
    const label = el('span', 'tld-label', 'தமிழ்');
    const status = el('span', 'tld-status');
    const x = el('button', 'tld-x', '✕');
    x.title = 'Stop Tamil dub';
    x.addEventListener('click', (e) => { e.stopPropagation(); st.userStopped = true; stop(); });
    pill.append(dot, label, status, x);
    const sub = el('div', 'tld-sub');
    root.append(pill, sub);
    ui = { root, pill, dot, status, sub, lastSub: '', idleTimer: 0 };
    document.documentElement.appendChild(root);
    applyLook();
  }
  function applyLook() {
    if (!ui) return;
    ui.root.style.setProperty('--tld-size', (S.subSize || 24) + 'px');
    ui.sub.style.display = S.showSubs ? '' : 'none';
    document.documentElement.classList.toggle('tld-hide-cc', !!S.hideOriginalCaptions);
  }
  function positionUI() {
    if (!ui || !st.video) return;
    const fs = document.fullscreenElement;
    const parent = fs && fs !== st.video && fs.contains(st.video) ? fs : document.documentElement;
    if (ui.root.parentNode !== parent) parent.appendChild(ui.root);
    const r = st.video.getBoundingClientRect();
    Object.assign(ui.root.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  }
  function setStatus(text, isErr = false) {
    st.status = text;
    st.err = isErr;
    if (!ui) return;
    ui.status.textContent = text;
    ui.dot.className = 'tld-dot' + (isErr ? ' err' : st.speakingId ? ' on' : '');
    ui.pill.classList.remove('tld-idle');
    clearTimeout(ui.idleTimer);
    if (!isErr) ui.idleTimer = setTimeout(() => ui && ui.pill.classList.add('tld-idle'), 5000);
  }
  function showSub(item) {
    if (!ui) return;
    let ta = '', tl = '';
    if (item) {
      if (S.subtitleScript === 'tanglish') ta = item.tl || item.ta;
      else {
        ta = item.ta;
        if (S.subtitleScript === 'both') tl = item.tl || '';
      }
    }
    const key = ta + '|' + tl;
    if (key === ui.lastSub) return;
    ui.lastSub = key;
    ui.sub.textContent = '';
    if (!ta) return;
    ui.sub.append(el('span', 'ta', ta));
    if (tl) ui.sub.append(el('span', 'tl', tl));
  }

  /* ================= caption parsing ================= */
  function decodeEntities(s) {
    return String(s || '')
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      .replace(/<[^>]+>/g, '');
  }
  function parseTs(s) {
    return s.split(':').map(parseFloat).reduce((a, b) => a * 60 + b, 0);
  }
  function parseCaptionText(text) {
    text = String(text || '').trim();
    const out = [];
    if (text.startsWith('{')) {
      const j = JSON.parse(text);
      for (const ev of j.events || []) {
        if (!ev.segs) continue;
        const t = ev.segs.map((x) => x.utf8 || '').join('').replace(/\n/g, ' ').trim();
        if (!t) continue;
        const start = (ev.tStartMs || 0) / 1000;
        out.push({ start, end: start + (ev.dDurationMs || 2000) / 1000, text: t });
      }
    } else if (text.startsWith('WEBVTT')) {
      for (const b of text.replace(/\r/g, '').split(/\n\n+/)) {
        const lines = b.split('\n');
        const i = lines.findIndex((l) => l.includes('-->'));
        if (i < 0) continue;
        const [a, c] = lines[i].split('-->').map((x) => x.trim().split(/\s+/)[0]);
        const t = decodeEntities(lines.slice(i + 1).join(' ')).trim();
        if (t) out.push({ start: parseTs(a), end: parseTs(c), text: t });
      }
    } else if (text.startsWith('<')) {
      const doc = new DOMParser().parseFromString(text, 'text/xml');
      doc.querySelectorAll('text').forEach((n) => {
        const start = +n.getAttribute('start') || 0;
        out.push({ start, end: start + (+n.getAttribute('dur') || 2), text: decodeEntities(n.textContent) });
      });
      if (!out.length)
        doc.querySelectorAll('p').forEach((n) => {
          const start = (+n.getAttribute('t') || 0) / 1000;
          const t = decodeEntities(n.textContent).trim();
          if (t) out.push({ start, end: start + (+n.getAttribute('d') || 2000) / 1000, text: t });
        });
    }
    return out;
  }
  function normalizeCues(cues) {
    const c = cues
      .map((x) => ({ ...x, text: x.text.replace(/\[[^\]]*\]|♪+/g, ' ').replace(/\s+/g, ' ').trim() }))
      .filter((x) => x.text && /[\p{L}\p{N}]/u.test(x.text))
      .sort((a, b) => a.start - b.start);
    for (let i = 0; i < c.length - 1; i++) if (c[i + 1].start > c[i].start) c[i].end = Math.min(c[i].end, c[i + 1].start);
    return c;
  }
  function mergeCues(cues) {
    const out = [];
    let cur = null;
    for (const c of cues) {
      if (
        cur &&
        c.start - cur.end < 0.5 &&
        c.end - cur.start < 5 &&
        !/[.!?。]["')]?$/.test(cur.text) &&
        cur.text.length + c.text.length < 150
      ) {
        cur.text += ' ' + c.text;
        cur.end = Math.max(cur.end, c.end);
      } else {
        if (cur) out.push(cur);
        cur = { ...c };
      }
    }
    if (cur) out.push(cur);
    return out;
  }
  function addCues(raw, lang) {
    const native = /^ta/i.test(lang || '');
    const t = st.video ? st.video.currentTime : 0;
    for (const c of mergeCues(normalizeCues(raw))) {
      st.segs.push({
        id: ++st.segSeq, start: c.start, end: c.end, text: c.text,
        ta: native ? c.text : '', tl: '', status: native ? 'done' : 'new', native,
        spoken: c.end < t, tries: 0, pf: false
      });
    }
    st.segs.sort((a, b) => a.start - b.start);
    st.cursor = 0;
  }

  /* ================= caption sources ================= */
  function ytCall(type, payload = {}, timeout = 3000) {
    return new Promise((res) => {
      const nonce = Math.random().toString(36).slice(2);
      const on = (e) => {
        if (e.source !== window || !e.data || e.data.__tldRes !== nonce) return;
        window.removeEventListener('message', on);
        res(e.data.data);
      };
      window.addEventListener('message', on);
      window.postMessage({ __tldReq: true, nonce, type, ...payload }, '*');
      setTimeout(() => { window.removeEventListener('message', on); res(null); }, timeout);
    });
  }

  const captured = new Map();
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__tld !== 'timedtext') return;
    if (e.data.text && e.data.text.length > 30) captured.set(e.data.v || '?', e.data);
  });
  function waitCaptured(v, ms) {
    return new Promise((res) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const c = captured.get(v);
        if (c || Date.now() - t0 > ms) { clearInterval(iv); res(c || null); }
      }, 250);
    });
  }

  function pickTrack(tracks) {
    const manual = tracks.filter((t) => t.kind !== 'asr');
    return (
      manual.find((t) => /^ta/i.test(t.lang)) ||
      manual.find((t) => /^en/i.test(t.lang)) ||
      manual[0] ||
      tracks.find((t) => /^en/i.test(t.lang)) ||
      tracks[0]
    );
  }

  async function getYouTubeCues() {
    const want = new URL(location.href).searchParams.get('v');
    let info = null;
    for (let i = 0; i < 6; i++) {
      info = await ytCall('tracks');
      if (info && (!want || !info.videoId || info.videoId === want)) break;
      await sleep(500);
    }
    if (!info || !info.tracks || !info.tracks.length) return null;
    const tr = pickTrack(info.tracks);
    const vid = info.videoId || want || '?';

    let c = captured.get(vid);
    let text = c ? c.text : '';
    let lang = c ? c.tlang || c.lang : tr.lang;
    if (!text) {
      try {
        const r = await fetch(tr.baseUrl + '&fmt=json3', { credentials: 'include' });
        text = await r.text();
        lang = tr.lang;
      } catch (_) {}
    }
    if (!text || text.length < 30) {
      setStatus('Loading captions from player…');
      ytCall('enable', { lang: tr.lang });
      c = await waitCaptured(vid, 9000);
      if (c) { text = c.text; lang = c.tlang || c.lang || tr.lang; }
    }
    if (!text) return null;
    const cues = parseCaptionText(text);
    return cues.length ? { cues, lang } : null;
  }

  function cuesFromTrack(t, from = 0) {
    return [...t.cues].slice(from).map((c) => ({ start: c.startTime, end: c.endTime, text: decodeEntities(c.text || '') }));
  }
  async function getTextTrackCues() {
    const v = st.video;
    const list = [...(v.textTracks || [])].filter((t) => t.kind === 'subtitles' || t.kind === 'captions');
    if (!list.length) return null;
    const pick =
      list.find((t) => /^ta/i.test(t.language)) || list.find((t) => t.mode === 'showing') ||
      list.find((t) => /^en/i.test(t.language)) || list[0];
    if (pick.mode === 'disabled' || (pick.mode === 'showing' && S.hideOriginalCaptions)) pick.mode = 'hidden';
    for (let i = 0; i < 24 && !(pick.cues && pick.cues.length); i++) await sleep(250);
    if (!pick.cues || !pick.cues.length) return null;
    st.track = pick;
    st.trackSeen = pick.cues.length;
    return { lang: pick.language || '', cues: cuesFromTrack(pick) };
  }

  async function loadSource() {
    const key = st.videoKey;
    let res = null;
    setStatus('Finding captions…');
    try {
      if (IS_YT) res = await getYouTubeCues();
      if (res) st.mode = 'captions';
      if (!res) { res = await getTextTrackCues(); if (res) st.mode = 'track'; }
    } catch (e) {
      console.warn('[Tamil Live Dub]', e);
    }
    if (!st.active || key !== st.videoKey) return;
    if (res && res.cues.length) {
      addCues(res.cues, res.lang);
      setStatus(/^ta/i.test(res.lang) ? `Tamil captions found · ${st.segs.length} lines` : `Captions (${res.lang || '?'}) · translating…`);
      return;
    }
    if (S.liveListen && (S.geminiKey || S.openaiKey)) { st.mode = 'live'; startLive(); return; }
    setStatus('No captions here. Add a Gemini or OpenAI key in Settings to use Live Listen.', true);
  }

  /* ================= translation pump ================= */
  async function translatePump() {
    if (!st.active || !st.video) return;
    const v = st.video;
    const t = v.currentTime;

    // live-updating <track> cues (e.g. live streams)
    if (st.track && st.track.cues && st.track.cues.length > st.trackSeen) {
      addCues(cuesFromTrack(st.track, st.trackSeen), st.track.language);
      st.trackSeen = st.track.cues.length;
    }

    // watchdog: never hold the video paused too long
    if (st.autoPaused && Date.now() - st.autoPausedAt > 15000) {
      st.autoPaused = false;
      if (st.waitingSeg) st.waitingSeg.spoken = true;
      st.selfPlay = true;
      v.play().catch(() => {});
    }

    // prefetch voice for the next few ready lines
    let pf = 0;
    for (let i = st.cursor; i < st.segs.length && pf < 4; i++) {
      const s = st.segs[i];
      if (s.start > t + 60) break;
      if (s.status === 'done' && !s.spoken && !s.pf && s.ta) { s.pf = true; pf++; send({ type: 'prefetch', text: s.ta }); }
    }

    if (st.translating || st.mode === 'live') return;
    const batch = [];
    let firstIdx = -1;
    for (let i = 0; i < st.segs.length; i++) {
      const s = st.segs[i];
      if (s.status !== 'new' || s.end < t - 1) continue;
      if (s.start > t + (S.lookahead || 150)) break;
      if (firstIdx < 0) firstIdx = i;
      batch.push(s);
      if (batch.length >= (batch.length && s.start < t + 20 ? 8 : 14)) break;
    }
    if (!batch.length) return;

    st.translating = true;
    batch.forEach((s) => (s.status = 'pending'));
    const previous = st.segs
      .slice(Math.max(0, firstIdx - 6), firstIdx)
      .filter((s) => s.status === 'done')
      .slice(-3)
      .map((s) => ({ source: s.text, tamil: s.ta }));
    const title = document.title.replace(/\s*-\s*YouTube\s*$/, '').replace(/^\(\d+\)\s*/, '');
    try {
      const r = await send({ type: 'translate', texts: batch.map((s) => s.text), ctx: { title, previous } });
      if (!r.ok) throw new Error(r.error);
      r.lines.forEach((l, i) => {
        const s = batch[i];
        s.ta = String(l.ta || '').trim();
        s.tl = String(l.tl || '').trim();
        s.status = s.ta ? 'done' : 'empty';
      });
      st.engine = r.engine;
      const done = st.segs.filter((s) => s.status === 'done').length;
      setStatus(r.warning ? r.warning : `Dubbing · ${done}/${st.segs.length} lines ready · ${engineName(r.engine)}`, !!r.warning);
    } catch (e) {
      batch.forEach((s) => (s.status = ++s.tries >= 3 ? 'err' : 'new'));
      setStatus('Translate error: ' + e.message, true);
      await sleep(1500);
    } finally {
      st.translating = false;
    }
  }
  const engineName = (e) => ({ gemini: 'Gemini', openai: 'OpenAI', google: 'Google free' }[e] || e || '');

  /* ================= playback sync ================= */
  function segAt(t) {
    let lo = 0, hi = st.segs.length - 1, ans = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (st.segs[m].start <= t) { ans = m; lo = m + 1; } else hi = m - 1;
    }
    return ans < 0 ? null : st.segs[ans];
  }

  function tick() {
    const v = st.video;
    if (!st.active || !v) return;
    if (!v.isConnected) {
      const nv = findVideo();
      if (nv && nv !== v) { detachVideo(); attachVideo(nv); }
      return;
    }
    const t = v.currentTime;

    // subtitles
    if (st.mode === 'live') showSub(st.liveSub && performance.now() < st.liveSub.until ? st.liveSub : null);
    else {
      let cur = st.speakingSeg;
      if (!cur) {
        const s = segAt(t);
        if (s && t < s.end + 0.6 && s.status === 'done') cur = s;
      }
      showSub(cur);
    }
    if (ui) ui.dot.className = 'tld-dot' + (st.err ? ' err' : st.speakingId ? ' on' : '');

    if (st.speakingId && Date.now() > st.speakDeadline) { st.speakingId = null; st.speakingSeg = null; duck(false); }
    if (st.mode === 'live') return;
    if (v.paused && !st.autoPaused) return;

    // find next due line
    let due = null;
    while (st.cursor < st.segs.length) {
      const s = st.segs[st.cursor];
      if (s.spoken) { st.cursor++; continue; }
      // start early by the measured voice start-up delay so speech lands on time
      if (s.start > t + Math.min(0.8, st.latency || 0.15) * (v.playbackRate || 1)) break;
      if (t > s.end + 1.2 && !st.autoPaused) { s.spoken = true; st.cursor++; continue; }
      due = s;
      break;
    }
    if (!due) { if (st.slowed && !st.speakingId) setSlow(false); return; }

    if (st.speakingId) {
      // previous line is still talking: let video breathe
      if (S.smartSync && st.speakingSeg && t > (st.speakingSeg.slotEnd || 0)) setSlow(true);
      return;
    }
    if (due.status !== 'done') {
      if (due.status === 'err' || due.status === 'empty') { due.spoken = true; return; }
      if (S.waitForDub && !v.paused && !st.autoPaused) {
        st.waitingSeg = due;
        st.autoPaused = true;
        st.autoPausedAt = Date.now();
        v.pause();
        setStatus('⏳ Preparing Tamil dub…');
      }
      return;
    }
    if (st.autoPaused) {
      st.autoPaused = false;
      st.waitingSeg = null;
      st.selfPlay = true;
      v.play().catch(() => {});
    }
    if (!due.ta.trim()) { due.spoken = true; return; }
    speakSeg(due, t);
  }

  function speakSeg(seg, t) {
    const idx = st.segs.indexOf(seg);
    const next = st.segs[idx + 1];
    const slotEnd = next ? Math.max(next.start, seg.start + 0.8) : seg.end + 1.5;
    const slot = Math.max(0.8, (slotEnd - t) / (st.video.playbackRate || 1));
    seg.spoken = true;
    seg.slotEnd = slotEnd;
    const id = `${FRAME}-${++st.idSeq}`;
    st.speakingId = id;
    st.speakingSeg = seg;
    st.speakDeadline = Date.now() + (slot * 2.5 + 15) * 1000;
    st.speakSentAt = performance.now();
    st.speakSlot = slot;
    send({ type: 'speak', id, text: seg.ta, slot }).then((r) => {
      if (!r.ok && st.speakingId === id) {
        st.speakingId = null;
        st.speakingSeg = null;
        setStatus('Voice error: ' + r.error, true);
      }
    });
    // keep the next lines' voice ready
    for (let k = idx + 1, n = 0; k < st.segs.length && n < 2; k++) {
      const s = st.segs[k];
      if (s.status === 'done' && s.ta && !s.pf) { s.pf = true; n++; send({ type: 'prefetch', text: s.ta }); }
    }
  }

  function onDubEvent(m) {
    if (m.id !== st.speakingId) return;
    if (m.event === 'started') {
      duck(true);
      if (st.video && st.video.paused && !st.autoPaused) send({ type: 'pause' });
      // learn the voice start-up delay (moving average)
      if (st.speakSentAt) {
        const lat = (performance.now() - st.speakSentAt) / 1000;
        st.latency = st.latency ? st.latency * 0.7 + lat * 0.3 : lat;
        st.speakSentAt = 0;
      }
      // Tamil line longer than its slot even at max speed → slow the video just enough
      if (st.mode !== 'live' && m.overflow > 0.25 && st.speakSlot > 0) {
        setSlow(st.speakSlot / (st.speakSlot + m.overflow));
      }
    } else if (m.event === 'ended') {
      st.speakingId = null;
      st.speakingSeg = null;
      if (m.error) setStatus('Voice error: ' + m.error, true);
      setTimeout(() => { if (!st.speakingId) duck(false); }, 350);
      if (st.slowed) setSlow(false);
      if (st.mode === 'live') liveNext();
    }
  }

  /* ================= Live Listen (no captions) ================= */
  function toB64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function toWav16k(audio) {
    const rate = 16000;
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * rate)), rate);
    const src = off.createBufferSource();
    src.buffer = audio;
    src.connect(off.destination);
    src.start();
    const pcm = (await off.startRendering()).getChannelData(0);
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    const rms = Math.sqrt(sum / pcm.length);
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const dv = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
    return { wav: toB64(new Uint8Array(buf)), rms };
  }
  function recordFor(stream, ms) {
    return new Promise((res) => {
      let rec;
      try { rec = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' }); } catch (_) { return res(null); }
      const chunks = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => res(chunks.length ? new Blob(chunks, { type: 'audio/webm' }) : null);
      rec.start();
      setTimeout(() => { try { if (rec.state !== 'inactive') rec.stop(); } catch (_) { res(null); } }, ms);
    });
  }
  async function startLive() {
    let stream;
    try {
      stream = st.video.captureStream ? st.video.captureStream() : st.video.mozCaptureStream();
    } catch (e) {
      setStatus('Live Listen can’t capture this video’s audio (protected/DRM site).', true);
      return;
    }
    const live = (st.live = { stream, queue: [], prev: [], seq: 0, stopped: false, ctx: new AudioContext(), rpm: 0 });
    setStatus('🎧 Live Listen: listening…');
    while (st.active && st.live === live && !live.stopped) {
      if (st.video.paused) { await sleep(400); continue; }
      const tracks = live.stream.getAudioTracks();
      if (!tracks.length) { await sleep(500); continue; }
      const blob = await recordFor(new MediaStream(tracks), liveChunkMs(live));
      if (blob && !live.stopped) processChunk(live, blob, ++live.seq, Date.now());
    }
  }
  // Fit clip length to the API's requests-per-minute limit (free Gemini ≈ 5/min → ~13 s clips)
  function liveChunkMs(live) {
    const base = S.liveChunk || 6000;
    const usesGemini = S.geminiKey && S.translator !== 'openai';
    const rpm = usesGemini ? Number(S.geminiRpm) || live.rpm : 0;
    return rpm ? Math.min(30000, Math.max(base, Math.ceil((60000 / rpm) * 1.1))) : base;
  }
  async function processChunk(live, blob, seq, capturedAt) {
    try {
      const audio = await live.ctx.decodeAudioData(await blob.arrayBuffer());
      const { wav, rms } = await toWav16k(audio);
      if (rms < 0.004) return; // silence
      const title = document.title.replace(/\s*-\s*YouTube\s*$/, '');
      const r = await send({ type: 'listen', wav, ctx: { title, previous: live.prev.slice(-3) } });
      if (!r.ok) throw new Error(r.error);
      if (r.rpm) live.rpm = r.rpm;
      if (live.stopped || !r.ta || !r.ta.trim()) return;
      if (Date.now() - capturedAt > liveChunkMs(live) * 2 + 20000) return; // too late to be useful
      live.prev.push({ source: r.source || '', tamil: r.ta });
      live.queue.push({ ta: r.ta, tl: r.tl || '', seq });
      live.queue.sort((a, b) => a.seq - b.seq);
      while (live.queue.length > 3) live.queue.shift();
      setStatus(`🎧 Live Listen (no captions) · ~${Math.round((Date.now() - capturedAt) / 1000 + liveChunkMs(live) / 1000)}s behind · ${engineName(r.engine)}`);
      liveNext();
    } catch (e) {
      const m = /quota|rate|429|busy/i.test(e.message);
      if (m) live.rpm = live.rpm || 5;
      setStatus(m ? '🎧 ' + e.message + ' — slowing down…' : 'Live Listen error: ' + e.message, true);
    }
  }
  function liveNext() {
    const live = st.live;
    if (!live || st.speakingId || !live.queue.length) return;
    const item = live.queue.shift();
    st.liveSub = { ta: item.ta, tl: item.tl, until: performance.now() + 9000 };
    const id = `${FRAME}-${++st.idSeq}`;
    st.speakingId = id;
    const slot = ((S.liveChunk || 6000) / 1000) * (live.queue.length ? 0.8 : 1);
    st.speakDeadline = Date.now() + (slot * 2.5 + 15) * 1000;
    send({ type: 'speak', id, text: item.ta, slot }).then((r) => {
      if (!r.ok && st.speakingId === id) { st.speakingId = null; setStatus('Voice error: ' + r.error, true); }
    });
  }
  function stopLive() {
    if (!st.live) return;
    st.live.stopped = true;
    try { st.live.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
    try { st.live.ctx.close(); } catch (_) {}
    st.live = null;
    st.liveSub = null;
  }

  /* ================= start / stop ================= */
  function statusObj() {
    return {
      ok: true,
      active: st.active,
      mode: st.mode,
      status: st.status,
      err: st.err,
      engine: st.engine,
      total: st.segs.length,
      done: st.segs.filter((s) => s.status === 'done').length
    };
  }

  function resetForNewVideo() {
    send({ type: 'stop' });
    stopLive();
    st.segs = [];
    st.cursor = 0;
    st.mode = null;
    st.track = null;
    st.speakingId = null;
    st.speakingSeg = null;
    duck(false);
    setSlow(false);
    if (ui) showSub(null);
    if (st.active) loadSource();
  }

  async function start() {
    if (st.active) return statusObj();
    const v = findVideo();
    if (!v) return { ok: false, error: 'No video found on this page' };
    S = await tldGetSettings();
    st.active = true;
    st.userStopped = false;
    attachVideo(v);
    st.videoKey = currentVideoKey();
    buildUI();
    document.documentElement.classList.add('tld-active');
    positionUI();
    st.timers.push(setInterval(tick, 120), setInterval(translatePump, 600), setInterval(positionUI, 250));
    loadSource();
    return statusObj();
  }

  function stop() {
    if (!st.active) return statusObj();
    st.active = false;
    st.timers.forEach(clearInterval);
    st.timers = [];
    send({ type: 'stop' });
    stopLive();
    duck(false);
    setSlow(false);
    if (st.autoPaused) { st.autoPaused = false; st.selfPlay = true; st.video && st.video.play().catch(() => {}); }
    detachVideo();
    if (ui) { ui.root.remove(); ui = null; }
    document.documentElement.classList.remove('tld-active', 'tld-hide-cc');
    st.segs = [];
    st.mode = null;
    st.track = null;
    st.speakingId = null;
    st.speakingSeg = null;
    st.status = '';
    return statusObj();
  }

  /* ================= messages ================= */
  chrome.runtime.onMessage.addListener((m, _sender, send_) => {
    if (!m) return;
    if (m.type === 'dub-event') { onDubEvent(m); return; }
    const hasVideo = st.active || !!findVideo();
    if (!hasVideo) return; // let a frame that has a video answer
    if (m.type === 'status') { send_(statusObj()); return; }
    if (m.type === 'toggle' || m.type === 'start' || m.type === 'stop') {
      const wantStart = m.type === 'start' || (m.type === 'toggle' && !st.active);
      if (!wantStart) st.userStopped = true;
      Promise.resolve(wantStart ? start() : stop()).then(send_);
      return true;
    }
  });

  /* YouTube single-page navigation */
  document.addEventListener('yt-navigate-finish', () => {
    st.userStopped = false;
    setTimeout(() => {
      if (!st.active) return;
      const nv = findVideo();
      if (nv && nv !== st.video) { detachVideo(); attachVideo(nv); }
      const k = currentVideoKey();
      if (k !== st.videoKey) { st.videoKey = k; resetForNewVideo(); }
    }, 900);
  });

  /* Auto-dub YouTube */
  if (IS_YT) {
    setInterval(() => {
      if (!S.autoStart || st.active || st.userStopped) return;
      const v = findVideo();
      if (v && !v.paused && v.currentTime > 0.3) start();
    }, 2000);
  }
})();
