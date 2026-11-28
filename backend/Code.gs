/**
 * Aaron & Ram — Wedding Photo Gallery backend
 * Google Apps Script (standalone) · Google Sheets (database) · Google Drive (photos)
 *
 * Deploy: Deploy → New deployment → Web app (or Manage deployments → Edit → New version)
 *   Execute as: Me   ·   Who has access: Anyone
 * Copy the /exec URL into API_URL at the top of app.js.
 *
 * GET  ?action=feed|sync|guests|ping
 * POST (Content-Type: text/plain;charset=utf-8, JSON body with "action")
 *      uploadMedia | createPost | upload | like | comment | feed | sync | adminVerify | setPostStatus | hideComment
 */

/* ============================== CONFIG ============================== */
var CONFIG = {
  SHEET_ID: '10o-tcCZHke-Umm4K5ZcBh3oOtN7klIPe0ZvXu7iIxAc',
  FOLDER_ID: '1TVU1AFbC2jDz2Xlt90FKWw1MZZOSM0we',

  // Admin / moderation passcode. Change this before the wedding!
  // It lives ONLY here (server-side) — never put it in app.js.
  ADMIN_PASSCODE: 'AaronRam2027',

  TIMEZONE: 'Asia/Manila',

  MAX_NAME: 40,
  MAX_TABLE: 30,
  MAX_CAPTION: 300,
  MAX_COMMENT: 500,
  MAX_MEDIA_PER_POST: 10,
  MAX_IMAGE_B64: 10 * 1024 * 1024, // ~7.5 MB of binary after decoding
  PAGE_MAX: 30,                    // hard cap for one feed page
  FRESH_MAX: 20,                   // max new posts returned by one sync
  CACHE_SECONDS: 30,               // snapshot cache (cleared on every write)
  ADMIN_MAX_FAILS: 10              // wrong passcodes allowed per 10 minutes
};

var POSTS = 'Posts';
var COMMENTS = 'Comments';
var POST_HEADERS = ['PostID', 'Timestamp', 'GuestName', 'Table', 'Caption', 'ImageURL', 'DriveFileID', 'LikesCount', 'Status'];
var COMMENT_HEADERS = ['CommentID', 'PostID', 'Timestamp', 'GuestName', 'CommentText', 'Status'];
var P = { ID: 0, TS: 1, NAME: 2, TABLE: 3, CAPTION: 4, URL: 5, FILE: 6, LIKES: 7, STATUS: 8 };
var C = { ID: 0, POST: 1, TS: 2, NAME: 3, TEXT: 4, STATUS: 5 };

/* ============================== ROUTING ============================== */
function doGet(e) {
  return handle_(function () {
    var p = (e && e.parameter) || {};
    switch (p.action) {
      case 'feed': return feed_(p);
      case 'sync': return sync_(p);
      case 'guests': return guests_();
      case 'ping': return { pong: true, version: 2, serverTime: Date.now() };
      default: throw new Error('Unknown action');
    }
  });
}

function doPost(e) {
  return handle_(function () {
    var b;
    try {
      b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    } catch (err) {
      throw new Error('Invalid request body');
    }
    switch (b.action) {
      case 'uploadMedia': return uploadMedia_(b);
      case 'createPost': return createPost_(b);
      case 'upload': return upload_(b);
      case 'like': return like_(b);
      case 'comment': return comment_(b);
      case 'feed': return feed_(b);   // admin feed (passcode kept out of URLs)
      case 'sync': return sync_(b);
      case 'guests': return guests_();
      case 'adminVerify': requireAdmin_(b.pass); return { ok: true };
      case 'setPostStatus': return setPostStatus_(b);
      case 'hideComment': return hideComment_(b);
      default: throw new Error('Unknown action');
    }
  });
}

