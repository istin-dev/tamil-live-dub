/* Translation engines: Gemini, OpenAI (LLM, best quality) and free Google Translate (with term protection). */

const TLD_STYLE_TEXT = {
  spoken:
    'Natural SPOKEN Tamil (பேச்சுத் தமிழ்) — warm and friendly, exactly how a popular Tamil tech YouTuber or a good teacher explains things to friends. Use colloquial forms like "பண்ணலாம்", "இருக்கு", "பாக்கலாம்", "சொல்லணும்", "வாங்க".',
  formal:
    'Clear standard Tamil (எழுத்துத் தமிழ்) like a professional documentary narrator, but still natural to the ear and never stiff or bookish.',
  tanglish:
    'Heavily code-mixed Tamil ("Tanglish") — Tamil grammar mixed with lots of everyday English words, exactly how young people in Chennai casually talk.'
};

function tldBuildSystem(s, wantRoman, extra = '') {
  const keep = tldKeepTermList(s).join(', ');
  return `You are a top professional Tamil dubbing artist and translator. You turn lines from a video into Tamil lines that a voice actor will SPEAK ALOUD over the original video, in sync.

STYLE: ${TLD_STYLE_TEXT[s.style] || TLD_STYLE_TEXT.spoken}

RULES:
1. Sound like a real Tamil human talking — never like machine translation. Rephrase freely for natural flow while keeping the exact meaning.
2. NEVER translate or transliterate technical terms, programming words, library/product/brand/person names, code, file names, commands, acronyms, units, math symbols or URLs. Keep them in English letters exactly as written (e.g. PyTorch, tensor, GPU, CUDA, API, function, loop, dataset, model, training, epoch, neural network). Attach Tamil suffixes with a hyphen when grammar needs it: "model-ஐ", "GPU-ல", "dataset-ல இருந்து", "train பண்ணலாம்", "install பண்ணுங்க".
3. Always keep these words in English: ${keep}.
4. If a hard English word has no common, natural Tamil equivalent that normal people actually say, keep the English word instead of inventing a pure-Tamil word nobody uses.
5. Keep each line short enough to be spoken in about the same time as the original. Drop fillers ("um", "uh", "you know", "like"). No explanations, no notes.
6. Write numbers as digits.
7. All lines come from one continuous video — use the title and previous lines for context, pronouns and continuity.
8. "ta" must be written in Tamil script (English terms stay in English letters).${
    wantRoman
      ? '\n9. Also give "tl": the same line written in Tanglish (romanized Tamil in English letters), e.g. "Indha PyTorch model-a train pannalaam".'
      : ''
  }
${extra}`;
}

function tldParseJSONLoose(text) {
  if (!text) throw new Error('Empty response');
  let t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(t);
  } catch (_) {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error('Could not parse JSON from model');
  }
}

function tldPickEngine(s) {
  if (s.translator === 'auto') return s.geminiKey ? 'gemini' : s.openaiKey ? 'openai' : 'google';
  if (s.translator === 'gemini' && !s.geminiKey) return 'google';
  if (s.translator === 'openai' && !s.openaiKey) return 'google';
  return s.translator;
}

/* ---------- Gemini rate limiter (free tier = few requests/minute) ---------- */
const tldGem = { times: [], learned: 0, cooldownUntil: 0 };
const tldSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tldGeminiRpm(s) {
  return Number(s.geminiRpm) > 0 ? Number(s.geminiRpm) : tldGem.learned || 0;
}

async function tldGeminiSlot(s) {
  for (;;) {
    const now = Date.now();
    if (now < tldGem.cooldownUntil) { await tldSleep(tldGem.cooldownUntil - now); continue; }
    const rpm = tldGeminiRpm(s);
    tldGem.times = tldGem.times.filter((t) => now - t < 60000);
    if (rpm && tldGem.times.length >= rpm) { await tldSleep(60000 - (now - tldGem.times[0]) + 250); continue; }
    tldGem.times.push(now);
    return;
  }
}

class TldQuotaError extends Error {}

