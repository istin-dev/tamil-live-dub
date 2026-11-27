/* Runs in YouTube's page world: reads caption tracks from the player and
   captures the caption files the player itself downloads. */
(() => {
  if (window.__tldMain) return;
  window.__tldMain = true;

  const report = (url, text) => {
    try {
      if (!url || !/\/api\/timedtext/.test(url) || !text) return;
      const u = new URL(url, location.href);
      window.postMessage(
        { __tld: 'timedtext', v: u.searchParams.get('v'), lang: u.searchParams.get('lang'), tlang: u.searchParams.get('tlang'), text },
        '*'
      );
    } catch (_) {}
  };

  const of = window.fetch;
  window.fetch = async function (...args) {
    const res = await of.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0] && args[0].url;
      if (url && url.includes('/api/timedtext')) res.clone().text().then((t) => report(url, t)).catch(() => {});
    } catch (_) {}
    return res;
  };

  const oo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__tldUrl = String(url);
    if (this.__tldUrl.includes('/api/timedtext')) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') report(this.__tldUrl, this.responseText);
        } catch (_) {}
      });
    }
    return oo.call(this, method, url, ...rest);
  };

  const player = () => document.getElementById('movie_player') || document.querySelector('.html5-video-player');

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__tldReq !== true) return;
    const { nonce, type } = e.data;
    const reply = (data) => window.postMessage({ __tldRes: nonce, data }, '*');
    const p = player();
    try {
      if (type === 'tracks') {
        const pr = (p && p.getPlayerResponse && p.getPlayerResponse()) || window.ytInitialPlayerResponse || {};
        const list = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        reply({
          videoId: pr?.videoDetails?.videoId || (p && p.getVideoData && p.getVideoData().video_id) || '',
          tracks: list.map((t) => ({
            baseUrl: t.baseUrl,
            lang: t.languageCode || '',
            kind: t.kind || '',
            name: t.name?.simpleText || t.name?.runs?.[0]?.text || ''
          }))
        });
      } else if (type === 'enable') {
        try { p && p.loadModule && p.loadModule('captions'); } catch (_) {}
        try { p && p.setOption && p.setOption('captions', 'track', { languageCode: e.data.lang }); } catch (_) {}
        setTimeout(() => {
          const b = document.querySelector('.ytp-subtitles-button');
          if (b && b.getAttribute('aria-pressed') === 'false') b.click();
        }, 700);
        reply({ ok: true });
      }
    } catch (err) {
      reply({ error: String(err) });
    }
  });
})();
