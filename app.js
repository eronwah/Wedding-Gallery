/* =========================================================
   Aaron & Ram — Wedding Gallery (frontend)
   Vanilla JS · no dependencies · mobile-first
   ========================================================= */
(function () {
  'use strict';

  /* ============================== CONFIG ============================== */
  const CONFIG = {
    // 1) Paste your Apps Script Web App URL (ends with /exec) here.
    //    Leave empty to run in DEMO mode with a local mock backend.
    API_URL: 'https://script.google.com/macros/s/AKfycbwTeVyBQLwp37zSc5o48zflcMgNrKJfJYZGQeZRQOPWzXIDWXkAxvDVyiOuTiIAlAAz/exec',

    COUPLE: 'Aaron & Ram',
    DATE: 'July 28, 2027',

    PAGE_SIZE: 10,            // posts per page ("Load More Memories")
    POLL_MS: 20000,           // live sync interval
    MAX_BATCH: 10,            // max photos per multi-select upload
    MAX_WIDTH: 1600,          // client-side resize (px)
    MAX_HEIGHT: 2400,         // safety cap for very tall panoramas
    JPEG_QUALITY: 0.8,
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
    comment: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4A8 8 0 1 1 20 12z"/></svg>'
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
      }, timeout || 25000);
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
      if (e.name === 'AbortError') throw new Error('Connection timed out — please try again');
      if (e instanceof TypeError) throw new Error(navigator.onLine === false ? "You're offline" : 'Network error — please try again');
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
    uploading: false,
    syncing: false,
    pollTimer: 0
  };

  const filterUploader = () => (state.filter.type === 'all' ? '' : state.filter.uploader);
  const matchesFilter = p => state.filter.type === 'all' || norm(p.name) === norm(state.filter.uploader);

  /* ============================== FEED RENDERING ============================== */
  function renderPost(p) {
    const entry = { data: p, expanded: false, refs: {} };
    const r = entry.refs;

    const img = h('img', { alt: 'Photo shared by ' + p.name, loading: 'lazy', decoding: 'async', draggable: 'false' });
    const burst = icon('burst');
    const media = h('div', { class: 'post-media' }, img, burst);
    img.addEventListener('load', () => {
      if (img.naturalWidth && img.naturalHeight) {
        const ratio = Math.min(1.91, Math.max(0.8, img.naturalWidth / img.naturalHeight));
        media.style.aspectRatio = String(ratio);
      }
      img.classList.add('loaded');
      media.classList.add('loaded');
    });
    img.addEventListener('error', () => {
      if (!img.dataset.fallback && p.fileId) {
        img.dataset.fallback = '1';
        img.src = thumbUrl(p.fileId);
      } else if (!media.querySelector('.media-error')) {
        media.classList.add('loaded');
        media.append(h('div', { class: 'media-error', text: 'Photo unavailable' }));
      }
    });
    img.src = safeUrl(p.url);

    // Double-tap to heart
    let lastTap = 0;
    media.addEventListener('click', () => {
      const now = Date.now();
      if (now - lastTap < 320) {
        lastTap = 0;
        burst.classList.remove('go');
        void burst.getBoundingClientRect();
        burst.classList.add('go');
        if (!liked.has(p.id)) toggleLike(entry);
      } else {
        lastTap = now;
      }
    });

    r.time = h('time', { class: 'post-time', datetime: new Date(p.ts).toISOString(), text: relTime(p.ts) });
    const head = h('header', { class: 'post-head' },
      avatar(p.name),
      h('div', { class: 'post-who' }, h('strong', { text: p.name }), p.table ? h('span', { class: 'tbl', text: ' · ' + p.table }) : null),
      r.time);

    r.likeCount = h('span', { class: 'count' });
    r.likeBtn = h('button', { class: 'act like', type: 'button' }, icon('heart'), r.likeCount);
    r.likeBtn.addEventListener('click', () => toggleLike(entry));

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

    entry.el = h('article', { class: 'post', 'data-id': p.id }, head, media, actions, caption, r.comments, form);
    updateLikeUI(entry);
    updateAdminUI(entry);
    renderComments(entry);
    return entry;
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
      const lastId = state.order[state.order.length - 1];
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
      }
      data.posts.forEach(p => addPost(p, 'append'));
      state.hasMore = !!data.hasMore;
      state.loadedOnce = true;
      renderStatus();
    } catch (err) {
      if (gen !== state.gen) return;
      if (reset) {
        el.posts.replaceChildren();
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
      state.cSince = data.serverTime - 60000; // overlap window; comments are de-duplicated by id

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

    // Optimistic update
    if (on) liked.add(id); else liked.delete(id);
    saveLikes();
    entry.data.likes = Math.max(0, entry.data.likes + delta);
    updateLikeUI(entry);
    if (on) {
      entry.refs.likeBtn.classList.remove('pop');
      void entry.refs.likeBtn.offsetWidth;
      entry.refs.likeBtn.classList.add('pop');
    }

    // Serialize requests per post so rapid taps stay consistent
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
        // Revert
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

  /* ============================== IMAGE COMPRESSION ============================== */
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
   * Resize to ≤ MAX_WIDTH (and ≤ MAX_HEIGHT), re-encode as JPEG @ 0.8.
   * Uses createImageBitmap with EXIF orientation when available (fixes sideways iPhone photos).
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
      ctx.fillStyle = '#FFFFFF'; // flatten transparent PNGs
      ctx.fillRect(0, 0, cw, ch);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, cw, ch);
      const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', CONFIG.JPEG_QUALITY));
      const dataUrl = blob ? await blobToDataURL(blob) : canvas.toDataURL('image/jpeg', CONFIG.JPEG_QUALITY);
      canvas.width = canvas.height = 0; // free memory on iOS
      return { dataUrl, size: blob ? blob.size : dataUrl.length * 0.75, width: cw, height: ch };
    } finally {
      cleanup();
    }
  }

  /* ============================== CAPTURE / UPLOAD ============================== */
  async function startCapture(kind) {
    if (state.uploading) { toast('Hang on — still sharing your last photos'); return; }
    const name = await Identity.require();
    if (!name) return;
    (kind === 'camera' ? el.cameraInput : el.galleryInput).click();
  }

  function onFilesChosen(input) {
    let files = Array.from(input.files || []);
    input.value = '';
    files = files.filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(f.name));
    if (!files.length) { toast('Please choose a photo', 'error'); return; }
    if (files.length > CONFIG.MAX_BATCH) {
      toast('Up to ' + CONFIG.MAX_BATCH + ' photos at a time — we picked the first ' + CONFIG.MAX_BATCH);
      files = files.slice(0, CONFIG.MAX_BATCH);
    }
    openUploadModal(files);
  }

  function openUploadModal(files) {
    const n = files.length;
    const urls = files.map(f => URL.createObjectURL(f));
    const items = files.map((file, i) => {
      const stateEl = h('span', { class: 'state', hidden: true });
      const thumb = h('div', { class: 'thumb' }, h('img', { src: urls[i], alt: 'Selected photo ' + (i + 1) }), stateEl);
      return { file, thumb, stateEl, status: 'todo', error: '' };
    });

    const caption = h('textarea', { class: 'field', rows: '2', maxlength: '300', placeholder: 'Add a caption (optional)', 'aria-label': 'Caption' });
    const counter = h('p', { class: 'field-hint', text: '0/300' });
    caption.addEventListener('input', () => { counter.textContent = caption.value.length + '/300'; });

    const bar = h('span');
    const progress = h('div', { class: 'progress', hidden: true, role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar);
    const label = h('p', { class: 'progress-label', hidden: true });
    const cancelBtn = h('button', { class: 'btn btn-ghost btn-lg', type: 'button', text: 'Cancel' });
    const shareBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'button', text: n > 1 ? 'Share ' + n + ' Photos' : 'Share Photo' });

    const who = 'Posting as ' + Identity.name + (state.table ? ' · ' + state.table : '');
    const m = Modal.open({
      label: 'Share photos',
      content: [
        h('h2', { text: n > 1 ? 'Share ' + n + ' memories' : 'Share this memory' }),
        h('div', { class: 'preview-grid' + (n === 1 ? ' single' : '') }, items.map(it => it.thumb)),
        caption, counter,
        h('p', { class: 'tag-line', text: who }),
        progress, label,
        h('div', { class: 'modal-actions' }, cancelBtn, shareBtn)
      ]
    });
    m.result.then(() => setTimeout(() => urls.forEach(u => URL.revokeObjectURL(u)), 400));
    cancelBtn.addEventListener('click', () => m.close(false));

    const setProgress = frac => {
      const pct = Math.round(Math.max(0, Math.min(1, frac)) * 100);
      bar.style.width = pct + '%';
      progress.setAttribute('aria-valuenow', String(pct));
    };

    shareBtn.addEventListener('click', async () => {
      const todo = items.filter(it => it.status !== 'done');
      if (!todo.length) return;
      state.uploading = true;
      m.dismissible = false;
      shareBtn.disabled = cancelBtn.disabled = caption.disabled = true;
      progress.hidden = label.hidden = false;
      const capText = cleanText(caption.value, 300);
      const total = todo.length;
      let done = 0;

      for (const it of todo) {
        label.textContent = total > 1 ? 'Sharing ' + (done + 1) + ' of ' + total + '…' : 'Sharing your photo…';
        it.thumb.classList.remove('fail');
        it.thumb.classList.add('busy');
        it.stateEl.hidden = true;
        let ticker = 0;
        try {
          setProgress((done + 0.05) / total);
          const img = await compressImage(it.file);
          setProgress((done + 0.25) / total);
          // fetch() can't report upload progress without triggering a CORS preflight,
          // so we ease the bar based on an estimated mobile upload speed.
          const est = Math.max(1500, img.size / 120); // ~120 KB/s
          const t0 = Date.now();
          ticker = setInterval(() => {
            const f = 1 - Math.exp(-(Date.now() - t0) / est);
            setProgress((done + 0.25 + 0.7 * f) / total);
          }, 150);
          const post = await Api.post('upload', {
            name: Identity.name,
            table: state.table,
            caption: capText,
            mime: 'image/jpeg',
            image: img.dataUrl.slice(img.dataUrl.indexOf(',') + 1)
          }, 120000);
          it.status = 'done';
          it.thumb.classList.add('done');
          it.stateEl.textContent = '✓';
          onUploaded(post);
        } catch (err) {
          it.status = 'fail';
          it.error = err.message || 'Upload failed';
          it.thumb.classList.add('fail');
          it.stateEl.textContent = '!';
        } finally {
          clearInterval(ticker);
          it.thumb.classList.remove('busy');
          it.stateEl.hidden = false;
          done++;
          setProgress(done / total);
        }
      }

      state.uploading = false;
      const failed = items.filter(it => it.status === 'fail');
      const ok = items.filter(it => it.status === 'done').length;
      if (!failed.length) {
        m.close(true);
        toast(ok > 1 ? 'Shared ' + ok + ' memories 💛' : 'Memory shared 💛');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        m.dismissible = true;
        shareBtn.disabled = cancelBtn.disabled = false;
        shareBtn.textContent = failed.length > 1 ? 'Retry ' + failed.length + ' Photos' : 'Retry';
        cancelBtn.textContent = 'Close';
        label.textContent = (ok ? ok + ' shared · ' : '') + failed.length + " couldn't upload — " + failed[0].error;
      }
    });
  }

  function onUploaded(post) {
    state.newestTs = Math.max(state.newestTs, post.ts);
    if (matchesFilter(post)) {
      addPost(post, 'prepend', true);
      renderStatus();
    }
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
        title: 'Hide this photo?',
        message: 'It will be removed from the guest gallery. The original file stays safely in Google Drive and you can restore it anytime.',
        okText: 'Hide Photo',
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
      toast(hide ? 'Photo hidden from guests' : 'Photo restored');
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
    const KEY = 'wg_mock_v1';
    const PASS = 'demo'; // demo-only passcode; the real one lives in Code.gs
    const NAMES = ['Maria', 'Jon', 'Lia', 'Tita Rose', 'Paolo', 'Bea', 'Carlo', 'Mika', 'Ninong Ben'];
    const CAPTIONS = ['First dance under the lights ✨', 'The happiest couple!', '', 'Cheers to forever 🥂', 'That cake though 😍', '', 'Our table squad 💛', 'Golden hour magic', '', 'Best wedding ever!', 'Tears of joy 😭', ''];
    const TINTS = [['#E8DFD5', '#A68A64'], ['#F3E7DA', '#6F4E37'], ['#EADBC8', '#8C6E54'], ['#F6EEE6', '#B89B78'], ['#EFE2D3', '#5E4130']];

    function img(i) {
      const t = TINTS[i % TINTS.length];
      const tall = i % 3 !== 0;
      const w = 800, hh = tall ? 1000 : 800;
      const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='" + w + "' height='" + hh + "' viewBox='0 0 " + w + ' ' + hh + "'>" +
        "<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='" + t[0] + "'/><stop offset='1' stop-color='" + t[1] + "'/></linearGradient></defs>" +
        "<rect width='100%' height='100%' fill='url(#g)'/>" +
        "<circle cx='" + w / 2 + "' cy='" + (hh / 2 - 40) + "' r='110' fill='none' stroke='white' stroke-opacity='.75' stroke-width='3'/>" +
        "<text x='50%' y='" + (hh / 2 - 22) + "' font-family='Georgia' font-size='64' fill='white' text-anchor='middle'>A&amp;R</text>" +
        "<text x='50%' y='" + (hh / 2 + 130) + "' font-family='Georgia' font-style='italic' font-size='38' fill='white' fill-opacity='.9' text-anchor='middle'>Memory " + (i + 1) + '</text></svg>';
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }

    const id = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

    function seed() {
      const now = Date.now();
      const posts = [], comments = [];
      for (let i = 0; i < 14; i++) {
        const pid = 'Pdemo' + i;
        const ts = now - (i * 9 + 2) * 60000;
        posts.push({ id: pid, ts, name: NAMES[i % NAMES.length], table: i % 4 === 3 ? '' : 'Table ' + ((i % 6) + 1), caption: CAPTIONS[i % CAPTIONS.length], url: img(i), fileId: '', likes: (i * 7) % 23, status: 'Active' });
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
      // localStorage quota hit by uploaded images — keep data, swap images for placeholders
      const lite = { posts: db.posts.map((p, i) => (/^data:image\/jpeg/.test(p.url) ? Object.assign({}, p, { url: img(i) }) : p)), comments: db.comments };
      LS.set(KEY, lite);
    }
    save();

    const cmp = (a, b) => (b.ts - a.ts) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
    const withComments = list => list.map(p => Object.assign({}, p, {
      comments: db.comments.filter(c => c.postId === p.id && c.status !== 'Hidden').sort((a, b) => a.ts - b.ts)
    }));
    const isAdmin = pass => pass === PASS;
    const requireAdmin = pass => { if (!isAdmin(pass)) throw new ApiError('Incorrect passcode'); };

    async function handle(action, b) {
      await sleep(action === 'upload' ? 900 : 220 + Math.random() * 200);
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
        case 'upload': {
          if (!b.name) throw new ApiError('Please tell us your name first');
          const p = { id: id('P'), ts: now, name: b.name, table: b.table || '', caption: b.caption || '', url: 'data:' + (b.mime || 'image/jpeg') + ';base64,' + b.image, fileId: '', likes: 0, status: 'Active' };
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

    // Test hooks (demo mode only): simulate other guests' activity.
    const hooks = {
      addPost(name) {
        const i = db.posts.length;
        db.posts.push({ id: id('P'), ts: Date.now(), name: name || NAMES[i % NAMES.length], table: 'Table ' + ((i % 6) + 1), caption: 'Fresh from the dance floor 💃', url: img(i), fileId: '', likes: 0, status: 'Active' });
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
    // Personalize text
    $$('[data-couple]').forEach(n => { n.textContent = CONFIG.COUPLE; });
    $$('[data-date]').forEach(n => { n.textContent = CONFIG.DATE; });
    document.title = CONFIG.COUPLE + ' · Wedding Gallery';

    // Table from QR
    state.table = initTable();
    if (state.table) {
      el.welcomeTable.textContent = '📍 You\u2019re at ' + state.table;
      el.welcomeTable.hidden = false;
      el.headerTable.textContent = state.table;
      el.headerTable.hidden = false;
    }

    renderIdentity();
    if (state.admin) { document.body.classList.add('is-admin'); el.adminBanner.hidden = false; }

    // Events
    el.enter.addEventListener('click', enterFeed);
    el.info.addEventListener('click', showWelcome);
    el.identity.addEventListener('click', () => Identity.edit());
    el.title.addEventListener('click', onTitleTap);
    el.adminExit.addEventListener('click', () => exitAdmin());
    el.camera.addEventListener('click', () => startCapture('camera'));
    el.upload.addEventListener('click', () => startCapture('gallery'));
    el.cameraInput.addEventListener('change', () => onFilesChosen(el.cameraInput));
    el.galleryInput.addEventListener('change', () => onFilesChosen(el.galleryInput));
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

    document.addEventListener('visibilitychange', () => { if (!document.hidden) { sync(); refreshTimes(); } });
    window.addEventListener('online', () => { toast('Back online'); sync(); });
    window.addEventListener('offline', () => toast("You're offline — we'll reconnect automatically", 'error'));
    window.addEventListener('beforeunload', e => { if (state.uploading) { e.preventDefault(); e.returnValue = ''; } });
    setInterval(refreshTimes, 60000);

    // Prefetch the feed even while the welcome screen is visible
    loadFeed(true);

    if (SS.get(K.entered, false)) enterFeed();
    else el.welcome.hidden = false;

    if (MOCK) {
      window.__wgMock = Mock.hooks;
      if (!SS.get(K.demoNote, false)) {
        SS.set(K.demoNote, true);
        setTimeout(() => toast('Demo mode — set API_URL in app.js to go live'), 600);
      }
      console.info('[Wedding Gallery] Demo mode. Admin passcode (demo only): "demo". Hooks: window.__wgMock');
    }
  }

  boot();
})();