async function tldGemini(s, system, parts, attempt = 0) {
  await tldGeminiSlot(s);
  const model = s.geminiModel || 'gemini-2.5-flash';
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0.4, responseMimeType: 'application/json' }
  };
  if (/2\.5-flash/.test(model)) body.generationConfig.thinkingConfig = { thinkingBudget: 0 }; // lower latency
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': s.geminiKey },
      body: JSON.stringify(body)
    }
  );
  const j = await r.json().catch(() => ({}));
  if (r.status === 429) {
    const msg = String(j.error?.message || '');
    const limit = +(msg.match(/limit:\s*(\d+)/) || [])[1];
    const retry = +(msg.match(/retry in\s*([\d.]+)\s*s/i) || [])[1] || 10;
    if (limit) tldGem.learned = limit;
    tldGem.cooldownUntil = Date.now() + retry * 1000 + 300;
    if (/per\s*day|PerDay/i.test(msg)) throw new TldQuotaError('Gemini daily free quota used up — try again tomorrow, switch model, or add an OpenAI key');
    if (attempt < 2) return tldGemini(s, system, parts, attempt + 1);
    throw new TldQuotaError('Gemini free quota busy (' + (limit || '?') + ' requests/min)');
  }
  if (!r.ok) throw new Error('Gemini: ' + (j.error?.message || r.status));
  const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  return tldParseJSONLoose(text);
}

async function tldOpenAIChat(s, system, user) {
  const model = s.openaiModel || 'gpt-4o-mini';
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    response_format: { type: 'json_object' }
  };
  if (!/^(gpt-5|o\d)/.test(model)) body.temperature = 0.4;
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.openaiKey },
    body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('OpenAI: ' + (j.error?.message || r.status));
  return tldParseJSONLoose(j.choices?.[0]?.message?.content);
}

/* ---------- Free Google Translate with term protection ---------- */

function tldEscapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tldMask(text, terms) {
  const saved = [];
  const put = (m) => {
    saved.push(m);
    return ` [${saved.length - 1}] `;
  };
  let out = text;
  if (terms.length) {
    const re = new RegExp(
      '(?<![\\w])(?:' + terms.sort((a, b) => b.length - a.length).map(tldEscapeRe).join('|') + ')(?![\\w])',
      'gi'
    );
    out = out.replace(re, put);
  }
  // CamelCase, ACRONYMS, snake_case, file.ext, word2vec-like, calls()
  out = out.replace(
    /(?<![\w\[])(?:[A-Za-z]+[A-Z][A-Za-z0-9]*|[A-Z]{2,}[a-z]?|[A-Za-z_]+\d+[A-Za-z0-9_]*|\w+_\w+|[\w-]+\.(?:py|js|ts|json|csv|txt|md|html|css|ipynb|pt|pth|com|org|io|ai|dev)|\w+\(\))(?![\w\]])/g,
    put
  );
  return { out, saved };
}