function handle_(fn) {
  var out;
  try {
    out = { ok: true, data: fn() };
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ============================== READ ============================== */
function feed_(p) {
  var admin = isAdmin_(p.pass);
  var db = loadAll_();
  var list = db.posts.filter(function (x) { return admin || x.status !== 'Hidden'; });
  if (p.uploader) {
    var u = norm_(p.uploader);
    list = list.filter(function (x) { return norm_(x.name) === u; });
  }
  list.sort(cmpPosts_);
  if (p.before) {
    var b = Number(p.before), bid = String(p.beforeId || '');
    list = list.filter(function (x) { return x.ts < b || (x.ts === b && x.id < bid); });
  }
  var limit = Math.min(Math.max(Number(p.limit) || 10, 1), CONFIG.PAGE_MAX);
  return {
    posts: attachComments_(list.slice(0, limit), db.comments),
    hasMore: list.length > limit,
    admin: admin,
    serverTime: Date.now()
  };
}

function sync_(p) {
  var admin = isAdmin_(p.pass);
  var db = loadAll_();
  var since = Number(p.since) || 0;
  var cSince = Number(p.cSince) || 0;

  var fresh = db.posts.filter(function (x) { return x.ts > since && (admin || x.status !== 'Hidden'); });
  if (p.uploader) {
    var u = norm_(p.uploader);
    fresh = fresh.filter(function (x) { return norm_(x.name) === u; });
  }
  fresh.sort(cmpPosts_);

  var likes = {};
  var hiddenPosts = [];
  db.posts.forEach(function (x) {
    likes[x.id] = x.likes;
    if (x.status === 'Hidden') hiddenPosts.push(x.id);
  });

  var comments = [];
  var hiddenComments = [];
  db.comments.forEach(function (c) {
    if (c.status === 'Hidden') hiddenComments.push(c.id);
    else if (c.ts > cSince) comments.push(c);
  });
  comments.sort(function (a, b) { return a.ts - b.ts; });

  return {
    newCount: fresh.length,
    fresh: attachComments_(fresh.slice(0, CONFIG.FRESH_MAX), db.comments),
    likes: likes,
    comments: comments,
    hiddenPosts: hiddenPosts,
    hiddenComments: hiddenComments,
    serverTime: Date.now()
  };
}

function guests_() {
  var seen = {};
  var names = [];
  loadAll_().posts.forEach(function (x) {
    if (x.status === 'Hidden' || !x.name) return;
    var k = norm_(x.name);
    if (!seen[k]) { seen[k] = true; names.push(x.name); }
  });
  names.sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
  return { guests: names };
}

/* ============================== WRITE ============================== */
/**
 * Saves one base64 image to Google Drive and returns { fileId, url }.
 * Used by the chunked mobile-data upload queue so each photo is its own lightweight request.
 */
function saveImageToDrive_(rawImage, rawMime, name, table, caption, tag) {
  var data = String(rawImage || '');
  var m = data.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
  var mime = String(m ? m[1] : (rawMime || 'image/jpeg')).toLowerCase();
  if (m) data = data.slice(m[0].length);
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) throw new Error('Unsupported image type');
  if (!data) throw new Error('No image received');
  if (data.length > CONFIG.MAX_IMAGE_B64) throw new Error('Image is too large');

  var bytes = Utilities.base64Decode(data);
  var ext = mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : 'jpg');
  var fname = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd_HHmmss') + '_' +
    slug_(name) + (table ? '_' + slug_(table) : '') + '_' + (tag || newId_('M')) + '.' + ext;

  var file = DriveApp.getFolderById(CONFIG.FOLDER_ID).createFile(Utilities.newBlob(bytes, mime, fname));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  if (caption) { try { file.setDescription(name + ': ' + caption); } catch (ignore) {} }
  var fileId = file.getId();
  return {
    fileId: fileId,
    url: 'https://lh3.googleusercontent.com/d/' + fileId
  };
}

/**
 * Step 1 of chunked carousel upload: upload 1 compressed photo to Drive.
 */
function uploadMedia_(b) {
  var name = clean_(b.name, CONFIG.MAX_NAME) || 'Guest';
  var table = clean_(b.table, CONFIG.MAX_TABLE);
  var caption = clean_(b.caption, CONFIG.MAX_CAPTION);
  var idx = Number(b.index) ? ('p' + Number(b.index)) : newId_('M');
  var saved = saveImageToDrive_(b.image, b.mime, name, table, caption, idx);
  return {
    fileId: saved.fileId,
    url: saved.url,
    serverTime: Date.now()
  };
}

