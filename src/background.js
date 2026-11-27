/* Service worker: translation, speech synthesis, audio routing. */
importScripts('settings.js', 'translate.js', 'tts.js');

let S = { ...TLD_DEFAULTS };
let ready = tldGetSettings().then((v) => (S = v));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const [k, { newValue }] of Object.entries(changes)) S[k] = newValue === undefined ? TLD_DEFAULTS[k] : newValue;
});

/* ---------- audio cache ---------- */
const audioCache = new Map();
const inflight = new Map();

function cacheKey(text) {
  const v =
    S.tts === 'gcloud' ? S.gcloudVoice
    : S.tts === 'elevenlabs' ? S.elevenVoice + S.elevenModel
    : S.tts === 'openai' ? S.openaiVoice + S.openaiTtsModel
    : '';
  return `${S.tts}|${v}|${text}`;
}

function getAudio(text) {
  const key = cacheKey(text);
  if (audioCache.has(key)) {
    const v = audioCache.get(key);
    audioCache.delete(key);
    audioCache.set(key, v);
    return Promise.resolve(v);
  }
  if (inflight.has(key)) return inflight.get(key);
  const p = tldSynth(text, S)
    .then((parts) => {
      audioCache.set(key, parts);
      while (audioCache.size > 40) audioCache.delete(audioCache.keys().next().value);
      return parts;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/* prefetch at most 3 at a time (free voice endpoints throttle bursts) */
const pfQueue = [];
let pfRunning = 0;
function queuePrefetch(text) {
  if (audioCache.has(cacheKey(text)) || inflight.has(cacheKey(text))) return;
  pfQueue.push(text);
  if (pfQueue.length > 12) pfQueue.shift();
  pumpPrefetch();
}
function pumpPrefetch() {
  while (pfRunning < 3 && pfQueue.length) {
    pfRunning++;
    getAudio(pfQueue.shift()).catch(() => {}).finally(() => { pfRunning--; pumpPrefetch(); });
  }
}

/* ---------- offscreen player ---------- */
let creating = null;
async function ensureOffscreen() {
  if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: 'src/offscreen.html',
        reasons: ['AUDIO_PLAYBACK'],
        justification: 'Play the Tamil dub voice'
      })
      .catch((e) => {
        if (!String(e).includes('Only a single offscreen')) throw e;
      })
      .finally(() => (creating = null));
  }
  await creating;
}

function toOffscreen(msg) {
  return chrome.runtime.sendMessage({ target: 'offscreen', ...msg }).catch(() => {});
}

/* reqId -> { tabId, frameId } */
const reqs = new Map();
let current = null;

function emitTo(reqId, event, extra = {}) {
  const r = reqs.get(reqId);
  if (!r) return;
  if (r.tabId != null) {
    chrome.tabs
      .sendMessage(r.tabId, { type: 'dub-event', id: reqId, event, ...extra }, { frameId: r.frameId || 0 })
      .catch(() => {});
  }
  if (event === 'ended') reqs.delete(reqId);
}

async function speak(m, tabId, frameId) {
  reqs.set(m.id, { tabId, frameId });
  current = m.id;
  try {
    if (S.tts === 'browser') {
      const est = Math.max(0.8, m.text.length / 14);
      let rate = S.baseRate;
      if (m.slot > 0) rate = Math.min(S.maxRate, Math.max(rate, (est / m.slot) * S.baseRate));
      const opts = {
        lang: 'ta-IN',
        rate,
        volume: S.dubVolume,
        enqueue: false,
        onEvent: (e) => {
          if (e.type === 'start') emitTo(m.id, 'started', { rate });
          else if (['end', 'interrupted', 'cancelled', 'error'].includes(e.type)) emitTo(m.id, 'ended');
        }
      };
      if (S.browserVoice) opts.voiceName = S.browserVoice;
      chrome.tts.speak(m.text, opts);
      return {};
    }
    const parts = await getAudio(m.text);
    if (current !== m.id) {
      emitTo(m.id, 'ended', { cancelled: true });
      return { cancelled: true };
    }
    await ensureOffscreen();
    toOffscreen({
      type: 'play',
      reqId: m.id,
      parts,
      slot: m.slot || 0,
      baseRate: S.baseRate,
      maxRate: S.maxRate,
      volume: S.dubVolume
    });
    return {};
  } catch (e) {
    emitTo(m.id, 'ended', { error: e.message });
    throw e;
  }
}

function stopAll() {
  current = null;
  chrome.tts.stop();
  toOffscreen({ type: 'stop' });
}

/* ---------- messages ---------- */
chrome.runtime.onMessage.addListener((m, sender, send) => {
  if (!m || m.target === 'offscreen') return;
  if (m.target === 'bg-player') {
    emitTo(m.reqId, m.event, { duration: m.duration, rate: m.rate, overflow: m.overflow });
    return;
  }
  const tabId = sender.tab ? sender.tab.id : null;
  const frameId = sender.frameId || 0;
  (async () => {
    await ready;
    switch (m.type) {
      case 'translate':
        return tldTranslateBatch(m.texts, m.ctx, S);
      case 'listen':
        return tldListen(m.wav, m.ctx, S);
      case 'prefetch':
        if (S.tts !== 'browser') queuePrefetch(m.text);
        return {};
      case 'speak':
        return speak(m, tabId, frameId);
      case 'pause':
        chrome.tts.pause();
        toOffscreen({ type: 'pause' });
        return {};
      case 'resume':
        chrome.tts.resume();
        toOffscreen({ type: 'resume' });
        return {};
      case 'stop':
        stopAll();
        return {};
      case 'testVoice':
        return speak({ id: 'test-' + Date.now(), text: m.text, slot: 0 }, null, 0);
      case 'testTranslate':
        return tldTranslateBatch([m.text], { title: 'Test' }, S);
      default:
        return {};
    }
  })().then(
    (r) => send({ ok: true, ...(r || {}) }),
    (e) => send({ ok: false, error: String((e && e.message) || e) })
  );
  return true;
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'toggle-dub') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'toggle' }).catch(() => {});
});
