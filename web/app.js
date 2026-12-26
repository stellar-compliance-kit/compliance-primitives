(() => {
  const input = document.querySelector('[data-search]');
  const items = [...document.querySelectorAll('[data-search-item]')];
  if (!input || items.length === 0) return;
  input.addEventListener('input', () => {
    const query = input.value.trim().toLowerCase();
    let visible = 0;
    items.forEach((item) => {
      const match = !query || item.textContent.toLowerCase().includes(query);
      item.hidden = !match;
      if (match) visible += 1;
    });
    const empty = document.querySelector('[data-search-empty]');
    if (empty) empty.hidden = visible !== 0;
  });
})();

// Copy-to-clipboard for .code-wrap blocks
(() => {
  document.querySelectorAll('.code-wrap').forEach((wrap) => {
    const btn = wrap.querySelector('.copy-btn');
    const pre = wrap.querySelector('pre');
    if (!btn || !pre) return;
    btn.addEventListener('click', () => {
      navigator.clipboard.writeText(pre.innerText).then(() => {
        btn.textContent = 'Copied!';
        btn.setAttribute('data-copied', 'true');
        setTimeout(() => {
          btn.textContent = 'Copy';
          btn.removeAttribute('data-copied');
        }, 2000);
      }).catch(() => {
        btn.textContent = 'Failed';
        setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
      });
    });
  });
})();

// Errors reference: deep-link by error code / variant name and prefill search
(() => {
  const input = document.querySelector('[data-search]');
  const items = [...document.querySelectorAll('[data-search-item]')];
  if (!input || items.length === 0) return;

  const normalize = (value) => String(value || '').trim().toLowerCase();

  const itemMatches = (item, query) => {
    if (!query) return true;
    const haystack = normalize(item.textContent);
    if (haystack.includes(query)) return true;
    const code = normalize(item.getAttribute('data-error-code'));
    const variant = normalize(item.getAttribute('data-error-variant'));
    if (code && code.includes(query)) return true;
    if (variant && variant.includes(query)) return true;
    return false;
  };

  const applyFilter = (query) => {
    const q = normalize(query);
    let visible = 0;
    items.forEach((item) => {
      const match = itemMatches(item, q);
      item.hidden = !match;
      if (match) visible += 1;
    });
    const empty = document.querySelector('[data-search-empty]');
    if (empty) empty.hidden = visible !== 0;
  };

  const scrollToHash = () => {
    const hash = window.location.hash;
    if (!hash || hash.length < 2) return;
    let target = null;
    try {
      target = document.getElementById(decodeURIComponent(hash.slice(1)));
    } catch (_) {
      target = document.getElementById(hash.slice(1));
    }
    if (!target) return;
    const item = target.closest('[data-search-item]') || target;
    if (item && item.hidden) {
      item.hidden = false;
      const empty = document.querySelector('[data-search-empty]');
      if (empty) empty.hidden = true;
    }
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // Prefill search from ?q= or from a hash that looks like an error code/variant.
  const params = new URLSearchParams(window.location.search);
  const initialQuery = params.get('q');
  if (initialQuery) {
    input.value = initialQuery;
    applyFilter(initialQuery);
  } else if (window.location.hash && window.location.hash.length > 1) {
    const raw = window.location.hash.slice(1);
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch (_) { /* keep raw */ }
    const byId = document.getElementById(decoded);
    if (!byId) {
      // No matching anchor id: treat the hash as a search term (code or variant).
      input.value = decoded;
      applyFilter(decoded);
    }
  }

  input.addEventListener('input', () => applyFilter(input.value));
  window.addEventListener('hashchange', scrollToHash);
  scrollToHash();
})();