/**
 * Step 2 of chunked carousel upload: finalize 1 single post with 1..10 uploaded photos.
 * Idempotent on clientId so mobile-data retries never create duplicate posts.
 */
function createPost_(b) {
  var name = clean_(b.name, CONFIG.MAX_NAME);
  if (!name) throw new Error('Please tell us your name first');
  var table = clean_(b.table, CONFIG.MAX_TABLE);
  var caption = clean_(b.caption, CONFIG.MAX_CAPTION);
  var rawId = clean_(b.clientId, 32).replace(/[^a-zA-Z0-9_-]/g, '');
  var id = rawId && /^P[a-zA-Z0-9_-]{4,30}$/.test(rawId) ? rawId : newId_('P');

  var media = Array.isArray(b.media) ? b.media : [];
  if (!media.length) throw new Error('No photos to post');
  if (media.length > CONFIG.MAX_MEDIA_PER_POST) media = media.slice(0, CONFIG.MAX_MEDIA_PER_POST);

  var urls = [];
  var fileIds = [];
  media.forEach(function (item) {
    var fid = clean_(item && item.fileId, 120).replace(/[\r\n|,]/g, '');
    var u = clean_(item && item.url, 500).replace(/[\r\n|]/g, '');
    if (!u && fid) u = 'https://lh3.googleusercontent.com/d/' + fid;
    if (u) {
      urls.push(u);
      fileIds.push(fid || '');
    }
  });
  if (!urls.length) throw new Error('Invalid photo links');

  var ts;
  var existing = null;
  withLock_(function () {
    var sh = sheet_(POSTS, POST_HEADERS);
    var row = findRow_(sh, id);
    if (row > 0) {
      var vals = sh.getRange(row, 1, 1, POST_HEADERS.length).getValues()[0];
      existing = postObj_(vals);
      return;
    }
    ts = new Date();
    sh.appendRow([
      id,
      ts,
      safe_(name),
      safe_(table),
      safe_(caption),
      urls.join('\n'),
      fileIds.join('\n'),
      0,
      'Active'
    ]);
  });
  cacheClear_();

  if (existing) {
    existing.comments = [];
    existing.serverTime = Date.now();
    return existing;
  }

  return {
    id: id,
    ts: ts.getTime(),
    name: name,
    table: table,
    caption: caption,
    url: urls[0],
    fileId: fileIds[0],
    urls: urls,
    fileIds: fileIds,
    likes: 0,
    status: 'Active',
    comments: [],
    serverTime: Date.now()
  };
}

/**
 * Single-request upload (1 photo, or an array of base64 images in b.images).
 */
function upload_(b) {
  var name = clean_(b.name, CONFIG.MAX_NAME);
  if (!name) throw new Error('Please tell us your name first');
  var table = clean_(b.table, CONFIG.MAX_TABLE);
  var caption = clean_(b.caption, CONFIG.MAX_CAPTION);
  var rawId = clean_(b.clientId, 32).replace(/[^a-zA-Z0-9_-]/g, '');
  var id = rawId && /^P[a-zA-Z0-9_-]{4,30}$/.test(rawId) ? rawId : newId_('P');

  var list = Array.isArray(b.images) && b.images.length ? b.images : [b.image];
  if (list.length > CONFIG.MAX_MEDIA_PER_POST) list = list.slice(0, CONFIG.MAX_MEDIA_PER_POST);

  var media = [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    var imgData = (item && typeof item === 'object') ? item.image : item;
    var imgMime = (item && typeof item === 'object') ? item.mime : b.mime;
    media.push(saveImageToDrive_(imgData, imgMime, name, table, caption, id + '_' + (i + 1)));
  }

  return createPost_({
    clientId: id,
    name: name,
    table: table,
    caption: caption,
    media: media
  });
}