function tldUnmask(text, saved) {
  return String(text || '')
    .replace(/\[\s*(\d+)\s*\]/g, (m, i) => (saved[+i] !== undefined ? saved[+i] : m))
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function tldGoogleOne(text, terms, wantRoman) {
  const { out, saved } = tldMask(text, terms);
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ta&dt=t' +
    (wantRoman ? '&dt=rm' : '') +
    '&q=' +
    encodeURIComponent(out);
  const r = await fetch(url);
  if (!r.ok) throw new Error('Google Translate: HTTP ' + r.status);
  const j = await r.json();
  const rows = j[0] || [];
  const ta = rows.filter((x) => x && x[0]).map((x) => x[0]).join('');
  const tl = wantRoman ? rows.filter((x) => x && !x[0] && x[2]).map((x) => x[2]).join(' ') : '';
  return { ta: tldUnmask(ta, saved), tl: tldUnmask(tl, saved) };
}

async function tldGoogleBatch(texts, s, wantRoman) {
  const terms = tldKeepTermList(s);
  const lines = new Array(texts.length);
  let i = 0;
  const worker = async () => {
    while (i < texts.length) {
      const k = i++;
      try {
        lines[k] = await tldGoogleOne(texts[k], terms, wantRoman);
      } catch (e) {
        lines[k] = { ta: '', tl: '', error: e.message };
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (lines.every((l) => l.error)) throw new Error(lines[0].error);
  return { engine: 'google', lines };
}

/* ---------- Public API ---------- */

async function tldTranslateBatch(texts, ctx, s) {
  const engine = tldPickEngine(s);
  const wantRoman = s.subtitleScript !== 'tamil';
  if (engine === 'google') return tldGoogleBatch(texts, s, wantRoman);

  const system =
    tldBuildSystem(s, wantRoman) +
    `\nOutput exactly one item per input line, same order. If a line is only noise/music, use "". Return ONLY JSON: {"lines":[{"ta":"..."${
      wantRoman ? ',"tl":"..."' : ''
    }}]}`;
  const user = JSON.stringify({
    video_title: ctx?.title || '',
    previous_lines: ctx?.previous || [],
    lines: texts
  });
  try {
    const out = engine === 'gemini' ? await tldGemini(s, system, [{ text: user }]) : await tldOpenAIChat(s, system, user);
    const lines = Array.isArray(out?.lines) ? out.lines : null;
    if (!lines || lines.length !== texts.length) throw new Error('line count mismatch');
    return {
      engine,
      lines: lines.map((l) => (typeof l === 'string' ? { ta: l, tl: '' } : { ta: String(l?.ta || ''), tl: String(l?.tl || '') }))
    };
  } catch (e) {
    const g = await tldGoogleBatch(texts, s, wantRoman);
    g.warning = `${engine} failed (${e.message}) — used free Google for this part`;
    return g;
  }
}

function tldB64ToBlob(b64, mime) {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type: mime });
}

/* Live Listen: audio clip (WAV base64) -> Tamil dub line */
async function tldListen(wavB64, ctx, s) {
  if (s.geminiKey && s.translator !== 'openai') {
    try {
      return await tldListenGemini(wavB64, ctx, s);
    } catch (e) {
      if (!(e instanceof TldQuotaError) || !s.openaiKey) throw e;
      // Gemini out of quota → fall through to OpenAI
    }
  }
  if (s.openaiKey) return tldListenOpenAI(wavB64, ctx, s);
  throw new Error('Live Listen needs a Gemini or OpenAI API key (Settings)');
}

async function tldListenGemini(wavB64, ctx, s) {
  const wantRoman = s.subtitleScript !== 'tamil';
  {
    const system =
      tldBuildSystem(s, wantRoman) +
      `\nYou receive a short audio clip cut from a live video. Transcribe the speech, then dub it into Tamil following the rules. The clip may start or end mid-sentence; use previous_lines for continuity and do not repeat what was already dubbed. If there is no speech (music/silence/noise) return empty strings.
Return ONLY JSON: {"source":"...","ta":"..."${wantRoman ? ',"tl":"..."' : ''}}`;
    const out = await tldGemini(s, system, [
      { inline_data: { mime_type: 'audio/wav', data: wavB64 } },
      { text: JSON.stringify({ video_title: ctx?.title || '', previous_lines: ctx?.previous || [] }) }
    ]);
    return {
      engine: 'gemini', rpm: tldGeminiRpm(s),
      source: String(out.source || ''), ta: String(out.ta || ''), tl: String(out.tl || '')
    };
  }
}

async function tldListenOpenAI(wavB64, ctx, s) {
  {
    const fd = new FormData();
    fd.append('file', tldB64ToBlob(wavB64, 'audio/wav'), 'clip.wav');
    fd.append('model', s.openaiSttModel || 'gpt-4o-mini-transcribe');
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + s.openaiKey },
      body: fd
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('OpenAI STT: ' + (j.error?.message || r.status));
    const src = String(j.text || '').trim();
    if (!src) return { source: '', ta: '', tl: '' };
    const t = await tldTranslateBatch([src], ctx, { ...s, translator: 'openai' });
    return { engine: t.engine, source: src, ...t.lines[0] };
  }
}
