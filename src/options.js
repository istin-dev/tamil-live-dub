const $ = (id) => document.getElementById(id);

// List installed Tamil voices for the browser engine
chrome.tts.getVoices((voices) => {
  const sel = $('browserVoice');
  const list = (voices || []).filter((v) => /^ta/i.test(v.lang || '') || /tamil/i.test(v.voiceName || ''));
  for (const v of list) {
    const o = document.createElement('option');
    o.value = v.voiceName;
    o.textContent = `${v.voiceName} (${v.lang || '?'})`;
    sel.appendChild(o);
  }
  if (!list.length) {
    const o = document.createElement('option');
    o.disabled = true;
    o.textContent = 'No Tamil voice installed (Windows: Settings → Time & language → Speech → Add voices → Tamil)';
    sel.appendChild(o);
  }
  tldBind(document); // bind after options exist so the saved value is selected
});

$('testTranslate').addEventListener('click', () => {
  $('translateResult').textContent = 'Translating…';
  chrome.runtime.sendMessage({ type: 'testTranslate', text: $('testText').value }, (r) => {
    if (!r || !r.ok) return ($('translateResult').textContent = '❌ ' + (r ? r.error : 'No response'));
    const l = r.lines[0] || {};
    $('translateResult').textContent =
      `[${r.engine}] ${l.ta}` + (l.tl ? `\n${l.tl}` : '') + (r.warning ? `\n⚠ ${r.warning}` : '');
  });
});

$('testVoice').addEventListener('click', () => {
  $('voiceResult').textContent = 'Generating voice…';
  chrome.runtime.sendMessage({ type: 'testVoice', text: $('voiceText').value }, (r) => {
    $('voiceResult').textContent = r && r.ok ? '✅ Playing' : '❌ ' + (r ? r.error : 'No response');
  });
});

$('reset').addEventListener('click', async () => {
  const s = await tldGetSettings();
  const keep = {};
  for (const k of Object.keys(s)) if (/Key$/.test(k)) keep[k] = s[k];
  await chrome.storage.local.clear();
  await chrome.storage.local.set(keep);
  location.reload();
});
