/* Text-to-speech providers. Each returns an array of audio parts: [{ b64, mime }]. */

function tldBufToB64(buf) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

function tldChunkText(text, max = 190) {
  const out = [];
  const pieces = String(text).split(/(?<=[.!?।,;:])\s+/);
  let cur = '';
  for (const p of pieces) {
    if ((cur + ' ' + p).trim().length <= max) {
      cur = (cur + ' ' + p).trim();
      continue;
    }
    if (cur) out.push(cur);
    if (p.length <= max) {
      cur = p;
    } else {
      let w = '';
      for (const word of p.split(/\s+/)) {
        if ((w + ' ' + word).trim().length > max) {
          if (w) out.push(w);
          w = word;
        } else w = (w + ' ' + word).trim();
      }
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

async function tldFetchAudio(url, init, label) {
  const r = await fetch(url, init);
  if (!r.ok) {
    let msg = r.status;
    try {
      const j = await r.json();
      msg = j.error?.message || j.detail?.message || j.detail || JSON.stringify(j).slice(0, 200);
    } catch (_) {}
    throw new Error(`${label}: ${msg}`);
  }
  return tldBufToB64(await r.arrayBuffer());
}

async function tldSynth(text, s) {
  text = String(text || '').trim();
  if (!text) return [];
  switch (s.tts) {
    case 'gcloud': {
      if (!s.gcloudKey) throw new Error('Google Cloud TTS key missing (Settings)');
      const r = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(s.gcloudKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input: { text },
          voice: { languageCode: 'ta-IN', name: s.gcloudVoice || 'ta-IN-Wavenet-A' },
          audioConfig: { audioEncoding: 'MP3' }
        })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error('Google Cloud TTS: ' + (j.error?.message || r.status));
      return [{ b64: j.audioContent, mime: 'audio/mpeg' }];
    }
    case 'elevenlabs': {
      if (!s.elevenKey) throw new Error('ElevenLabs key missing (Settings)');
      const b64 = await tldFetchAudio(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(s.elevenVoice)}?output_format=mp3_44100_128`,
        {
          method: 'POST',
          headers: { 'xi-api-key': s.elevenKey, 'content-type': 'application/json', accept: 'audio/mpeg' },
          body: JSON.stringify({
            text,
            model_id: s.elevenModel || 'eleven_multilingual_v2',
            voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true }
          })
        },
        'ElevenLabs'
      );
      return [{ b64, mime: 'audio/mpeg' }];
    }
    case 'openai': {
      if (!s.openaiKey) throw new Error('OpenAI key missing (Settings)');
      const model = s.openaiTtsModel || 'gpt-4o-mini-tts';
      const body = { model, voice: s.openaiVoice || 'nova', input: text, response_format: 'mp3' };
      if (/gpt-4o/.test(model))
        body.instructions =
          'Speak in natural, warm, conversational Tamil like a friendly native Tamil YouTuber from Chennai. Pronounce English technical words (like PyTorch, GPU, API) the way Tamil speakers say them in English. Lively, human, not robotic.';
      const b64 = await tldFetchAudio(
        'https://api.openai.com/v1/audio/speech',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.openaiKey },
          body: JSON.stringify(body)
        },
        'OpenAI TTS'
      );
      return [{ b64, mime: 'audio/mpeg' }];
    }
    default: {
      // Free Google voice (Tamil)
      const chunks = tldChunkText(text);
      return Promise.all(
        chunks.map(async (c) => ({
          b64: await tldFetchAudio(
            'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=ta&q=' + encodeURIComponent(c),
            {},
            'Google voice'
          ),
          mime: 'audio/mpeg'
        }))
      );
    }
  }
}
