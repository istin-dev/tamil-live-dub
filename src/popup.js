const $ = (id) => document.getElementById(id);
let tabId = null;
let active = false;

function render(r) {
  if (!r || !r.ok) {
    $('statusText').textContent = r && r.error ? r.error : 'No video detected on this tab. Open a video page and press play.';
    $('toggle').disabled = !(r && r.ok);
    $('bar').style.width = '0';
    return;
  }
  active = r.active;
  $('toggle').disabled = false;
  $('toggle').textContent = active ? '■ Stop dubbing' : '▶ Start Tamil dub';
  $('toggle').classList.toggle('stop', active);
  $('statusText').textContent = active ? r.status || 'Running…' : 'Ready. Press start while the video plays.';
  $('statusText').classList.toggle('err', !!r.err);
  $('bar').style.width = r.total ? Math.round((r.done / r.total) * 100) + '%' : active && r.mode === 'live' ? '100%' : '0';
}

function ask(type) {
  return new Promise((res) => {
    if (tabId == null) return res(null);
    chrome.tabs.sendMessage(tabId, { type }, (r) => {
      void chrome.runtime.lastError;
      res(r || null);
    });
  });
}

async function refresh() {
  render(await ask('status'));
}

async function checkWarnings() {
  const s = await tldGetSettings();
  const w = [];
  if (s.tts === 'elevenlabs' && !s.elevenKey) w.push('ElevenLabs key missing');
  if (s.tts === 'gcloud' && !s.gcloudKey) w.push('Google Cloud TTS key missing');
  if (s.tts === 'openai' && !s.openaiKey) w.push('OpenAI key missing');
  if (s.translator === 'gemini' && !s.geminiKey) w.push('Gemini key missing — using free Google');
  if (s.translator === 'openai' && !s.openaiKey) w.push('OpenAI key missing — using free Google');
  if (s.translator === 'auto' && !s.geminiKey && !s.openaiKey)
    w.push('Tip: add a free Gemini key in Settings for much more natural Tamil.');
  $('warn').hidden = !w.length;
  $('warn').textContent = w.join(' · ');
}

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab ? tab.id : null;
  if (tab && /^(chrome|edge|about|chrome-extension):/.test(tab.url || '')) {
    render({ ok: false, error: 'Dubbing does not work on browser pages. Open a video website.' });
  } else {
    if (tabId != null) {
      // inject into tabs that were open before the extension was installed
      const r = await ask('status');
      if (!r) {
        try {
          await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ['src/overlay.css'] });
          await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['src/settings.js', 'src/content.js'] });
        } catch (_) {}
      }
    }
    refresh();
    setInterval(refresh, 1000);
  }
  await tldBind(document, checkWarnings);
  checkWarnings();
})();

$('toggle').addEventListener('click', async () => {
  $('toggle').disabled = true;
  render(await ask(active ? 'stop' : 'start'));
});

$('openOptions').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});
