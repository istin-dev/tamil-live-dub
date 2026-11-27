# Tamil Live Dub – தமிழ் நேரடி டப்பிங் (Chrome extension)

Dubs any video into **Tamil / Tanglish voice while it plays**, with Tamil subtitles.
Technical words stay in English, like a Tamil tech YouTuber says them:

> "Now let's train this PyTorch model on the GPU"
> → **"இப்போ இந்த PyTorch model-ஐ GPU-ல train பண்ணலாம்"**

## Install (2 minutes)
1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and select this `TamilLiveDub` folder
4. Pin the extension, open a YouTube video, click the icon, then **▶ Start Tamil dub** (or press `Alt+Shift+D`)

## Best setup
| Goal | Translator | Voice |
|---|---|---|
| 100% free | Google (free) | Google Tamil voice (free) |
| **Recommended**: natural Tamil, still free | **Gemini** (free key from https://aistudio.google.com/apikey) | Google Tamil voice |
| Most human | Gemini or OpenAI | **ElevenLabs** (`eleven_multilingual_v2`) or Google Cloud `ta-IN-Wavenet-*` / `ta-IN-Chirp3-HD-*` |

Put your keys in **Settings** (⚙ in the popup). Use the **Test translation** and **▶ Play** buttons there to check them.

## Features
- **Live dubbing synced to the video.** Lines are translated about 2.5 minutes ahead. Each voice line is sped up (pitch kept) to fit its time slot.
- **Smart sync.** The video slows slightly if the dub falls behind. With **Wait for dub** on, it pauses briefly if a line isn't ready yet.
- **Audio ducking.** The original audio drops (default 20%) while the Tamil voice speaks.
- **Tech words never translated.** There's an editable "keep in English" list, and CamelCase, ACRONYMS, `file.py`, `snake_case` and code are protected automatically.
- **3 styles:** Spoken Tamil (like a YouTuber), Tanglish mix, or Formal Tamil.
- **Subtitles** in Tamil script, Tanglish (English letters), or both. Original captions are hidden.
- **Uses Tamil captions directly** when a video already has them (no translation needed).
- **Live Listen** for videos with no captions. It listens to the audio about every 6 s and transcribes and dubs it with Gemini or OpenAI. There is a few seconds of delay.
- Works on **YouTube** (normal, embeds, SPA navigation) and any site with a normal HTML5 `<video>` + captions track (Coursera, Udemy, Vimeo, etc.).
- Auto-dub every YouTube video (optional), a keyboard shortcut, and a floating status pill with ✕ to stop.

## How it works
```
captions (YouTube / <track>)  ─┐
or Live Listen audio chunks   ─┴─► background: Gemini / OpenAI / Google → Tamil lines
                                     │
content script: plays line at its timestamp ◄─ voice (Google / ElevenLabs / Cloud / OpenAI)
  ducks video volume, shows subtitles, smart-sync      played in an offscreen page
```

## Files
- `src/content.js`: finds the video, loads captions, schedules dub lines, handles subtitles, ducking and sync
- `src/yt-main.js`: reads YouTube's caption tracks from the player (page world)
- `src/background.js`: the message hub, audio cache and offscreen player management
- `src/translate.js`: Gemini / OpenAI prompts and free Google Translate with term masking
- `src/tts.js`: voice providers
- `src/offscreen.js`: audio playback with speed-fit
- `src/popup.*`, `src/options.*`: the UI

## Notes / limits
- DRM sites (Netflix, Prime Video, Hotstar) block audio capture, so Live Listen won't work there. Captions there also aren't exposed.
- The free Google voice and translator are unofficial endpoints. They can be rate-limited if used heavily.
- "Browser voice" needs a Tamil voice installed (Windows: Settings → Time & language → Speech → Add voices → Tamil).
- After editing code, click ⟳ on the extension in `chrome://extensions` and reload the video tab.