function like_(b) {
  var postId = String(b.postId || '');
  if (!postId) throw new Error('Missing post');
  var delta = Number(b.delta) > 0 ? 1 : -1;
  var likes;
  withLock_(function () {
    var sh = sheet_(POSTS, POST_HEADERS);
    var row = findRow_(sh, postId);
    if (row < 0) throw new Error('Post not found');
    var vals = sh.getRange(row, 1, 1, POST_HEADERS.length).getValues()[0];
    if (String(vals[P.STATUS]) === 'Hidden') throw new Error('This photo is no longer available');
    likes = Math.max(0, (Number(vals[P.LIKES]) || 0) + delta);
    sh.getRange(row, P.LIKES + 1).setValue(likes);
  });
  cacheClear_();
  return { postId: postId, likes: likes };
}

function comment_(b) {
  var postId = String(b.postId || '');
  var name = clean_(b.name, CONFIG.MAX_NAME);
  var text = clean_(b.text, CONFIG.MAX_COMMENT);
  if (!name) throw new Error('Please tell us your name first');
  if (!text) throw new Error('Comment is empty');
  var post = loadAll_().posts.filter(function (x) { return x.id === postId; })[0];
  if (!post || post.status === 'Hidden') throw new Error('This photo is no longer available');

  var id = newId_('C');
  var ts;
  withLock_(function () {
    ts = new Date();
    sheet_(COMMENTS, COMMENT_HEADERS).appendRow([id, postId, ts, safe_(name), safe_(text), 'Active']);
  });
  cacheClear_();
  return { id: id, postId: postId, ts: ts.getTime(), name: name, text: text, status: 'Active' };
}

function setPostStatus_(b) {
  requireAdmin_(b.pass);
  var status = b.status === 'Active' ? 'Active' : 'Hidden';
  var postId = String(b.postId || '');
  withLock_(function () {
    var sh = sheet_(POSTS, POST_HEADERS);
    var row = findRow_(sh, postId);
    if (row < 0) throw new Error('Post not found');
    sh.getRange(row, P.STATUS + 1).setValue(status);
  });
  cacheClear_();
  return { postId: postId, status: status };
}

function hideComment_(b) {
  requireAdmin_(b.pass);
  var commentId = String(b.commentId || '');
  withLock_(function () {
    var sh = sheet_(COMMENTS, COMMENT_HEADERS);
    var row = findRow_(sh, commentId);
    if (row < 0) throw new Error('Comment not found');
    sh.getRange(row, C.STATUS + 1).setValue('Hidden');
  });
  cacheClear_();
  return { commentId: commentId, status: 'Hidden' };
}

/* ============================== ADMIN ============================== */
function requireAdmin_(pass) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('admin_fails')) || 0;
  if (fails >= CONFIG.ADMIN_MAX_FAILS) throw new Error('Too many attempts. Please wait 10 minutes.');
  if (String(pass || '') !== String(CONFIG.ADMIN_PASSCODE)) {
    cache.put('admin_fails', String(fails + 1), 600);
    throw new Error('Incorrect passcode');
  }
  return true;
}

function isAdmin_(pass) {
  if (!pass) return false;
  try { return requireAdmin_(pass); } catch (e) { return false; }
}

/* ============================== DATA ============================== */
var ss_ = null;
function ss() {
  if (!ss_) ss_ = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  return ss_;
}

/** Returns the tab, creating it (with a styled header row) if missing. */
function sheet_(name, headers) {
  var book = ss();
  var sh = book.getSheetByName(name);
  if (!sh) sh = book.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#E8DFD5');
    sh.setFrozenRows(1);
  }
  return sh;
}

function rows_(sh, width) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, width).getValues();
}

function findRow_(sh, id) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return -1;
  var ids = sh.getRange(2, 1, n, 1).getValues();
  for (var i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]) === id) return i + 2;
  }
  return -1;
}

function loadAll_() {
  var cached = cacheGet_('db');
  if (cached) return cached;
  var posts = rows_(sheet_(POSTS, POST_HEADERS), POST_HEADERS.length)
    .filter(function (r) { return r[P.ID]; })
    .map(postObj_);
  var comments = rows_(sheet_(COMMENTS, COMMENT_HEADERS), COMMENT_HEADERS.length)
    .filter(function (r) { return r[C.ID]; })
    .map(commentObj_);
  var db = { posts: posts, comments: comments };
  cachePut_('db', db);
  return db;
}

