/**
 * Unit test harness for backend/Code.gs
 * Executes Code.gs inside a Node.js vm context with in-memory fakes for
 * SpreadsheetApp, DriveApp, LockService, CacheService, ContentService, Utilities, and Logger.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function createHarness() {
  const sheets = new Map();
  const driveFiles = new Map();
  const cacheMap = new Map();

  function makeSheet(name) {
    const rows = [];
    let frozenRows = 0;
    return {
      _rows: rows,
      getName: () => name,
      getLastRow: () => rows.length,
      setFrozenRows: n => { frozenRows = n; },
      appendRow(arr) {
        rows.push(arr.map(v => (v instanceof Date ? new Date(v.getTime()) : v)));
      },
      getRange(row, col, numRows = 1, numCols = 1) {
        const range = {
          getValues() {
            const out = [];
            for (let r = 0; r < numRows; r++) {
              const src = rows[row - 1 + r] || [];
              const line = [];
              for (let c = 0; c < numCols; c++) {
                line.push(src[col - 1 + c] !== undefined ? src[col - 1 + c] : '');
              }
              out.push(line);
            }
            return out;
          },
          setValues(vals) {
            for (let r = 0; r < vals.length; r++) {
              const idx = row - 1 + r;
              if (!rows[idx]) rows[idx] = [];
              for (let c = 0; c < vals[r].length; c++) {
                rows[idx][col - 1 + c] = vals[r][c];
              }
            }
            return range;
          },
          setValue(val) {
            if (!rows[row - 1]) rows[row - 1] = [];
            rows[row - 1][col - 1] = val;
            return range;
          },
          setFontWeight() { return range; },
          setBackground() { return range; }
        };
        return range;
      }
    };
  }

  const book = {
    getName: () => 'Aaron & Ram - Wedding Gallery DB',
    getSheetByName: name => sheets.get(name) || null,
    insertSheet: name => {
      const sh = makeSheet(name);
      sheets.set(name, sh);
      return sh;
    }
  };

  let fileSeq = 1;
  const folder = {
    getName: () => 'Aaron & Ram - Wedding Gallery Photos',
    createFile(blob) {
      const id = 'FILE_' + (fileSeq++);
      const record = { id, blob, sharingAccess: null, sharingPerm: null, description: '' };
      driveFiles.set(id, record);
      return {
        getId: () => id,
        setSharing(access, perm) { record.sharingAccess = access; record.sharingPerm = perm; },
        setDescription(desc) { record.description = desc; }
      };
    }
  };

  const sandbox = {
    Date, Math, Number, String, Boolean, Array, Object, RegExp, JSON, Error,
    isNaN, parseInt, parseFloat,
    Logger: { log() {} },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(str) {
        return {
          _text: str,
          _mime: null,
          setMimeType(m) { this._mime = m; return this; },
          getContent() { return this._text; }
        };
      }
    },
    SpreadsheetApp: {
      openById(id) {
        assert.strictEqual(id, '10o-tcCZHke-Umm4K5ZcBh3oOtN7klIPe0ZvXu7iIxAc');
        return book;
      }
    },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
      Permission: { VIEW: 'VIEW' },
      getFolderById(id) {
        assert.strictEqual(id, '1TVU1AFbC2jDz2Xlt90FKWw1MZZOSM0we');
        return folder;
      }
    },
    LockService: {
      getScriptLock() {
        return {
          tryLock: () => true,
          releaseLock() {}
        };
      }
    },
    CacheService: {
      getScriptCache() {
        return {
          get: k => (cacheMap.has(k) ? cacheMap.get(k) : null),
          getAll(keys) {
            const out = {};
            keys.forEach(k => { if (cacheMap.has(k)) out[k] = cacheMap.get(k); });
            return out;
          },
          put(k, v) { cacheMap.set(k, String(v)); },
          putAll(map) { Object.keys(map).forEach(k => cacheMap.set(k, String(map[k]))); },
          remove: k => cacheMap.delete(k)
        };
      }
    },
    Utilities: {
      base64Decode: b64 => Buffer.from(b64, 'base64'),
      newBlob: (bytes, mime, name) => ({ bytes, mime, name }),
      formatDate: () => '2027-07-28_180000'
    }
  };

  const codePath = path.join(__dirname, '..', 'backend', 'Code.gs');
  const code = fs.readFileSync(codePath, 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'Code.gs' });

  function get(params) {
    const out = sandbox.doGet({ parameter: params });
    return JSON.parse(out.getContent());
  }
  function post(body) {
    const out = sandbox.doPost({ postData: { contents: JSON.stringify(body) } });
    return JSON.parse(out.getContent());
  }

  return { sandbox, sheets, driveFiles, cacheMap, get, post };
}

function runTests() {
  const h = createHarness();
  const sampleB64 = Buffer.from('fake-jpeg-bytes').toString('base64');

  // 1. Setup initializes Posts and Comments tabs
  h.sandbox.setup();
  assert(h.sheets.has('Posts'), 'Posts sheet created');
  assert(h.sheets.has('Comments'), 'Comments sheet created');

  // 2. Ping & initial empty feed
  const ping = h.get({ action: 'ping' });
  assert.strictEqual(ping.ok, true);
  assert.strictEqual(ping.data.pong, true);

  const emptyFeed = h.get({ action: 'feed', limit: '10' });
  assert.strictEqual(emptyFeed.ok, true);
  assert.strictEqual(emptyFeed.data.posts.length, 0);
  assert.strictEqual(emptyFeed.data.hasMore, false);

  // 3. Upload 12 posts (including formula injection test in caption) and check Drive permissions + CDN URL
  const createdIds = [];
  for (let i = 1; i <= 12; i++) {
    const res = h.post({
      action: 'upload',
      name: i % 2 === 0 ? 'Maria' : 'Jon',
      table: 'Table ' + ((i % 4) + 1),
      caption: i === 1 ? '=SUM(1,2) formula test' : 'Memory #' + i,
      mime: 'image/jpeg',
      image: sampleB64
    });
    assert.strictEqual(res.ok, true, 'Upload #' + i + ' succeeded');
    assert(res.data.url.startsWith('https://lh3.googleusercontent.com/d/FILE_'));
    const driveRec = h.driveFiles.get(res.data.fileId);
    assert.strictEqual(driveRec.sharingAccess, 'ANYONE_WITH_LINK');
    assert.strictEqual(driveRec.sharingPerm, 'VIEW');
    createdIds.push(res.data.id);
  }

  // Verify formula injection was escaped with leading apostrophe in Sheet
  const firstPostRow = h.sheets.get('Posts')._rows[1];
  assert.strictEqual(firstPostRow[4], "'=SUM(1,2) formula test");

  // 4. Pagination (10 initial + 2 on Load More) & Filter by uploader
  const page1 = h.get({ action: 'feed', limit: '10' });
  assert.strictEqual(page1.ok, true);
  assert.strictEqual(page1.data.posts.length, 10);
  assert.strictEqual(page1.data.hasMore, true);

  const last = page1.data.posts[page1.data.posts.length - 1];
  const page2 = h.get({ action: 'feed', limit: '10', before: String(last.ts), beforeId: last.id });
  assert.strictEqual(page2.ok, true);
  assert.strictEqual(page2.data.posts.length, 2);
  assert.strictEqual(page2.data.hasMore, false);

  const mariaFeed = h.get({ action: 'feed', limit: '10', uploader: 'maria' });
  assert.strictEqual(mariaFeed.data.posts.length, 6);
  assert(mariaFeed.data.posts.every(p => p.name === 'Maria'));

  const guests = h.get({ action: 'guests' });
  assert.deepStrictEqual(guests.data.guests, ['Jon', 'Maria']);

  // 5. Likes: +1, +1, -1, and clamp at 0
  const targetId = createdIds[0];
  let likeRes = h.post({ action: 'like', postId: targetId, delta: 1 });
  assert.strictEqual(likeRes.data.likes, 1);
  likeRes = h.post({ action: 'like', postId: targetId, delta: 1 });
  assert.strictEqual(likeRes.data.likes, 2);
  likeRes = h.post({ action: 'like', postId: targetId, delta: -1 });
  assert.strictEqual(likeRes.data.likes, 1);
  likeRes = h.post({ action: 'like', postId: targetId, delta: -1 });
  assert.strictEqual(likeRes.data.likes, 0);
  likeRes = h.post({ action: 'like', postId: targetId, delta: -1 });
  assert.strictEqual(likeRes.data.likes, 0, 'Likes never go negative');

  // 6. Comments
  const c1 = h.post({ action: 'comment', postId: targetId, name: 'Lia', text: 'So gorgeous!' });
  assert.strictEqual(c1.ok, true);
  assert.strictEqual(c1.data.name, 'Lia');

  // 7. Admin verification & moderation (Hide post, Restore post, Hide comment)
  const badAdmin = h.post({ action: 'adminVerify', pass: 'wrong-pass' });
  assert.strictEqual(badAdmin.ok, false);

  const goodAdmin = h.post({ action: 'adminVerify', pass: 'AaronRam2027' });
  assert.strictEqual(goodAdmin.ok, true);

  const hideUnauth = h.post({ action: 'setPostStatus', pass: 'wrong', postId: targetId, status: 'Hidden' });
  assert.strictEqual(hideUnauth.ok, false);

  const hideOk = h.post({ action: 'setPostStatus', pass: 'AaronRam2027', postId: targetId, status: 'Hidden' });
  assert.strictEqual(hideOk.ok, true);
  assert.strictEqual(hideOk.data.status, 'Hidden');

  // Public feed no longer includes hidden post, but admin feed does
  const syncAfterHide = h.get({ action: 'sync', since: '0', cSince: '0' });
  assert(syncAfterHide.data.hiddenPosts.includes(targetId));
  assert(!syncAfterHide.data.fresh.some(p => p.id === targetId));

  const adminFeed = h.post({ action: 'feed', pass: 'AaronRam2027', limit: 20 });
  assert(adminFeed.data.posts.some(p => p.id === targetId && p.status === 'Hidden'));

  // Restore post
  const restoreOk = h.post({ action: 'setPostStatus', pass: 'AaronRam2027', postId: targetId, status: 'Active' });
  assert.strictEqual(restoreOk.data.status, 'Active');

  // Hide comment
  const hideComment = h.post({ action: 'hideComment', pass: 'AaronRam2027', commentId: c1.data.id });
  assert.strictEqual(hideComment.ok, true);
  const syncAfterCommentHide = h.get({ action: 'sync', since: '0', cSince: '0' });
  assert(syncAfterCommentHide.data.hiddenComments.includes(c1.data.id));

  // 8. Chunked Carousel Upload (uploadMedia x3 + createPost -> 1 single post with 3 swipeable images)
  const m1 = h.post({ action: 'uploadMedia', name: 'Sofia', table: 'Table 3', index: 1, total: 3, mime: 'image/jpeg', image: sampleB64 });
  const m2 = h.post({ action: 'uploadMedia', name: 'Sofia', table: 'Table 3', index: 2, total: 3, mime: 'image/jpeg', image: sampleB64 });
  const m3 = h.post({ action: 'uploadMedia', name: 'Sofia', table: 'Table 3', index: 3, total: 3, mime: 'image/jpeg', image: sampleB64 });
  assert.strictEqual(m1.ok && m2.ok && m3.ok, true, 'All 3 media files uploaded to Drive');

  const carouselPost = h.post({
    action: 'createPost',
    clientId: 'PcarouselTest123',
    name: 'Sofia',
    table: 'Table 3',
    caption: '3 photos in 1 swipeable post!',
    media: [
      { fileId: m1.data.fileId, url: m1.data.url },
      { fileId: m2.data.fileId, url: m2.data.url },
      { fileId: m3.data.fileId, url: m3.data.url }
    ]
  });
  assert.strictEqual(carouselPost.ok, true);
  assert.strictEqual(carouselPost.data.id, 'PcarouselTest123');
  assert.strictEqual(carouselPost.data.urls.length, 3, 'Single post contains all 3 URLs');
  assert.strictEqual(carouselPost.data.fileIds.length, 3, 'Single post contains all 3 Drive FileIDs');

  // Idempotency check: retrying createPost with the same clientId does NOT duplicate the row
  const rowCountBeforeRetry = h.sheets.get('Posts').getLastRow();
  const retryPost = h.post({
    action: 'createPost',
    clientId: 'PcarouselTest123',
    name: 'Sofia',
    table: 'Table 3',
    caption: '3 photos in 1 swipeable post!',
    media: [
      { fileId: m1.data.fileId, url: m1.data.url },
      { fileId: m2.data.fileId, url: m2.data.url },
      { fileId: m3.data.fileId, url: m3.data.url }
    ]
  });
  assert.strictEqual(retryPost.ok, true);
  assert.strictEqual(h.sheets.get('Posts').getLastRow(), rowCountBeforeRetry, 'Retry is idempotent (no duplicate row)');

  const feedWithCarousel = h.get({ action: 'feed', limit: '5' });
  const topPost = feedWithCarousel.data.posts[0];
  assert.strictEqual(topPost.id, 'PcarouselTest123');
  assert.strictEqual(topPost.urls.length, 3);

  console.log('ALL 24 BACKEND ASSERTIONS PASSED');
}

runTests();
