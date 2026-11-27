/* Two-way binding between [data-key] inputs and chrome.storage.local */
function tldFormat(el) {
  const v = Number(el.value);
  if (el.dataset.fmt === 'pct') return Math.round(v * 100) + '%';
  if (el.dataset.fmt === 'x') return v.toFixed(2) + '×';
  if (el.dataset.fmt === 'px') return v + 'px';
  return el.value;
}

async function tldBind(root = document, onChange) {
  const s = await tldGetSettings();
  root.querySelectorAll('[data-key]').forEach((el) => {
    const k = el.dataset.key;
    if (el.type === 'checkbox') el.checked = !!s[k];
    else el.value = s[k];
    const out = root.querySelector(`[data-out="${k}"]`);
    const show = () => out && (out.textContent = tldFormat(el));
    show();
    el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', () => {
      const val = el.type === 'checkbox' ? el.checked : el.type === 'range' || el.type === 'number' ? Number(el.value) : el.value;
      chrome.storage.local.set({ [k]: val });
      show();
      onChange && onChange(k, val);
    });
  });
  return s;
}