function splitList_(v) {
  return String(v || '')
    .split(/[\r\n|]+/)
    .map(function (s) { return s.trim(); })
    .filter(Boolean);
}

function postObj_(r) {
  var urls = splitList_(r[P.URL]);
  var fileIds = splitList_(r[P.FILE]);
  return {
    id: String(r[P.ID]),
    ts: toMs_(r[P.TS]),
    name: String(r[P.NAME] || ''),
    table: String(r[P.TABLE] || ''),
    caption: String(r[P.CAPTION] || ''),
    url: urls[0] || '',
    fileId: fileIds[0] || '',
    urls: urls,
    fileIds: fileIds,
    likes: Math.max(0, Number(r[P.LIKES]) || 0),
    status: String(r[P.STATUS] || 'Active') === 'Hidden' ? 'Hidden' : 'Active'
  };
}

function commentObj_(r) {
  return {
    id: String(r[C.ID]),
    postId: String(r[C.POST]),
    ts: toMs_(r[C.TS]),
    name: String(r[C.NAME] || ''),
    text: String(r[C.TEXT] || ''),
    status: String(r[C.STATUS] || 'Active') === 'Hidden' ? 'Hidden' : 'Active'
  };
}

function attachComments_(posts, comments) {
  var by = {};
  comments.forEach(function (c) {
    if (c.status === 'Hidden') return;
    (by[c.postId] = by[c.postId] || []).push(c);
  });
  return posts.map(function (p) {
    var o = {};
    for (var k in p) o[k] = p[k];
    o.comments = (by[p.id] || []).sort(function (a, b) { return a.ts - b.ts; });
    return o;
  });
}

function cmpPosts_(a, b) {
  if (b.ts !== a.ts) return b.ts - a.ts;
  return a.id < b.id ? 1 : (a.id > b.id ? -1 : 0);
}

/* ============================== CACHE (chunked, values ≤100KB) ============================== */
function cachePut_(key, obj) {
  try {
    var s = JSON.stringify(obj), size = 90000, n = Math.ceil(s.length / size) || 1, map = {};
    for (var i = 0; i < n; i++) map[key + '_' + i] = s.substr(i * size, size);
    map[key + '_n'] = String(n);
    CacheService.getScriptCache().putAll(map, CONFIG.CACHE_SECONDS);
  } catch (e) { /* cache is best-effort */ }
}

function cacheGet_(key) {
  try {
    var cache = CacheService.getScriptCache();
    var n = Number(cache.get(key + '_n'));
    if (!n) return null;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(key + '_' + i);
    var got = cache.getAll(keys), s = '';
    for (var j = 0; j < keys.length; j++) {
      if (got[keys[j]] == null) return null;
      s += got[keys[j]];
    }
    return JSON.parse(s);
  } catch (e) {
    return null;
  }
}

function cacheClear_() {
  try { CacheService.getScriptCache().remove('db_n'); } catch (e) {}
}

/* ============================== HELPERS ============================== */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('The gallery is busy — please try again');
  try { return fn(); } finally { lock.releaseLock(); }
}

function clean_(v, max) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Prevents formula injection: Sheets treats a leading apostrophe as "plain text". */
function safe_(s) {
  s = String(s == null ? '' : s);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function norm_(s) {
  return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function slug_(s) {
  return String(s).replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'guest';
}

function toMs_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return v.getTime();
  var n = Number(v);
  if (!isNaN(n) && n > 0) return n;
  var d = new Date(v).getTime();
  return isNaN(d) ? 0 : d;
}

function newId_(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ============================== ONE-TIME SETUP ============================== */
/**
 * Run this once from the Apps Script editor (select "setup" → Run) to grant
 * permissions and verify the Sheet + Drive folder are reachable.
 */
function setup() {
  sheet_(POSTS, POST_HEADERS);
  sheet_(COMMENTS, COMMENT_HEADERS);
  var folder = DriveApp.getFolderById(CONFIG.FOLDER_ID);
  Logger.log('Sheet OK: ' + ss().getName());
  Logger.log('Folder OK: ' + folder.getName());
  Logger.log('All set! Now Deploy → New deployment → Web app.');
}
