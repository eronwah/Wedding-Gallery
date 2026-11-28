/* =========================================================
   Aaron & Ram — Wedding Gallery (frontend)
   Vanilla JS · no dependencies · mobile-first
   Features:
   - Single-post swipeable carousels (2–10 photos in 1 post from Gallery)
   - 1-photo instant capture from Camera
   - Mobile-data resilient IndexedDB background upload queue (1280px @ 0.72 JPEG)
   ========================================================= */
(function () {
  'use strict';

  /* ============================== CONFIG ============================== */
  const CONFIG = {
    // 1) Paste your Apps Script Web App URL (ends with /exec) here.
    //    Leave empty (or append ?mock=1) to run in DEMO mode with a local mock backend.
    API_URL: 'https://script.google.com/macros/s/AKfycbwTeVyBQLwp37zSc5o48zflcMgNrKJfJYZGQeZRQOPWzXIDWXkAxvDVyiOuTiIAlAAz/exec',

    COUPLE: 'Aaron & Ram',
    DATE: 'July 28, 2027',

    PAGE_SIZE: 10,            // posts per page ("Load More Memories")
    POLL_MS: 20000,           // live sync interval
    MAX_BATCH: 10,            // max photos in 1 single carousel post (Gallery)
    MAX_WIDTH: 1280,          // mobile-data friendly resize (~120-160 KB per photo)
    MAX_HEIGHT: 1600,         // safety cap for vertical portraits
    JPEG_QUALITY: 0.72,       // crisp on phone screens, ~3x smaller on 3G/LTE
    PREVIEW_COMMENTS: 2,      // comments shown before "View all"
    ADMIN_TAPS: 5,            // taps on the title to open admin login
    ADMIN_TAP_WINDOW: 2000    // ...within this many ms
    // NOTE: the admin passcode is NOT stored here. It lives in Code.gs only.
  };

  const params = new URLSearchParams(location.search);
  const MOCK = !CONFIG.API_URL || params.get('mock') === '1';

  const K = {
    name: 'wg_name',
    likes: 'wg_likes',
    table: 'wg_table',
    entered: 'wg_entered',
    admin: 'wg_admin',
    demoNote: 'wg_demo_note'
  };

  /* ============================== DOM HELPERS ============================== */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /** Tiny element builder. Text is always set with textContent (XSS-safe). */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'value') el.value = v;
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat(3)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const ICONS = {
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
    burst: '<svg class="burst" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.6A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.9c0 6-7.5 10.6-7.5 10.6z"/></svg>',
    comment: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4A8 8 0 1 1 20 12z"/></svg>',
    chevLeft: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
    chevRight: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>'
  };
  function icon(name) {
    const t = document.createElement('template');
    t.innerHTML = ICONS[name];
    return t.content.firstChild;
  }

  const el = {
    welcome: $('#welcomeView'),
    feed: $('#feedView'),
    enter: $('#enterBtn'),
    welcomeTable: $('#welcomeTable'),
    headerTable: $('#headerTable'),
    title: $('#galleryTitle'),
    info: $('#infoBtn'),
    identity: $('#identityPill'),
    adminBanner: $('#adminBanner'),
    adminExit: $('#adminExit'),
    camera: $('#cameraBtn'),
    upload: $('#uploadBtn'),
    cameraInput: $('#cameraInput'),
    galleryInput: $('#galleryInput'),
    filters: $('#filters'),
    guestChip: $('#guestChip'),
    posts: $('#posts'),
    status: $('#feedStatus'),
    loadMore: $('#loadMoreBtn'),
    feedEnd: $('#feedEnd'),
    newPill: $('#newPill'),
    modalRoot: $('#modalRoot'),
    toasts: $('#toasts')
  };

  /* ============================== STORAGE ============================== */
  function safeArea(name) {
    try {
      const a = window[name];
      a.setItem('__wg', '1');
      a.removeItem('__wg');
      return a;
    } catch (e) {
      const m = new Map();
      return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
    }
  }
  function makeStore(area) {
    return {
      get(k, d) { try { const v = area.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
      set(k, v) { try { area.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
      del(k) { try { area.removeItem(k); } catch (e) { /* noop */ } }
    };
  }
  const LS = makeStore(safeArea('localStorage'));
  const SS = makeStore(safeArea('sessionStorage'));

  const liked = new Set(LS.get(K.likes, []));
  const saveLikes = () => LS.set(K.likes, Array.from(liked).slice(-2000));

  /* ============================== UTILITIES ============================== */
  const norm = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const cleanText = (s, max) => String(s || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const genClientId = () => 'P' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function normalizeTable(raw) {
    if (raw == null) return '';
    const s = String(raw).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!s) return '';
    if (/^\d+[a-z]?$/i.test(s)) return 'Table ' + s.toUpperCase();
    const m = s.match(/^table\s*[-#:]?\s*(.+)$/i);
    if (m) return 'Table ' + m[1];
    return s;
  }

  function safeUrl(u) {
    u = String(u || '');
    return /^(https:\/\/|data:image\/|blob:)/i.test(u) ? u : '';
  }
  const thumbUrl = id => 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w1600';

  function normalizePostMedia(p) {
    let urls = Array.isArray(p.urls) && p.urls.length ? p.urls.slice() : [];
    if (!urls.length && p.url) {
      urls = String(p.url).split(/[\r\n|]+/).map(s => s.trim()).filter(Boolean);
    }
    let fileIds = Array.isArray(p.fileIds) && p.fileIds.length ? p.fileIds.slice() : [];
    if (!fileIds.length && p.fileId) {
      fileIds = String(p.fileId).split(/[\r\n|]+/).map(s => s.trim()).filter(Boolean);
    }
    p.urls = urls;
    p.fileIds = fileIds;
    p.url = urls[0] || '';
    p.fileId = fileIds[0] || '';
    return p;
  }

  const AVATAR_COLORS = ['#A68A64', '#6F4E37', '#8C6E54', '#B89B78', '#5E4130', '#9A7B5B'];
  function avatar(name, cls) {
    let hsh = 0;
    for (const ch of String(name)) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
    const a = h('span', { class: 'avatar' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true', text: (String(name).trim()[0] || '?') });
    a.style.background = AVATAR_COLORS[hsh % AVATAR_COLORS.length];
    return a;
  }

  function relTime(ts) {
    const now = Date.now() + state.skew;
    const s = Math.max(0, (now - ts) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    if (s < 7 * 86400) return Math.round(s / 86400) + 'd ago';
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  /* ============================== TOASTS ============================== */
  function toast(msg, type) {
    const t = h('div', { class: 'toast' + (type === 'error' ? ' error' : ''), text: msg });
    el.toasts.append(t);
    while (el.toasts.children.length > 3) el.toasts.firstChild.remove();
    setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 260);
    }, type === 'error' ? 4200 : 2600);
  }

  /* ============================== MODALS (no native dialogs) ============================== */
  const Modal = {
    open({ content, label, dismissible = true }) {
      const prev = document.activeElement;
      const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label || 'Dialog' }, content);
      const wrap = h('div', { class: 'modal' }, sheet);
      let resolve;
      let closed = false;
      const api = {
        el: sheet,
        dismissible,
        result: new Promise(r => { resolve = r; }),
        close(value) {
          if (closed) return;
          closed = true;
          document.removeEventListener('keydown', onKey, true);
          wrap.classList.add('closing');
          setTimeout(() => {
            wrap.remove();
            if (!el.modalRoot.children.length) document.documentElement.classList.remove('no-scroll');
          }, 190);
          try { if (prev && prev.focus) prev.focus({ preventScroll: true }); } catch (e) { /* noop */ }
          resolve(value === undefined ? null : value);
        }
      };
      function onKey(e) {
        if (e.key === 'Escape' && api.dismissible) { e.preventDefault(); api.close(null); }
        if (e.key === 'Tab') {
          const f = $$('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', sheet);
          if (!f.length) return;
          const first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      }
      wrap.addEventListener('click', e => { if (e.target === wrap && api.dismissible) api.close(null); });
      document.addEventListener('keydown', onKey, true);
      el.modalRoot.append(wrap);
      document.documentElement.classList.add('no-scroll');
      requestAnimationFrame(() => {
        const f = sheet.querySelector('[data-autofocus]') || sheet.querySelector('.btn-primary');
        if (f) try { f.focus({ preventScroll: true }); } catch (e) { /* noop */ }
      });
      return api;
    },

    confirm({ title, message, okText = 'OK', cancelText = 'Cancel', danger = false }) {
      const m = Modal.open({
        label: title,
        content: [
          h('h2', { text: title }),
          message ? h('p', { class: 'sub', text: message }) : null,
          h('div', { class: 'modal-actions' },
            h('button', { class: 'btn btn-ghost btn-lg', type: 'button', text: cancelText, onclick: () => m.close(false) }),
            h('button', { class: 'btn btn-lg ' + (danger ? 'btn-danger' : 'btn-primary'), type: 'button', text: okText, onclick: () => m.close(true) }))
        ]
      });
      return m.result.then(Boolean);
    },

    askName(current) {
      const input = h('input', {
        class: 'field', type: 'text', maxlength: '40', autocomplete: 'name', autocapitalize: 'words',
        enterkeyhint: 'done', placeholder: 'Your name', 'aria-label': 'Your name', 'data-autofocus': true, value: current || ''
      });
      const err = h('p', { class: 'field-error', role: 'alert' });
      const form = h('form', { novalidate: true },
        h('h2', { text: current ? 'Edit your name' : "What's your name?" }),
        h('p', { class: 'sub', text: current ? 'Sharing a phone? Switch to your name here.' : 'So we know who shared this memory 💛' }),
        input, err,
        h('div', { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost btn-lg', type: 'button', text: 'Cancel', onclick: () => m.close(null) }),
          h('button', { class: 'btn btn-primary btn-lg', type: 'submit', text: current ? 'Save' : 'Continue' })));
      const m = Modal.open({ content: form, label: 'Your name' });
      form.addEventListener('submit', e => {
        e.preventDefault();
        const v = cleanText(input.value, 40);
        if (!v) { err.textContent = 'Please enter your name'; input.focus(); return; }
        m.close(v);
      });
      return m.result;
    }
  };

  /* ============================== IDENTITY ============================== */
  const Identity = {
    get name() { return LS.get(K.name, ''); },
    set(n) { LS.set(K.name, n); renderIdentity(); },
    async require() {
      if (this.name) return this.name;
      const n = await Modal.askName('');
      if (n) { this.set(n); toast('Welcome, ' + n + '! 💛'); }
      return n;
    },
    async edit() {
      const n = await Modal.askName(this.name);
      if (n && n !== this.name) {
        this.set(n);
        toast('Now posting as ' + n);
        if (state.filter.type === 'mine') setFilter('mine');
      }
    }
  };

  function renderIdentity() {
    const n = Identity.name;
    el.identity.replaceChildren();
    if (n) {
      el.identity.append('Posting as\u00A0', h('strong', { text: n }), '\u00A0·\u00A0', h('span', { class: 'edit', text: 'Edit' }));
      el.identity.setAttribute('aria-label', 'Posting as ' + n + '. Edit name');
    } else {
      el.identity.append(h('span', { class: 'edit', text: 'Set your name' }));
      el.identity.setAttribute('aria-label', 'Set your name');
    }
  }

  /* ============================== TABLE (from QR) ============================== */
  function initTable() {
    const raw = params.get('table');
    if (raw != null && raw.trim()) {
      const t = normalizeTable(raw);
      SS.set(K.table, t);
      LS.set(K.table, t);
      return t;
    }
    return SS.get(K.table, '') || LS.get(K.table, '');
  }

  /* ============================== API ============================== */
  class ApiError extends Error {}

  const Api = {
    async get(action, data, retries = 1) {
      if (MOCK) return Mock.handle(action, data || {});
      const u = new URL(CONFIG.API_URL);
      u.searchParams.set('action', action);
      for (const [k, v] of Object.entries(data || {})) if (v != null && v !== '') u.searchParams.set(k, v);
      u.searchParams.set('_', Date.now()); // bust any intermediary caches
      try {
        return await request(u.toString(), { method: 'GET' }, 20000);
      } catch (e) {
        if (retries > 0 && !(e instanceof ApiError)) { await sleep(800); return Api.get(action, data, retries - 1); }
        throw e;
      }
    },
    post(action, body, timeout) {
      if (MOCK) return Mock.handle(action, body || {});
      return request(CONFIG.API_URL, {
        method: 'POST',
        // text/plain = "simple request" → no CORS preflight (Apps Script can't answer OPTIONS)
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action }, body || {}))
      }, timeout || 35000);
    }
  };

  async function request(url, opts, timeout) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl && ctrl.abort(), timeout);
    try {
      const res = await fetch(url, Object.assign({ redirect: 'follow', signal: ctrl ? ctrl.signal : undefined }, opts));
      if (!res.ok) throw new Error('Network error (' + res.status + ')');
      let j;
      try { j = await res.json(); } catch (e) { throw new Error('Unexpected response from the gallery server'); }
      if (!j.ok) throw new ApiError(j.error || 'Something went wrong');
      if (j.data && j.data.serverTime) state.skew = j.data.serverTime - Date.now();
      return j.data;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Slow mobile connection — retrying…');
      if (e instanceof TypeError) throw new Error(navigator.onLine === false ? "You're offline" : 'Weak connection — retrying…');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Reads go through GET for guests; admin reads go through POST so the passcode never sits in a URL. */
  function read(action, data) {
    return state.admin
      ? Api.post(action, Object.assign({}, data, { pass: state.admin }))
      : Api.get(action, data);
  }

  /* ============================== STATE ============================== */
  const state = {
    posts: new Map(),    // id -> { data, el, refs, expanded }
    order: [],           // displayed ids, newest first
    pending: [],         // fresh posts waiting behind the "New Photos" pill
    needsReload: false,
    hasMore: false,
    loading: false,
    loadedOnce: false,
    gen: 0,
    newestTs: 0,
    cSince: 0,
    skew: 0,
    filter: { type: 'all', uploader: '' },
    admin: SS.get(K.admin, ''),
    table: '',
    likeQueue: new Map(),
    likeBusy: new Map(),
    syncing: false,
    pollTimer: 0
  };

  const filterUploader = () => (state.filter.type === 'all' ? '' : state.filter.uploader);
  const matchesFilter = p => state.filter.type === 'all' || norm(p.name) === norm(state.filter.uploader);

  /* ============================== SWIPEABLE CAROUSEL & FEED RENDERING ============================== */
  function buildSlideImg(src, fileId, alt, idx, onFirstRatio) {
    const img = h('img', {
      alt,
      loading: idx === 0 ? 'eager' : 'lazy',
      decoding: 'async',
      draggable: 'false'
    });
    img.addEventListener('load', () => {
      if (idx === 0 && img.naturalWidth && img.naturalHeight && onFirstRatio) {
        const ratio = Math.min(1.6, Math.max(0.8, img.naturalWidth / img.naturalHeight));
        onFirstRatio(ratio);
      }
      img.classList.add('loaded');
    });
    img.addEventListener('error', () => {
      if (!img.dataset.fallback && fileId) {
        img.dataset.fallback = '1';
        img.src = thumbUrl(fileId);
      } else {
        img.classList.add('loaded');
      }
    });
    img.src = safeUrl(src);
    return img;
  }

  function buildMediaContainer(p, onDoubleTap) {
    normalizePostMedia(p);
    const urls = p.urls.length ? p.urls : [p.url];
    const fileIds = p.fileIds || [];
    const total = urls.length;
    const burst = icon('burst');
    const media = h('div', { class: 'post-media' });

    const setRatio = ratio => {
      media.style.aspectRatio = String(ratio);
      media.classList.add('loaded');
    };

    if (total <= 1) {
      const img = buildSlideImg(urls[0], fileIds[0], 'Photo shared by ' + p.name, 0, setRatio);
      media.append(img, burst);
    } else {
      const track = h('div', { class: 'carousel-track', tabindex: '0', 'aria-label': 'Swipe through ' + total + ' photos' });
      const slides = urls.map((u, i) => {
        const img = buildSlideImg(u, fileIds[i], 'Photo ' + (i + 1) + ' of ' + total + ' shared by ' + p.name, i, setRatio);
        return h('div', { class: 'carousel-slide', 'data-idx': String(i) }, img);
      });
      track.append(...slides);

      const badge = h('span', { class: 'carousel-badge', text: '1 / ' + total });
      const dots = urls.map((_, i) => h('button', {
        class: 'carousel-dot' + (i === 0 ? ' is-active' : ''),
        type: 'button',
        'aria-label': 'Go to photo ' + (i + 1),
        onclick: e => {
          e.stopPropagation();
          goToSlide(i);
        }
      }));
      const dotsWrap = h('div', { class: 'carousel-dots' }, dots);

      const prevBtn = h('button', {
        class: 'carousel-nav prev',
        type: 'button',
        'aria-label': 'Previous photo',
        hidden: true,
        onclick: e => { e.stopPropagation(); goToSlide(curIdx - 1); }
      }, icon('chevLeft'));

      const nextBtn = h('button', {
        class: 'carousel-nav next',
        type: 'button',
        'aria-label': 'Next photo',
        onclick: e => { e.stopPropagation(); goToSlide(curIdx + 1); }
      }, icon('chevRight'));

      let curIdx = 0;
      function updateIndicators(idx) {
        curIdx = Math.max(0, Math.min(total - 1, idx));
        badge.textContent = (curIdx + 1) + ' / ' + total;
        dots.forEach((d, i) => d.classList.toggle('is-active', i === curIdx));
        prevBtn.hidden = curIdx === 0;
        nextBtn.hidden = curIdx === total - 1;
      }

      function goToSlide(idx) {
        const target = Math.max(0, Math.min(total - 1, idx));
        const w = track.clientWidth || 1;
        track.scrollTo({ left: target * w, behavior: 'smooth' });
        updateIndicators(target);
      }

      let scrollRaf = 0;
      track.addEventListener('scroll', () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          const w = track.clientWidth || 1;
          const idx = Math.round(track.scrollLeft / w);
          if (idx !== curIdx) updateIndicators(idx);
        });
      }, { passive: true });

      media.append(track, badge, dotsWrap, prevBtn, nextBtn, burst);
    }

    // Double-tap to heart
    let lastTap = 0;
    media.addEventListener('click', e => {
      if (e.target.closest('.carousel-nav') || e.target.closest('.carousel-dot')) return;
      const now = Date.now();
      if (now - lastTap < 320) {
        lastTap = 0;
        burst.classList.remove('go');
        void burst.getBoundingClientRect();
        burst.classList.add('go');
        onDoubleTap();
      } else {
        lastTap = now;
      }
    });

    return media;
  }

  function renderPost(p) {
    normalizePostMedia(p);
    const entry = { data: p, expanded: false, refs: {} };
    const r = entry.refs;

    r.uploadBar = h('div', { class: 'post-upload-bar', hidden: !p._uploading });
    r.uploadText = h('span', { class: 'post-upload-status' });
    r.uploadRetry = h('button', { class: 'btn btn-outline btn-xs', type: 'button', text: 'Retry Now', hidden: true });
    r.uploadFill = h('span', { class: 'post-upload-fill' });
    r.uploadBar.append(
      h('div', { class: 'post-upload-row' }, r.uploadText, r.uploadRetry),
      h('div', { class: 'post-upload-track' }, r.uploadFill)
    );

    const media = buildMediaContainer(p, () => {
      if (!p._uploading && !liked.has(p.id)) toggleLike(entry);
    });
    r.media = media;

    r.time = h('time', { class: 'post-time', datetime: new Date(p.ts).toISOString(), text: relTime(p.ts) });
    const head = h('header', { class: 'post-head' },
      avatar(p.name),
      h('div', { class: 'post-who' }, h('strong', { text: p.name }), p.table ? h('span', { class: 'tbl', text: ' · ' + p.table }) : null),
      r.time);

    r.likeCount = h('span', { class: 'count' });
    r.likeBtn = h('button', { class: 'act like', type: 'button' }, icon('heart'), r.likeCount);
    r.likeBtn.addEventListener('click', () => { if (!entry.data._uploading) toggleLike(entry); });

    r.commentCount = h('span', { class: 'count' });
    const commentBtn = h('button', { class: 'act', type: 'button', 'aria-label': 'Comment' }, icon('comment'), r.commentCount);
    commentBtn.addEventListener('click', () => r.input.focus());

    const actions = h('div', { class: 'post-actions' }, r.likeBtn, commentBtn, h('span', { class: 'act-spacer' }));
    if (state.admin) {
      r.adminBtn = h('button', { class: 'btn btn-ghost btn-xs admin-act', type: 'button' });
      r.adminBtn.addEventListener('click', () => adminTogglePost(entry));
      actions.append(r.adminBtn);
    }

    const caption = p.caption ? h('p', { class: 'post-caption' }, h('strong', { text: p.name }), p.caption) : null;

    r.comments = h('div', { class: 'comments' });
    r.input = h('input', { type: 'text', maxlength: '500', placeholder: 'Add a comment…', 'aria-label': 'Add a comment', enterkeyhint: 'send', autocomplete: 'off' });
    r.send = h('button', { class: 'btn btn-primary btn-sm', type: 'submit', text: 'Post' });
    const form = h('form', { class: 'comment-form', novalidate: true }, r.input, r.send);
    form.addEventListener('submit', e => { e.preventDefault(); submitComment(entry); });

    entry.el = h('article', { class: 'post', 'data-id': p.id }, r.uploadBar, head, media, actions, caption, r.comments, form);
    updateLikeUI(entry);
    updateAdminUI(entry);
    renderComments(entry);
    return entry;
  }

  function updateUploadBarUI(entry, { uploading, label, pct, error, onRetry }) {
    const r = entry.refs;
    if (!r || !r.uploadBar) return;
    if (!uploading) {
      r.uploadBar.hidden = true;
      entry.data._uploading = false;
      return;
    }
    entry.data._uploading = true;
    r.uploadBar.hidden = false;
    r.uploadBar.classList.toggle('is-error', !!error);
    r.uploadText.replaceChildren();
    if (!error) r.uploadText.append(h('span', { class: 'spinner' }));
    r.uploadText.append(label || 'Sharing memory…');
    r.uploadFill.style.width = Math.max(6, Math.min(100, Math.round(pct || 10))) + '%';
    if (error && onRetry) {
      r.uploadRetry.hidden = false;
      r.uploadRetry.onclick = onRetry;
    } else {
      r.uploadRetry.hidden = true;
    }
  }

  function updateLikeUI(entry) {
    const on = liked.has(entry.data.id);
    const n = entry.data.likes;
    entry.refs.likeBtn.classList.toggle('is-liked', on);
    entry.refs.likeBtn.setAttribute('aria-pressed', String(on));
    entry.refs.likeBtn.setAttribute('aria-label', (on ? 'Unheart' : 'Heart') + ' this photo · ' + n + (n === 1 ? ' heart' : ' hearts'));
    entry.refs.likeCount.textContent = n > 0 ? String(n) : '';
  }

  function updateAdminUI(entry) {
    const hidden = entry.data.status === 'Hidden';
    entry.el.classList.toggle('is-hidden', hidden);
    if (entry.refs.adminBtn) entry.refs.adminBtn.textContent = hidden ? 'Restore' : 'Hide / Delete';
  }

  function renderComments(entry) {
    const { data: p, refs: r } = entry;
    const list = p.comments || [];
    const n = list.length;
    const cap = CONFIG.PREVIEW_COMMENTS;
    const show = entry.expanded || n <= cap + 1 ? list : list.slice(-cap);
    r.comments.replaceChildren();
    if (show.length < n) {
      r.comments.append(h('button', {
        class: 'view-all', type: 'button', text: 'View all ' + n + ' comments',
        onclick: () => { entry.expanded = true; renderComments(entry); }
      }));
    }
    for (const c of show) {
      const row = h('div', { class: 'comment' + (c.pending ? ' is-pending' : ''), 'data-cid': c.id },
        h('p', null, h('strong', { text: c.name + ': ' }), c.text));
      if (state.admin && !c.pending) {
        row.append(h('button', {
          class: 'comment-x', type: 'button', 'aria-label': 'Hide comment by ' + c.name, text: '✕',
          onclick: () => adminHideComment(entry, c)
        }));
      }
      r.comments.append(row);
    }
    r.commentCount.textContent = n > 0 ? String(n) : '';
  }

  function addPost(p, where, isNew) {
    normalizePostMedia(p);
    if (state.posts.has(p.id)) return state.posts.get(p.id);
    p.comments = p.comments || [];
    const entry = renderPost(p);
    state.posts.set(p.id, entry);
    if (where === 'prepend') {
      state.order.unshift(p.id);
      el.posts.prepend(entry.el);
    } else {
      state.order.push(p.id);
      el.posts.append(entry.el);
    }
    if (isNew) entry.el.classList.add('is-new');
    state.newestTs = Math.max(state.newestTs, p.ts);
    return entry;
  }

  function removePost(id) {
    const entry = state.posts.get(id);
    if (entry) {
      entry.el.remove();
      state.posts.delete(id);
      state.order = state.order.filter(x => x !== id);
    }
    state.pending = state.pending.filter(p => p.id !== id);
    updatePill();
  }

  function renderSkeletons() {
    el.posts.replaceChildren();
    for (let i = 0; i < 2; i++) {
      el.posts.append(h('div', { class: 'post skeleton', 'aria-hidden': 'true' },
        h('div', { class: 'post-head' }, h('span', { class: 'avatar' }), h('div', { class: 'post-who' }, h('div', { class: 'bar', style: 'width:40%' }))),
        h('div', { class: 'post-media' }),
        h('div', { class: 'comments', style: 'padding:14px' }, h('div', { class: 'bar', style: 'width:70%' }))));
    }
  }

  function renderStatus(error) {
    el.status.replaceChildren();
    if (error) {
      el.status.append(h('div', { class: 'empty' },
        h('h2', { text: "Couldn't load the gallery" }),
        h('p', { text: error }),
        h('button', { class: 'btn btn-primary', type: 'button', text: 'Try Again', onclick: () => loadFeed(true) })));
    } else if (!state.order.length && state.loadedOnce) {
      const who = state.filter.type === 'all' ? '' : state.filter.uploader;
      el.status.append(h('div', { class: 'empty' },
        h('h2', { text: who ? 'No photos from ' + who + ' yet' : 'No memories yet' }),
        h('p', { text: who ? 'Check back soon!' : 'Be the first to share a moment from today ✨' }),
        h('button', { class: 'btn btn-primary', type: 'button', text: '📷 Share a Photo', onclick: () => startCapture('gallery') })));
    }
    el.loadMore.hidden = !state.hasMore || !state.order.length;
    el.feedEnd.hidden = state.hasMore || state.order.length < CONFIG.PAGE_SIZE;
  }

  function refreshTimes() {
    state.posts.forEach(e => { e.refs.time.textContent = relTime(e.data.ts); });
  }

  /* ============================== FEED LOADING ============================== */
  async function loadFeed(reset) {
    if (reset) {
      state.gen++;
      state.posts.clear();
      state.order = [];
      state.pending = [];
      state.needsReload = false;
      state.hasMore = false;
      state.newestTs = 0;
      updatePill();
      renderSkeletons();
      el.status.replaceChildren();
      el.loadMore.hidden = true;
      el.feedEnd.hidden = true;
    } else if (state.loading) {
      return;
    }
    const gen = state.gen;
    state.loading = true;
    setBusy(el.loadMore, true, 'Loading…');
    try {
      const q = { limit: CONFIG.PAGE_SIZE, uploader: filterUploader() || undefined };
      const lastId = state.order.filter(id => !state.posts.get(id)?.data?._uploading).pop();
      if (!reset && lastId) {
        const last = state.posts.get(lastId).data;
        q.before = last.ts;
        q.beforeId = last.id;
      }
      const data = await read('feed', q);
      if (gen !== state.gen) return;
      if (reset) {
        el.posts.replaceChildren();
        state.cSince = (data.serverTime || Date.now()) - 60000;
        state.newestTs = data.posts.length ? 0 : (data.serverTime || Date.now()) - 60000;
        // Re-insert any in-progress queued upload cards at the top
        UploadQueue.renderActiveCards();
      }
      data.posts.forEach(p => addPost(p, 'append'));
      state.hasMore = !!data.hasMore;
      state.loadedOnce = true;
      renderStatus();
    } catch (err) {
      if (gen !== state.gen) return;
      if (reset) {
        el.posts.replaceChildren();
        UploadQueue.renderActiveCards();
        renderStatus(err.message);
      } else {
        toast(err.message, 'error');
      }
    } finally {
      if (gen === state.gen) {
        state.loading = false;
        setBusy(el.loadMore, false, 'Load More Memories');
      }
    }
  }

  function setBusy(btn, busy, label) {
    btn.disabled = busy;
    btn.replaceChildren();
    if (busy) btn.append(h('span', { class: 'spinner' }));
    btn.append(label);
  }

  /* ============================== LIVE SYNC ============================== */
  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(sync, CONFIG.POLL_MS);
  }

  async function sync() {
    if (document.hidden || el.feed.hidden || state.syncing || !state.loadedOnce || state.loading) return;
    state.syncing = true;
    const gen = state.gen;
    try {
      const data = await read('sync', {
        since: state.newestTs,
        cSince: state.cSince,
        uploader: filterUploader() || undefined
      });
      if (gen !== state.gen) return;
      state.cSince = data.serverTime - 60000;

      // Likes
      for (const id of Object.keys(data.likes || {})) {
        const entry = state.posts.get(id);
        if (entry && !state.likeBusy.get(id) && entry.data.likes !== data.likes[id]) {
          entry.data.likes = data.likes[id];
          updateLikeUI(entry);
        }
      }

      // Hidden posts
      const hidden = new Set(data.hiddenPosts || []);
      if (state.admin) {
        state.posts.forEach((entry, id) => {
          if (entry.data._uploading) return;
          const st = hidden.has(id) ? 'Hidden' : 'Active';
          if (entry.data.status !== st) { entry.data.status = st; updateAdminUI(entry); }
        });
      } else {
        hidden.forEach(id => { if (state.posts.has(id) || state.pending.some(p => p.id === id)) removePost(id); });
      }

      // Comments
      const touched = new Set();
      const hiddenC = new Set(data.hiddenComments || []);
      state.posts.forEach(entry => {
        const before = entry.data.comments.length;
        entry.data.comments = entry.data.comments.filter(c => !hiddenC.has(c.id));
        if (entry.data.comments.length !== before) touched.add(entry);
      });
      (data.comments || []).forEach(c => {
        const entry = state.posts.get(c.postId);
        if (!entry || entry.data.comments.some(x => x.id === c.id)) return;
        entry.data.comments.push(c);
        entry.data.comments.sort((a, b) => a.ts - b.ts);
        touched.add(entry);
      });
      touched.forEach(renderComments);

      // New posts
      if (data.newCount > (data.fresh || []).length) state.needsReload = true;
      const fresh = (data.fresh || []).filter(p => !state.posts.has(p.id) && !state.pending.some(x => x.id === p.id));
      fresh.forEach(p => { state.newestTs = Math.max(state.newestTs, p.ts); });
      if (fresh.length) {
        if (isNearTop() && !state.needsReload) {
          fresh.slice().reverse().forEach(p => addPost(p, 'prepend', true));
          renderStatus();
        } else {
          state.pending = fresh.concat(state.pending);
        }
      }
      updatePill();
      refreshTimes();
    } catch (e) {
      /* silent — try again next tick */
    } finally {
      state.syncing = false;
    }
  }

  const isNearTop = () => window.scrollY < 80;

  function updatePill() {
    el.newPill.hidden = !(state.pending.length || state.needsReload) || el.feed.hidden;
  }

  function flushPending() {
    if (state.needsReload) {
      loadFeed(true);
    } else if (state.pending.length) {
      state.pending.slice().reverse().forEach(p => addPost(p, 'prepend', true));
      state.pending = [];
      renderStatus();
    }
    updatePill();
  }

  /* ============================== LIKES ============================== */
  function toggleLike(entry) {
    const id = entry.data.id;
    const on = !liked.has(id);
    const delta = on ? 1 : -1;

    if (on) liked.add(id); else liked.delete(id);
    saveLikes();
    entry.data.likes = Math.max(0, entry.data.likes + delta);
    updateLikeUI(entry);
    if (on) {
      entry.refs.likeBtn.classList.remove('pop');
      void entry.refs.likeBtn.offsetWidth;
      entry.refs.likeBtn.classList.add('pop');
    }

    state.likeBusy.set(id, (state.likeBusy.get(id) || 0) + 1);
    const prev = state.likeQueue.get(id) || Promise.resolve();
    const next = prev.then(async () => {
      try {
        const res = await Api.post('like', { postId: id, delta });
        if (state.likeBusy.get(id) === 1 && typeof res.likes === 'number') {
          entry.data.likes = res.likes;
          updateLikeUI(entry);
        }
      } catch (err) {
        if (on) liked.delete(id); else liked.add(id);
        saveLikes();
        entry.data.likes = Math.max(0, entry.data.likes - delta);
        updateLikeUI(entry);
        toast(err.message || "Couldn't save your heart", 'error');
      } finally {
        const n = (state.likeBusy.get(id) || 1) - 1;
        if (n) state.likeBusy.set(id, n); else state.likeBusy.delete(id);
      }
    });
    state.likeQueue.set(id, next);
  }

  /* ============================== COMMENTS ============================== */
  async function submitComment(entry) {
    if (entry.data._uploading) { toast('Wait a moment for the photo upload to finish'); return; }
    const text = cleanText(entry.refs.input.value, 500);
    if (!text) { entry.refs.input.focus(); return; }
    const name = await Identity.require();
    if (!name) return;

    const temp = { id: 'tmp' + Date.now(), postId: entry.data.id, ts: Date.now() + state.skew, name, text, pending: true };
    entry.data.comments.push(temp);
    entry.expanded = entry.expanded || entry.data.comments.length <= CONFIG.PREVIEW_COMMENTS + 1;
    entry.refs.input.value = '';
    renderComments(entry);
    entry.refs.send.disabled = true;
    try {
      const c = await Api.post('comment', { postId: entry.data.id, name, text });
      const i = entry.data.comments.indexOf(temp);
      if (entry.data.comments.some(x => x.id === c.id)) entry.data.comments.splice(i, 1);
      else entry.data.comments[i] = c;
    } catch (err) {
      entry.data.comments = entry.data.comments.filter(x => x !== temp);
      if (!entry.refs.input.value) entry.refs.input.value = text;
      toast(err.message || "Couldn't post your comment", 'error');
    } finally {
      entry.refs.send.disabled = false;
      renderComments(entry);
    }
  }

  /* ============================== IMAGE COMPRESSION (Mobile Data Optimized) ============================== */
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("This photo format isn't supported — try a JPEG or PNG"));
      img.src = src;
    });
  }

  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error("Couldn't read the photo"));
      fr.readAsDataURL(blob);
    });
  }

  /**
   * Resize to ≤ 1280px width / ≤ 1600px height and encode as JPEG @ 0.72 (~120-160 KB).
   * Fast on 3G/LTE mobile data while remaining razor-sharp on phone screens.
   */
  async function compressImage(file) {
    let source, w, h0, cleanup = () => {};
    try {
      if (!window.createImageBitmap) throw new Error('no bitmap');
      source = await createImageBitmap(file, { imageOrientation: 'from-image' });
      w = source.width; h0 = source.height;
      cleanup = () => source.close && source.close();
    } catch (e) {
      const url = URL.createObjectURL(file);
      try {
        source = await loadImage(url);
      } catch (err) {
        URL.revokeObjectURL(url);
        throw err;
      }
      w = source.naturalWidth; h0 = source.naturalHeight;
      cleanup = () => URL.revokeObjectURL(url);
    }
    try {
      if (!w || !h0) throw new Error("Couldn't read this photo");
      const scale = Math.min(1, CONFIG.MAX_WIDTH / w, CONFIG.MAX_HEIGHT / h0);
      const cw = Math.round(w * scale), ch = Math.round(h0 * scale);
      const canvas = document.createElement('canvas');
      canvas.width = cw; canvas.height = ch;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, cw, ch);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, cw, ch);
      const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', CONFIG.JPEG_QUALITY));
      const dataUrl = blob ? await blobToDataURL(blob) : canvas.toDataURL('image/jpeg', CONFIG.JPEG_QUALITY);
      canvas.width = canvas.height = 0;
      return { dataUrl, size: blob ? blob.size : Math.round(dataUrl.length * 0.75), width: cw, height: ch };
    } finally {
      cleanup();
    }
  }

  /* ============================== PERSISTENT BACKGROUND UPLOAD QUEUE (IndexedDB) ============================== */
  const UploadQueue = (() => {
    const DB_NAME = 'wg_upload_queue_v2';
    const STORE = 'jobs';
    const jobs = new Map(); // jobId -> job
    let running = false;

    function openDB() {
      return new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error('no idb'));
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    async function dbPut(job) {
      try {
        const db = await openDB();
        await new Promise((res, rej) => {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).put(job);
          tx.oncomplete = () => { db.close(); res(); };
          tx.onerror = () => { db.close(); rej(tx.error); };
        });
      } catch (e) { /* memory map still holds job */ }
    }

    async function dbDelete(id) {
      try {
        const db = await openDB();
        await new Promise((res, rej) => {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).delete(id);
          tx.oncomplete = () => { db.close(); res(); };
          tx.onerror = () => { db.close(); rej(tx.error); };
        });
      } catch (e) { /* noop */ }
    }

    async function dbLoadAll() {
      try {
        const db = await openDB();
        return await new Promise((res, rej) => {
          const tx = db.transaction(STORE, 'readonly');
          const r = tx.objectStore(STORE).getAll();
          r.onsuccess = () => { db.close(); res(r.result || []); };
          r.onerror = () => { db.close(); rej(r.error); };
        });
      } catch (e) {
        return [];
      }
    }

    function jobToOptimisticPost(job) {
      const urls = job.items.map(it => it.url || it.dataUrl);
      const fileIds = job.items.map(it => it.fileId || '');
      return {
        id: job.id,
        ts: job.ts,
        name: job.name,
        table: job.table,
        caption: job.caption,
        url: urls[0] || '',
        fileId: fileIds[0] || '',
        urls,
        fileIds,
        likes: 0,
        status: 'Active',
        comments: [],
        _uploading: true
      };
    }

    function ensureCardInFeed(job) {
      if (!matchesFilter(job)) return null;
      let entry = state.posts.get(job.id);
      if (!entry) {
        entry = addPost(jobToOptimisticPost(job), 'prepend', true);
        renderStatus();
      }
      return entry;
    }

    function renderActiveCards() {
      Array.from(jobs.values())
        .sort((a, b) => a.ts - b.ts)
        .forEach(job => {
          const entry = ensureCardInFeed(job);
          if (entry) refreshJobCard(job);
        });
    }

    function refreshJobCard(job, errText) {
      const entry = state.posts.get(job.id);
      if (!entry) return;
      const total = job.items.length;
      const done = job.items.filter(it => it.url).length;
      if (errText) {
        updateUploadBarUI(entry, {
          uploading: true,
          error: true,
          pct: Math.max(10, Math.round((done / total) * 100)),
          label: errText,
          onRetry: () => {
            job.paused = false;
            refreshJobCard(job);
            processQueue();
          }
        });
      } else {
        const label = total > 1
          ? 'Sharing memory (' + Math.min(total, done + 1) + ' of ' + total + ' photos)…'
          : 'Sharing your photo…';
        const pct = Math.round(((done + 0.35) / (total + 0.3)) * 100);
        updateUploadBarUI(entry, { uploading: true, error: false, pct, label });
      }
    }

    async function enqueue({ name, table, caption, files }) {
      const id = genClientId();
      const ts = Date.now() + state.skew;

      // Compress images up-front (fast on local CPU, ~100ms per photo)
      const items = [];
      for (const f of files) {
        const c = await compressImage(f);
        items.push({
          dataUrl: c.dataUrl,
          size: c.size,
          fileId: '',
          url: ''
        });
      }

      const job = { id, ts, name, table, caption, items, retries: 0, paused: false };
      jobs.set(id, job);
      await dbPut(job);

      ensureCardInFeed(job);
      refreshJobCard(job);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      processQueue();
      return job;
    }

    async function uploadSingleJob(job) {
      const total = job.items.length;

      // Upload each photo one at a time so mobile data never chokes on a huge payload
      for (let i = 0; i < total; i++) {
        const it = job.items[i];
        if (it.url) continue; // Already uploaded in a previous attempt!
        refreshJobCard(job);

        const b64 = it.dataUrl.slice(it.dataUrl.indexOf(',') + 1);

        // If it's a 1-photo post, we can upload & create the post in 1 request, OR use uploadMedia + createPost.
        // Using uploadMedia + createPost for all posts (with automatic fallback to legacy 'upload' if backend wasn't updated yet).
        try {
          const mediaRes = await Api.post('uploadMedia', {
            name: job.name,
            table: job.table,
            caption: job.caption,
            index: i + 1,
            total,
            mime: 'image/jpeg',
            image: b64
          }, 90000);
          it.fileId = mediaRes.fileId || '';
          it.url = mediaRes.url || '';
          await dbPut(job);
        } catch (err) {
          // Graceful fallback if the live Apps Script deployment is still on v1 (before 'uploadMedia' was deployed)
          if (/Unknown action/i.test(err.message || '')) {
            const legacyPost = await Api.post('upload', {
              clientId: job.id,
              name: job.name,
              table: job.table,
              caption: job.caption,
              mime: 'image/jpeg',
              image: b64,
              images: job.items.map(x => x.dataUrl.slice(x.dataUrl.indexOf(',') + 1))
            }, 120000);
            await finalizeJobSuccess(job, legacyPost);
            return;
          }
          throw err;
        }
      }

      // All photos are in Google Drive! Now finalize the single post row in Google Sheets.
      const finalPost = await Api.post('createPost', {
        clientId: job.id,
        name: job.name,
        table: job.table,
        caption: job.caption,
        media: job.items.map(it => ({ fileId: it.fileId, url: it.url }))
      }, 45000);

      await finalizeJobSuccess(job, finalPost);
    }

    async function finalizeJobSuccess(job, serverPost) {
      jobs.delete(job.id);
      await dbDelete(job.id);

      normalizePostMedia(serverPost);
      state.newestTs = Math.max(state.newestTs, serverPost.ts || job.ts);

      const entry = state.posts.get(job.id);
      if (entry) {
        entry.data._uploading = false;
        entry.data.ts = serverPost.ts || entry.data.ts;
        // Keep local dataUrls in the live DOM session so images don't flicker, while storing canonical URLs
        if (serverPost.id && serverPost.id !== job.id) {
          state.posts.delete(job.id);
          entry.data.id = serverPost.id;
          entry.el.setAttribute('data-id', serverPost.id);
          state.posts.set(serverPost.id, entry);
          const idx = state.order.indexOf(job.id);
          if (idx >= 0) state.order[idx] = serverPost.id;
        }
        updateUploadBarUI(entry, { uploading: false });
      } else if (matchesFilter(serverPost)) {
        addPost(serverPost, 'prepend', true);
        renderStatus();
      }
      toast(job.items.length > 1 ? 'Shared post with ' + job.items.length + ' photos 💛' : 'Memory shared 💛');
    }

    async function processQueue() {
      if (running) return;
      running = true;
      try {
        while (true) {
          const next = Array.from(jobs.values()).find(j => !j.paused);
          if (!next) break;
          try {
            await uploadSingleJob(next);
          } catch (err) {
            next.retries = (next.retries || 0) + 1;
            if (next.retries <= 3 && navigator.onLine !== false) {
              const waitMs = 1500 * Math.pow(2, next.retries - 1);
              refreshJobCard(next, 'Weak signal — auto-retrying (' + next.retries + '/3)…');
              await sleep(waitMs);
            } else {
              next.paused = true;
              refreshJobCard(
                next,
                navigator.onLine === false
                  ? 'Waiting for signal — will auto-resume'
                  : 'Slow connection — tap Retry to resume'
              );
            }
          }
        }
      } finally {
        running = false;
      }
    }

    async function restoreFromDisk() {
      const saved = await dbLoadAll();
      saved.sort((a, b) => a.ts - b.ts);
      for (const job of saved) {
        job.paused = false;
        jobs.set(job.id, job);
      }
      if (saved.length) {
        renderActiveCards();
        processQueue();
      }
    }

    function resumeAll() {
      let hasPaused = false;
      jobs.forEach(j => {
        if (j.paused) {
          j.paused = false;
          j.retries = 0;
          hasPaused = true;
          refreshJobCard(j);
        }
      });
      if (hasPaused || jobs.size) processQueue();
    }

    return {
      enqueue,
      restoreFromDisk,
      renderActiveCards,
      resumeAll,
      hasActive: () => jobs.size > 0
    };
  })();

  /* ============================== CAPTURE / UPLOAD FLOW ============================== */
  let addMoreInput = null;

  async function startCapture(kind) {
    const name = await Identity.require();
    if (!name) return;
    (kind === 'camera' ? el.cameraInput : el.galleryInput).click();
  }

  function onFilesChosen(input, sourceKind) {
    let files = Array.from(input.files || []);
    input.value = '';
    files = files.filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(f.name));
    if (!files.length) { toast('Please choose a photo', 'error'); return; }

    // Camera button always does 1 photo per capture; Gallery allows 1..10 photos in 1 single post
    const maxAllowed = sourceKind === 'camera' ? 1 : CONFIG.MAX_BATCH;
    if (files.length > maxAllowed) {
      toast('Up to ' + maxAllowed + ' photos in one post — we picked the first ' + maxAllowed);
      files = files.slice(0, maxAllowed);
    }
    openUploadModal(files, sourceKind);
  }

  function openUploadModal(initialFiles, sourceKind) {
    const allowMultiple = sourceKind !== 'camera';
    let selected = initialFiles.map(file => ({ file, url: URL.createObjectURL(file) }));

    const titleEl = h('h2');
    const subEl = h('p', { class: 'sub' });
    const grid = h('div', { class: 'preview-grid' });
    const caption = h('textarea', { class: 'field', rows: '2', maxlength: '300', placeholder: 'Add a caption (optional)', 'aria-label': 'Caption' });
    const counter = h('p', { class: 'field-hint', text: '0/300' });
    caption.addEventListener('input', () => { counter.textContent = caption.value.length + '/300'; });

    const cancelBtn = h('button', { class: 'btn btn-ghost btn-lg', type: 'button', text: 'Cancel' });
    const shareBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'button' });

    function renderPreviewGrid() {
      const n = selected.length;
      titleEl.textContent = n > 1 ? 'Share 1 post (' + n + ' photos)' : 'Share this memory';
      subEl.textContent = n > 1
        ? 'Guests can swipe left & right through all ' + n + ' photos in one post'
        : (allowMultiple ? 'Tap + Add to include up to 10 swipeable photos in this post' : 'Ready to share with all guests');
      shareBtn.textContent = n > 1 ? 'Share Post (' + n + ')' : 'Share Photo';
      grid.classList.toggle('single', n === 1 && !allowMultiple);
      grid.replaceChildren();

      selected.forEach((item, idx) => {
        const thumb = h('div', { class: 'thumb' },
          h('img', { src: item.url, alt: 'Selected photo ' + (idx + 1) }),
          n > 1 ? h('span', { class: 'thumb-badge', text: (idx + 1) + '/' + n }) : null,
          n > 1 ? h('button', {
            class: 'thumb-remove',
            type: 'button',
            'aria-label': 'Remove photo ' + (idx + 1),
            text: '✕',
            onclick: () => {
              URL.revokeObjectURL(item.url);
              selected.splice(idx, 1);
              renderPreviewGrid();
            }
          }) : null
        );
        grid.append(thumb);
      });

      if (allowMultiple && n < CONFIG.MAX_BATCH) {
        const addTile = h('button', {
          class: 'thumb-add',
          type: 'button',
          onclick: () => pickMoreFiles()
        }, h('span', { style: 'font-size:20px;line-height:1', text: '＋' }), h('span', { text: 'Add (' + n + '/' + CONFIG.MAX_BATCH + ')' }));
        grid.append(addTile);
      }
    }

    function pickMoreFiles() {
      if (!addMoreInput) {
        addMoreInput = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
        document.body.append(addMoreInput);
      }
      addMoreInput.onchange = () => {
        const extra = Array.from(addMoreInput.files || [])
          .filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(f.name));
        addMoreInput.value = '';
        if (!extra.length) return;
        const room = CONFIG.MAX_BATCH - selected.length;
        const toAdd = extra.slice(0, room);
        if (extra.length > room) toast('Max ' + CONFIG.MAX_BATCH + ' photos per post');
        toAdd.forEach(file => selected.push({ file, url: URL.createObjectURL(file) }));
        renderPreviewGrid();
      };
      addMoreInput.click();
    }

    renderPreviewGrid();

    const who = 'Posting as ' + Identity.name + (state.table ? ' · ' + state.table : '');
    const m = Modal.open({
      label: 'Share photos',
      content: [
        titleEl,
        subEl,
        grid,
        caption,
        counter,
        h('p', { class: 'tag-line', text: who }),
        h('div', { class: 'modal-actions' }, cancelBtn, shareBtn)
      ]
    });
    m.result.then(() => setTimeout(() => selected.forEach(it => URL.revokeObjectURL(it.url)), 500));
    cancelBtn.addEventListener('click', () => m.close(false));

    shareBtn.addEventListener('click', async () => {
      if (!selected.length) return;
      setBusy(shareBtn, true, 'Preparing…');
      cancelBtn.disabled = caption.disabled = true;
      const capText = cleanText(caption.value, 300);
      const files = selected.map(it => it.file);
      try {
        await UploadQueue.enqueue({
          name: Identity.name,
          table: state.table,
          caption: capText,
          files
        });
        m.close(true);
      } catch (err) {
        toast(err.message || "Couldn't read photo", 'error');
        setBusy(shareBtn, false, selected.length > 1 ? 'Share Post (' + selected.length + ')' : 'Share Photo');
        cancelBtn.disabled = caption.disabled = false;
      }
    });
  }

  /* ============================== FILTERS ============================== */
  async function onFilterClick(type) {
    if (type === 'mine') {
      const name = await Identity.require();
      if (!name) return;
      setFilter('mine', name);
    } else if (type === 'guest') {
      const name = await pickGuest();
      if (name) setFilter('guest', name);
    } else {
      setFilter('all');
    }
  }

  function setFilter(type, uploader) {
    state.filter = { type, uploader: type === 'mine' ? Identity.name : (uploader || '') };
    $$('.chip', el.filters).forEach(c => {
      const on = c.dataset.filter === type;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-pressed', String(on));
    });
    el.guestChip.textContent = type === 'guest' ? state.filter.uploader + ' ▾' : 'By Guest ▾';
    window.scrollTo({ top: 0 });
    loadFeed(true);
  }

  function pickGuest() {
    const search = h('input', { class: 'field', type: 'search', placeholder: 'Search guests…', 'aria-label': 'Search guests', autocomplete: 'off', 'data-autofocus': true });
    const list = h('div', { class: 'guest-list' }, h('div', { class: 'center-spin' }, h('span', { class: 'spinner' })));
    const m = Modal.open({
      label: 'Filter by guest',
      content: [
        h('h2', { text: 'Photos by guest' }),
        h('p', { class: 'sub', text: 'See every memory a guest has shared' }),
        search, list,
        h('div', { class: 'modal-actions' }, h('button', { class: 'btn btn-ghost btn-lg', type: 'button', text: 'Close', onclick: () => m.close(null) }))
      ]
    });
    let guests = [];
    const draw = () => {
      const q = norm(search.value);
      const shown = guests.filter(g => norm(g).includes(q));
      list.replaceChildren();
      if (!shown.length) {
        list.append(h('div', { class: 'none', text: guests.length ? 'No guests match "' + search.value + '"' : 'No photos shared yet' }));
        return;
      }
      shown.forEach(g => list.append(h('button', { type: 'button', onclick: () => m.close(g) }, avatar(g), h('span', { text: g }))));
    };
    search.addEventListener('input', draw);
    Api.get('guests', {}).then(d => { guests = d.guests || []; draw(); })
      .catch(err => { list.replaceChildren(h('div', { class: 'none', text: err.message })); });
    return m.result;
  }

  /* ============================== ADMIN ============================== */
  function openAdminLogin() {
    const input = h('input', { class: 'field', type: 'password', autocomplete: 'current-password', placeholder: 'Passcode', 'aria-label': 'Admin passcode', 'data-autofocus': true });
    const err = h('p', { class: 'field-error', role: 'alert' });
    const ok = h('button', { class: 'btn btn-primary btn-lg', type: 'submit', text: 'Unlock' });
    const form = h('form', { novalidate: true },
      h('h2', { text: 'Admin access' }),
      h('p', { class: 'sub', text: 'Enter the moderation passcode' }),
      input, err,
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn btn-ghost btn-lg', type: 'button', text: 'Cancel', onclick: () => m.close(null) }), ok));
    const m = Modal.open({ content: form, label: 'Admin access' });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const pass = input.value;
      if (!pass) { input.focus(); return; }
      setBusy(ok, true, 'Checking…');
      err.textContent = '';
      try {
        await Api.post('adminVerify', { pass });
        m.close(true);
        enableAdmin(pass);
      } catch (ex) {
        err.textContent = ex.message || 'Incorrect passcode';
        input.select();
      } finally {
        setBusy(ok, false, 'Unlock');
      }
    });
  }

  function enableAdmin(pass) {
    state.admin = pass;
    SS.set(K.admin, pass);
    document.body.classList.add('is-admin');
    el.adminBanner.hidden = false;
    toast('Admin mode on');
    loadFeed(true);
  }

  function exitAdmin(silent) {
    state.admin = '';
    SS.del(K.admin);
    document.body.classList.remove('is-admin');
    el.adminBanner.hidden = true;
    if (!silent) toast('Admin mode off');
    loadFeed(true);
  }

  function handleAdminError(err) {
    toast(err.message || 'Action failed', 'error');
    if (/passcode|attempts/i.test(err.message || '')) exitAdmin(true);
  }

  async function adminTogglePost(entry) {
    const hide = entry.data.status !== 'Hidden';
    if (hide) {
      const yes = await Modal.confirm({
        title: 'Hide this post?',
        message: 'It will be removed from the guest gallery. The original photos stay safely in Google Drive and you can restore the post anytime.',
        okText: 'Hide Post',
        danger: true
      });
      if (!yes) return;
    }
    const btn = entry.refs.adminBtn;
    btn.disabled = true;
    try {
      const status = hide ? 'Hidden' : 'Active';
      await Api.post('setPostStatus', { pass: state.admin, postId: entry.data.id, status });
      entry.data.status = status;
      updateAdminUI(entry);
      toast(hide ? 'Post hidden from guests' : 'Post restored');
    } catch (err) {
      handleAdminError(err);
    } finally {
      btn.disabled = false;
    }
  }

  async function adminHideComment(entry, c) {
    const yes = await Modal.confirm({ title: 'Hide this comment?', message: '"' + c.text.slice(0, 120) + '" — ' + c.name, okText: 'Hide Comment', danger: true });
    if (!yes) return;
    try {
      await Api.post('hideComment', { pass: state.admin, commentId: c.id });
      entry.data.comments = entry.data.comments.filter(x => x.id !== c.id);
      renderComments(entry);
      toast('Comment hidden');
    } catch (err) {
      handleAdminError(err);
    }
  }

  let titleTaps = [];
  function onTitleTap() {
    const now = Date.now();
    titleTaps = titleTaps.filter(t => now - t < CONFIG.ADMIN_TAP_WINDOW);
    titleTaps.push(now);
    if (titleTaps.length >= CONFIG.ADMIN_TAPS) {
      titleTaps = [];
      if (state.admin) toast('Admin mode is already on');
      else openAdminLogin();
    }
  }

  /* ============================== VIEWS ============================== */
  let feedScroll = 0;
  function showWelcome() {
    if (!el.feed.hidden) feedScroll = window.scrollY;
    el.feed.hidden = true;
    el.welcome.hidden = false;
    updatePill();
    window.scrollTo(0, 0);
  }

  function enterFeed() {
    SS.set(K.entered, true);
    el.welcome.hidden = true;
    el.feed.hidden = false;
    window.scrollTo(0, feedScroll);
    if (!state.loadedOnce && !state.loading) loadFeed(true);
    startPolling();
    updatePill();
    if (params.get('admin') === 'true' && !state.admin) {
      params.delete('admin');
      const qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
      setTimeout(openAdminLogin, 300);
    }
  }

  /* ============================== MOCK BACKEND (demo mode) ============================== */
  const Mock = (() => {
    const KEY = 'wg_mock_v2';
    const PASS = 'demo';
    const NAMES = ['Maria', 'Jon', 'Lia', 'Tita Rose', 'Paolo', 'Bea', 'Carlo', 'Mika', 'Ninong Ben'];
    const CAPTIONS = ['First dance under the lights ✨', 'Swipe to see our table shots! 🥂', '', 'Cheers to forever 🥂', 'That cake though 😍', '', 'Our table squad 💛', 'Golden hour magic', '', 'Best wedding ever!', 'Tears of joy 😭', ''];
    const TINTS = [['#E8DFD5', '#A68A64'], ['#F3E7DA', '#6F4E37'], ['#EADBC8', '#8C6E54'], ['#F6EEE6', '#B89B78'], ['#EFE2D3', '#5E4130']];

    function img(i, label) {
      const t = TINTS[i % TINTS.length];
      const tall = i % 3 !== 0;
      const w = 800, hh = tall ? 1000 : 800;
      const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='" + w + "' height='" + hh + "' viewBox='0 0 " + w + ' ' + hh + "'>" +
        "<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='" + t[0] + "'/><stop offset='1' stop-color='" + t[1] + "'/></linearGradient></defs>" +
        "<rect width='100%' height='100%' fill='url(#g)'/>" +
        "<circle cx='" + w / 2 + "' cy='" + (hh / 2 - 40) + "' r='110' fill='none' stroke='white' stroke-opacity='.75' stroke-width='3'/>" +
        "<text x='50%' y='" + (hh / 2 - 22) + "' font-family='Georgia' font-size='64' fill='white' text-anchor='middle'>A&amp;R</text>" +
        "<text x='50%' y='" + (hh / 2 + 130) + "' font-family='Georgia' font-style='italic' font-size='38' fill='white' fill-opacity='.9' text-anchor='middle'>" + (label || ('Memory ' + (i + 1))) + '</text></svg>';
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }

    const id = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

    function seed() {
      const now = Date.now();
      const posts = [], comments = [];
      for (let i = 0; i < 14; i++) {
        const pid = 'Pdemo' + i;
        const ts = now - (i * 9 + 2) * 60000;
        const urls = i === 1
          ? [img(i, 'Table 2 · Shot 1'), img(i + 2, 'Table 2 · Shot 2'), img(i + 4, 'Table 2 · Shot 3')]
          : [img(i)];
        posts.push({ id: pid, ts, name: NAMES[i % NAMES.length], table: i % 4 === 3 ? '' : 'Table ' + ((i % 6) + 1), caption: CAPTIONS[i % CAPTIONS.length], url: urls[0], urls, fileId: '', fileIds: urls.map(() => ''), likes: (i * 7) % 23, status: 'Active' });
        const nc = i % 4;
        for (let j = 0; j < nc; j++) {
          comments.push({ id: 'Cdemo' + i + '_' + j, postId: pid, ts: ts + (j + 1) * 45000, name: NAMES[(i + j + 2) % NAMES.length], text: ['So beautiful! 😍', 'Love this!', 'Crying already 😭', 'Congratulations! 💛'][(i + j) % 4], status: 'Active' });
        }
      }
      return { posts, comments };
    }

    let db = LS.get(KEY, null) || seed();
    function save() {
      if (LS.set(KEY, db)) return;
      const lite = {
        posts: db.posts.map((p, i) => Object.assign({}, p, {
          url: img(i),
          urls: (p.urls || [p.url]).map((_, k) => img(i + k))
        })),
        comments: db.comments
      };
      LS.set(KEY, lite);
    }
    save();

    const cmp = (a, b) => (b.ts - a.ts) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
    const withComments = list => list.map(p => Object.assign({}, normalizePostMedia(p), {
      comments: db.comments.filter(c => c.postId === p.id && c.status !== 'Hidden').sort((a, b) => a.ts - b.ts)
    }));
    const isAdmin = pass => pass === PASS;
    const requireAdmin = pass => { if (!isAdmin(pass)) throw new ApiError('Incorrect passcode'); };

    async function handle(action, b) {
      await sleep(action === 'uploadMedia' ? 350 : 180);
      const now = Date.now();
      const admin = isAdmin(b.pass);
      switch (action) {
        case 'feed': {
          let list = db.posts.filter(p => admin || p.status !== 'Hidden');
          if (b.uploader) list = list.filter(p => norm(p.name) === norm(b.uploader));
          list.sort(cmp);
          if (b.before) list = list.filter(p => p.ts < Number(b.before) || (p.ts === Number(b.before) && p.id < String(b.beforeId || '')));
          const limit = Number(b.limit) || 10;
          return { posts: withComments(list.slice(0, limit)), hasMore: list.length > limit, admin, serverTime: now };
        }
        case 'sync': {
          let fresh = db.posts.filter(p => p.ts > Number(b.since || 0) && (admin || p.status !== 'Hidden'));
          if (b.uploader) fresh = fresh.filter(p => norm(p.name) === norm(b.uploader));
          fresh.sort(cmp);
          const likes = {};
          db.posts.forEach(p => { likes[p.id] = p.likes; });
          return {
            newCount: fresh.length,
            fresh: withComments(fresh.slice(0, 20)),
            likes,
            comments: db.comments.filter(c => c.status !== 'Hidden' && c.ts > Number(b.cSince || 0)),
            hiddenPosts: db.posts.filter(p => p.status === 'Hidden').map(p => p.id),
            hiddenComments: db.comments.filter(c => c.status === 'Hidden').map(c => c.id),
            serverTime: now
          };
        }
        case 'guests': {
          const seen = new Map();
          db.posts.filter(p => p.status !== 'Hidden').forEach(p => { if (!seen.has(norm(p.name))) seen.set(norm(p.name), p.name); });
          return { guests: Array.from(seen.values()).sort((x, y) => x.localeCompare(y)) };
        }
        case 'uploadMedia': {
          const fid = id('F');
          return {
            fileId: fid,
            url: 'data:' + (b.mime || 'image/jpeg') + ';base64,' + b.image,
            serverTime: now
          };
        }
        case 'createPost': {
          if (!b.name) throw new ApiError('Please tell us your name first');
          const cid = b.clientId || id('P');
          const existing = db.posts.find(x => x.id === cid);
          if (existing) return Object.assign({}, existing, { comments: [], serverTime: now });
          const media = Array.isArray(b.media) ? b.media : [];
          const urls = media.map(m => m.url);
          const fileIds = media.map(m => m.fileId || '');
          const p = {
            id: cid,
            ts: now,
            name: b.name,
            table: b.table || '',
            caption: b.caption || '',
            url: urls[0] || '',
            fileId: fileIds[0] || '',
            urls,
            fileIds,
            likes: 0,
            status: 'Active'
          };
          db.posts.push(p);
          save();
          return Object.assign({}, p, { comments: [], serverTime: now });
        }
        case 'upload': {
          if (!b.name) throw new ApiError('Please tell us your name first');
          const imgs = Array.isArray(b.images) && b.images.length ? b.images : [b.image];
          const urls = imgs.map(raw => 'data:' + (b.mime || 'image/jpeg') + ';base64,' + raw);
          const p = { id: b.clientId || id('P'), ts: now, name: b.name, table: b.table || '', caption: b.caption || '', url: urls[0], urls, fileId: '', fileIds: urls.map(() => ''), likes: 0, status: 'Active' };
          db.posts.push(p); save();
          return Object.assign({}, p, { comments: [], serverTime: now });
        }
        case 'like': {
          const p = db.posts.find(x => x.id === b.postId);
          if (!p) throw new ApiError('Post not found');
          p.likes = Math.max(0, p.likes + (b.delta > 0 ? 1 : -1)); save();
          return { postId: p.id, likes: p.likes };
        }
        case 'comment': {
          if (!b.text) throw new ApiError('Comment is empty');
          const c = { id: id('C'), postId: b.postId, ts: now, name: b.name, text: b.text, status: 'Active' };
          db.comments.push(c); save();
          return c;
        }
        case 'adminVerify': requireAdmin(b.pass); return { ok: true };
        case 'setPostStatus': {
          requireAdmin(b.pass);
          const p = db.posts.find(x => x.id === b.postId);
          if (!p) throw new ApiError('Post not found');
          p.status = b.status === 'Active' ? 'Active' : 'Hidden'; save();
          return { postId: p.id, status: p.status };
        }
        case 'hideComment': {
          requireAdmin(b.pass);
          const c = db.comments.find(x => x.id === b.commentId);
          if (!c) throw new ApiError('Comment not found');
          c.status = 'Hidden'; save();
          return { commentId: c.id, status: 'Hidden' };
        }
        default: throw new ApiError('Unknown action');
      }
    }

    const hooks = {
      addPost(name) {
        const i = db.posts.length;
        const u = img(i);
        db.posts.push({ id: id('P'), ts: Date.now(), name: name || NAMES[i % NAMES.length], table: 'Table ' + ((i % 6) + 1), caption: 'Fresh from the dance floor 💃', url: u, urls: [u], fileId: '', fileIds: [''], likes: 0, status: 'Active' });
        save();
      },
      bumpLikes() { db.posts.forEach(p => { p.likes += 1; }); save(); },
      addComment(postId, text) {
        const p = postId ? db.posts.find(x => x.id === postId) : db.posts.slice().sort(cmp)[0];
        db.comments.push({ id: id('C'), postId: p.id, ts: Date.now(), name: 'Tita Rose', text: text || 'Ang ganda! 💛', status: 'Active' });
        save();
      },
      syncNow: () => sync(),
      reset() { LS.del(KEY); location.reload(); }
    };

    return { handle, hooks };
  })();

  /* ============================== BOOT ============================== */
  function boot() {
    $$('[data-couple]').forEach(n => { n.textContent = CONFIG.COUPLE; });
    $$('[data-date]').forEach(n => { n.textContent = CONFIG.DATE; });
    document.title = CONFIG.COUPLE + ' · Wedding Gallery';

    state.table = initTable();
    if (state.table) {
      el.welcomeTable.textContent = '📍 You\u2019re at ' + state.table;
      el.welcomeTable.hidden = false;
      el.headerTable.textContent = state.table;
      el.headerTable.hidden = false;
    }

    renderIdentity();
    if (state.admin) { document.body.classList.add('is-admin'); el.adminBanner.hidden = false; }

    el.enter.addEventListener('click', enterFeed);
    el.info.addEventListener('click', showWelcome);
    el.identity.addEventListener('click', () => Identity.edit());
    el.title.addEventListener('click', onTitleTap);
    el.adminExit.addEventListener('click', () => exitAdmin());
    el.camera.addEventListener('click', () => startCapture('camera'));
    el.upload.addEventListener('click', () => startCapture('gallery'));
    el.cameraInput.addEventListener('change', () => onFilesChosen(el.cameraInput, 'camera'));
    el.galleryInput.addEventListener('change', () => onFilesChosen(el.galleryInput, 'gallery'));
    el.filters.addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (chip) onFilterClick(chip.dataset.filter);
    });
    el.loadMore.addEventListener('click', () => loadFeed(false));
    el.newPill.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      flushPending();
    });

    let scrollRaf = 0;
    window.addEventListener('scroll', () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        if (isNearTop() && state.pending.length && !state.needsReload) flushPending();
      });
    }, { passive: true });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        UploadQueue.resumeAll();
        sync();
        refreshTimes();
      }
    });
    window.addEventListener('online', () => {
      toast('Back online — resuming uploads');
      UploadQueue.resumeAll();
      sync();
    });
    window.addEventListener('offline', () => toast("You're offline — photos will upload automatically when signal returns", 'error'));
    window.addEventListener('beforeunload', e => { if (UploadQueue.hasActive()) { e.preventDefault(); e.returnValue = ''; } });
    setInterval(refreshTimes, 60000);

    loadFeed(true).then(() => UploadQueue.restoreFromDisk());

    if (SS.get(K.entered, false)) enterFeed();
    else el.welcome.hidden = false;

    if (MOCK) {
      window.__wgMock = Mock.hooks;
      if (!SS.get(K.demoNote, false)) {
        SS.set(K.demoNote, true);
        setTimeout(() => toast('Demo mode — remove ?mock=1 to use live backend'), 600);
      }
    }
  }

  boot();
})();
