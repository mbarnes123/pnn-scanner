/* Project Night Night bag scanner + live list. Plain script, no build step. */
(function () {
  'use strict';

  var STATUS = ['Not started', 'Shopping', 'Filled', 'Complete'];
  var MODES = {
    out:  { to: 1, title: 'Hand out', sub: 'Scan each bag as it goes to a bagger. Marks it Shopping.', sw: 's1bg', icon: '1' },
    fill: { to: 2, title: 'Filled', sub: 'Scan each bag handed back with its items. Marks it Filled.', sw: 's2bg', icon: '2' },
    qc:   { to: 3, title: 'Quality check', sub: 'Scan after checking a bag. Marks it Complete.', sw: 's3bg', icon: '3' },
    look: { to: null, title: 'Look up', sub: 'Scan to see where a bag is. Changes nothing.', sw: 'lookbg', icon: '?' }
  };
  var ID_RE = /PNN26-[A-Z0-9]{5}/;

  var CFG = window.PNN_CONFIG || {};
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var store, roster = new Map(), orgs = [], statuses = new Map();
  var view = 'home', mode = null, station = '', eventKey = '', isDemo = true;

  // ---------- small helpers ----------
  function ls(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; }
  }
  // Routing lives in the hash (#k=…&v=scan&m=out) so station links and bookmarks work.
  // It is also kept in memory, so the app still works where the hash can't change (embedded previews).
  var nav = new URLSearchParams((location.hash || '').replace(/^#/, '')), lastHash = '';
  function params() { return nav; }
  function go(v, extra) {
    var p = new URLSearchParams(nav.toString());
    p.set('v', v); p.delete('m');
    if (extra) Object.keys(extra).forEach(function (k) { p.set(k, extra[k]); });
    nav = p; lastHash = p.toString();
    try { location.hash = lastHash; } catch (e) {}
    route();
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.add('hidden'); }, ms || 3000);
  }
  function ago(t) {
    if (!t) return '';
    var s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return s + 's ago';
    var m = Math.round(s / 60);
    if (m < 60) return m + ' min ago';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm ago';
  }
  function clock(t) { return t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''; }
  function statusOf(id) { var v = statuses.get(id); return v ? v.s : 0; }
  function normalize(raw) {
    var m = String(raw || '').toUpperCase().replace(/\s+/g, '').match(ID_RE);
    return m ? m[0] : null;
  }

  // ---------- sound + buzz ----------
  var actx = null;
  function beep(kind) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      var seq = kind === 'ok' ? [[880, 0.09]] : kind === 'warn' ? [[660, 0.09], [660, 0.09]] : [[220, 0.35]];
      var t = actx.currentTime;
      seq.forEach(function (n) {
        var o = actx.createOscillator(), g = actx.createGain();
        o.frequency.value = n[0]; o.type = kind === 'bad' ? 'square' : 'sine';
        g.gain.setValueAtTime(0.18, t); g.gain.exponentialRampToValueAtTime(0.001, t + n[1]);
        o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + n[1]);
        t += n[1] + 0.06;
      });
    } catch (e) {}
    try { if (navigator.vibrate) navigator.vibrate(kind === 'ok' ? 60 : kind === 'warn' ? [60, 60, 60] : 350); } catch (e) {}
  }

  // ---------- network indicator ----------
  var pendingCount = 0;
  function renderNet() {
    var d = $('#netdot'), t = $('#nettext');
    var online = navigator.onLine !== false;
    d.className = 'dot' + (!online ? ' off' : pendingCount ? ' pend' : '');
    t.textContent = isDemo ? 'This phone only' : !online ? (pendingCount ? 'Offline, ' + pendingCount + ' saved to send' : 'Offline') :
      pendingCount ? 'Sending ' + pendingCount + '…' : 'Live';
  }
  window.addEventListener('online', renderNet);
  window.addEventListener('offline', renderNet);

  // ---------- views ----------
  function show(v) {
    view = v;
    ['home', 'scan', 'list', 'setup', 'nokey'].forEach(function (n) { $('#view-' + n).classList.toggle('hidden', n !== v); });
    if (v !== 'scan') stopCamera();
    if (store) ensureSub(v === 'list');
    if (v === 'list') renderList();
    if (v === 'setup') renderSetup();
    window.scrollTo(0, 0);
  }

  function route() {
    var p = params();
    var v = p.get('v') || 'home';
    if (!store) return;
    if (v === 'scan') {
      mode = MODES[p.get('m')] ? p.get('m') : 'out';
      if (!station) { go('home'); toast('Type a station name first.'); return; }
      openScan();
      return show('scan');
    }
    show(['home', 'list', 'setup'].indexOf(v) >= 0 ? v : 'home');
  }
  window.addEventListener('hashchange', function () {
    var h = (location.hash || '').replace(/^#/, '');
    if (h === lastHash) return;
    lastHash = h; nav = new URLSearchParams(h); route();
  });

  // ---------- home ----------
  function buildHome() {
    var box = $('#modes'); box.textContent = '';
    ['out', 'fill', 'qc', 'look'].forEach(function (k) {
      var m = MODES[k], b = el('button', 'mode');
      var sw = el('span', 'sw ' + m.sw, m.icon), tx = el('div');
      tx.appendChild(el('b', null, m.title)); tx.appendChild(el('span', null, m.sub));
      b.appendChild(sw); b.appendChild(tx);
      b.onclick = function () {
        if (!saveStation()) return;
        go('scan', { m: k });
      };
      box.appendChild(b);
    });
    var lb = el('button', 'mode'), lsw = el('span', 'sw s0bg', '▦'), ltx = el('div');
    ltx.appendChild(el('b', null, 'Live list')); ltx.appendChild(el('span', null, 'Every bag, colored by where it is. Updates by itself.'));
    lb.appendChild(lsw); lb.appendChild(ltx);
    lb.onclick = function () { go('list'); };
    box.appendChild(lb);
    $('#station').value = station;
  }
  function saveStation() {
    var v = $('#station').value.trim().slice(0, 40);
    if (!v) { $('#station').focus(); toast('Type a station name first, like "Bagger table 2".'); return false; }
    station = v; ls('pnn-station', v); return true;
  }

  // ---------- scanning ----------
  var stream = null, video, canvas, cctx, detector = null, scanning = false, lastCode = '', lastAt = 0, busy = false;
  var undoStack = [], recent = [];

  function openScan() {
    var m = MODES[mode];
    $('#scan-title').textContent = m.title;
    $('#scan-sub').textContent = m.sub + ' Station: ' + station + '.';
    $('#scan-sw').className = 'sw ' + m.sw;
    $('#undo').classList.toggle('hidden', m.to === null);
    setResult('idle', null);
    renderRecent();
    startCamera();
  }

  function startCamera() {
    video = $('#video');
    var msg = $('#cam-msg');
    msg.classList.add('hidden');
    if (window.PNN_PREVIEW) {
      camProblem('The live camera works on the real site. In this preview, tap “Take photo” and snap a label, or type a code like TEST1.');
      $('#cam-retry').classList.add('hidden');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      camProblem('This browser can’t use the camera here. Use “Take photo” or type the code below.');
      return;
    }
    if (!canvas) { canvas = document.createElement('canvas'); cctx = canvas.getContext('2d', { willReadFrequently: true }); }
    if (!detector && 'BarcodeDetector' in window) {
      try { detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { detector = null; }
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      .then(function (s) {
        if (view !== 'scan') { s.getTracks().forEach(function (t) { t.stop(); }); return; }
        stream = s; video.srcObject = s; video.setAttribute('playsinline', ''); video.muted = true;
        return video.play().then(function () { scanning = true; tick(); });
      })
      .catch(function (e) {
        camProblem(e && e.name === 'NotAllowedError'
          ? 'Camera permission was turned off. Allow the camera for this site, or use “Take photo” or type the code.'
          : 'The camera didn’t start. Use “Take photo” or type the code below.');
      });
  }
  function camProblem(text) {
    var msg = $('#cam-msg'); msg.classList.remove('hidden');
    $('#cam-msg-text').textContent = text;
  }
  function stopCamera() {
    scanning = false;
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  }

  function tick() {
    if (!scanning) return;
    if (busy || video.readyState < 2) { setTimeout(tick, 120); return; }
    var p;
    if (detector) {
      p = detector.detect(video).then(function (codes) { return codes && codes[0] ? codes[0].rawValue : null; });
    } else {
      p = new Promise(function (res) {
        var w = video.videoWidth, h = video.videoHeight;
        if (!w || !h || !window.jsQR) return res(null);
        var sc = Math.min(1, 800 / Math.max(w, h));
        canvas.width = Math.round(w * sc); canvas.height = Math.round(h * sc);
        cctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        var img = cctx.getImageData(0, 0, canvas.width, canvas.height);
        var r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        res(r ? r.data : null);
      });
    }
    p.then(function (code) {
      if (code) {
        var now = Date.now();
        if (!(code === lastCode && now - lastAt < 3000)) { lastCode = code; lastAt = now; return handleCode(code); }
      }
    }).catch(function () {}).then(function () { setTimeout(tick, 110); });
  }

  function decodeFile(file) {
    // A phone photo can be big, blurry, dark or hold a whole sheet of labels, so try several
    // sizes, then overlapping pieces of the picture, until a code turns up.
    return new Promise(function (res) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        URL.revokeObjectURL(url);
        var W = img.width, H = img.height, jobs = [];
        [1000, 1600, 2400].forEach(function (m) { jobs.push({ x: 0, y: 0, w: W, h: H, max: m }); });
        for (var gy = 0; gy < 3; gy++) for (var gx = 0; gx < 3; gx++) {
          jobs.push({ x: gx * W / 4, y: gy * H / 4, w: W / 2, h: H / 2, max: 1200 });
        }
        function region(j) {
          var sc = Math.min(1, j.max / Math.max(j.w, j.h)), c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(j.w * sc)); c.height = Math.max(1, Math.round(j.h * sc));
          var x = c.getContext('2d', { willReadFrequently: true });
          x.drawImage(img, j.x, j.y, j.w, j.h, 0, 0, c.width, c.height);
          return { c: c, x: x };
        }
        function viaJsQR(r) {
          if (!window.jsQR) return null;
          var d = r.x.getImageData(0, 0, r.c.width, r.c.height);
          var q = window.jsQR(d.data, d.width, d.height, { inversionAttempts: 'attemptBoth' });
          return q ? q.data : null;
        }
        var i = 0;
        function next() {
          if (i >= jobs.length) return res(null);
          var r = region(jobs[i++]);
          var tryJs = function () { var v = viaJsQR(r); if (v) res(v); else setTimeout(next, 0); };
          if (detector) {
            detector.detect(r.c).then(function (codes) {
              var hit = (codes || []).map(function (k) { return k.rawValue; }).filter(Boolean);
              var best = hit.filter(function (v) { return ID_RE.test(v); })[0] || hit[0];
              if (best) res(best); else tryJs();
            }).catch(tryJs);
          } else tryJs();
        }
        next();
      };
      img.onerror = function () { URL.revokeObjectURL(url); res(null); };
      img.src = url;
    });
  }

  function setResult(kind, o) {
    var r = $('#result'); r.className = 'result ' + kind; r.textContent = '';
    if (kind === 'idle') { r.textContent = 'Point the camera at a bag’s QR code.'; return; }
    r.appendChild(el('div', 'big', o.big));
    if (o.line) r.appendChild(el('div', 'line', o.line));
    if (o.id) r.appendChild(el('div', 'id', o.id));
    if (o.acts && o.acts.length) {
      var a = el('div', 'acts');
      o.acts.forEach(function (x) { var b = el('button', null, x[0]); b.onclick = x[1]; a.appendChild(b); });
      r.appendChild(a);
    }
  }

  function bagLine(bag) { return '#' + bag.seq + '  •  ' + bag.org; }

  // ---------- card details (same rules as the printed label) ----------
  var BOOK_LEVELS = [[2, 'Baby'], [4, 'Pre-K'], [7, 'Grades K-2'], [10, 'Grades 3-5'], [13, 'Grades 6-8'], [17, 'Grades 9-12'], [999, 'Ages 18-22']];
  function ageYears(age) {
    var a = String(age || '').trim().toLowerCase();
    if (!a) return null;
    if (a === 'adult') return 18;
    if (a.indexOf('mo') >= 0 || a === 'newborn') return 0;
    var m = a.match(/^(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  }
  function bookLevel(age) {
    var n = ageYears(age);
    if (n === null) return '';
    for (var i = 0; i < BOOK_LEVELS.length; i++) if (n <= BOOK_LEVELS[i][0]) return BOOK_LEVELS[i][1];
    return '';
  }
  function hasDetails(bag) { return !!(bag && (bag.age || bag.gender || bag.size || bag.book)); }
  function ageGender(bag) { return [bag.age, bag.gender].filter(Boolean).join('  •  '); }
  // One line per table, in the order the bagger walks them.
  function cardLines(bag) {
    var n = ageYears(bag.age), teen = n !== null && n >= 13;
    return [
      ['Blanket', n === null ? '' : n <= 2 ? 'Baby' : n <= 13 ? 'Big Kid' : 'Teen/Young Adult'],
      [teen ? 'Teen' : 'Stuffed animal', n === null ? '' : n <= 2 ? 'Baby safe (no eyes)' : n <= 12 ? 'Any' : 'Hat & gloves'],
      ['Book', [bookLevel(bag.age), bag.book].filter(Boolean).join('  •  ')],
      ['Pajamas', bag.size || '']
    ];
  }
  function cardText(bag) {
    return (ageGender(bag) + ' ' + cardLines(bag).map(function (l) { return l[0] + ' ' + l[1]; }).join(' ')).toUpperCase();
  }
  // Fills a box with the label-style card: age • gender, then the four table lines.
  function fillCard(box, bag) {
    box.textContent = '';
    if (!hasDetails(bag)) { box.appendChild(el('div', 'muted', 'No card details loaded for this bag.')); return; }
    box.appendChild(el('div', 'ag', ageGender(bag)));
    cardLines(bag).forEach(function (l) {
      var r = el('div', 'ln'); r.appendChild(el('span', null, l[0] + ': ')); r.appendChild(el('b', null, l[1] || '—'));
      box.appendChild(r);
    });
  }

  function handleCode(raw) {
    var id = normalize(raw);
    if (!id) { beep('bad'); setResult('bad', { big: 'Not a bag code', line: 'This QR code isn’t one of our bag labels.', id: String(raw).slice(0, 60) }); return Promise.resolve(); }
    var bag = roster.get(id);
    if (!bag) { beep('bad'); setResult('bad', { big: 'Not on the bag list', line: 'Set this bag aside and show it to the organizer.', id: id }); return Promise.resolve(); }
    busy = true;
    var m = MODES[mode];
    return store.getStatus(id).then(function (cur) {
      var c = cur ? cur.s : 0;
      if (m.to === null) {
        beep('ok');
        setResult('info', { big: STATUS[c], line: bagLine(bag) + (cur && cur.t ? '  •  ' + ago(cur.t) + (cur.by ? ' by ' + cur.by : '') : ''), id: id });
        return;
      }
      var r = m.to;
      if (c === r) {
        beep('warn');
        setResult('warn', { big: 'Already ' + STATUS[r], line: bagLine(bag) + '. Nothing changed.', id: id });
        return;
      }
      if (c > r) {
        beep('bad');
        setResult('bad', {
          big: 'Already ' + STATUS[c], line: bagLine(bag) + '. Not changed.', id: id,
          acts: [['Set back to ' + STATUS[r], function () { commit(id, bag, r, c, true); }]]
        });
        return;
      }
      return commit(id, bag, r, c, false);
    }).catch(function (e) {
      beep('bad'); setResult('bad', { big: 'Couldn’t save', line: String(e && e.message || e), id: id });
    }).then(function () { setTimeout(function () { busy = false; }, 700); });
  }

  function commit(id, bag, to, from, forced) {
    return store.setStatus(id, to, station, from).then(function () {
      undoStack.push({ id: id, to: to, from: from });
      if (undoStack.length > 20) undoStack.shift();
      recent.unshift({ id: id, bag: bag, to: to, t: Date.now() });
      recent = recent.slice(0, 8);
      renderRecent();
      var skipped = !forced && to - from > 1;
      beep(skipped ? 'warn' : 'ok');
      setResult(skipped ? 'warn' : 'ok', {
        big: STATUS[to], line: bagLine(bag) + (skipped ? '. It was never scanned as ' + STATUS[to - 1] + ', that’s OK.' : forced ? '. Set back.' : ''), id: id
      });
    });
  }

  function undo() {
    var u = undoStack.pop();
    if (!u) { toast('Nothing to undo.'); return; }
    var bag = roster.get(u.id);
    store.setStatus(u.id, u.from, station + ' (undo)', u.to).then(function () {
      recent = recent.filter(function (r) { return !(r.id === u.id && r.to === u.to); });
      renderRecent();
      setResult('info', { big: 'Undone', line: bagLine(bag) + ' is back to ' + STATUS[u.from] + '.', id: u.id });
    });
  }

  function renderRecent() {
    var ol = $('#recent-list'); ol.textContent = '';
    $('#recent').classList.toggle('hidden', !recent.length);
    recent.forEach(function (r) {
      var li = el('li');
      li.appendChild(el('span', 'chip s' + r.to + 'bg', STATUS[r.to]));
      li.appendChild(el('span', null, '#' + r.bag.seq + ' ' + r.bag.org));
      li.appendChild(el('span', 'when', clock(r.t)));
      ol.appendChild(li);
    });
  }

  // ---------- live list ----------
  var tiles = new Map(), rows = new Map(), listBuilt = false, filter = { org: '', st: [true, true, true, true], q: '' };
  var listMode = ls('pnn-listmode') === 'details' ? 'details' : 'tiles';

  function buildList() {
    var box = $('#orgs'); box.textContent = ''; tiles.clear();
    var sel = $('#f-org'); sel.textContent = '';
    sel.appendChild(el('option', null, 'All organizations')).value = '';
    orgs.forEach(function (o) {
      var opt = el('option', null, o.name + ' (' + o.bags.length + ')'); opt.value = o.name; sel.appendChild(opt);
      var sec = el('section', 'org'); sec.dataset.org = o.name;
      var head = el('div', 'orghead');
      head.appendChild(el('h3', null, o.name));
      var cnt = el('span', 'counts'); head.appendChild(cnt);
      var mb = el('div', 'minibar'); for (var i = 0; i < 4; i++) mb.appendChild(el('i', 's' + i + 'bg'));
      head.appendChild(mb);
      sec.appendChild(head);
      var tl = el('div', 'tiles');
      o.bags.forEach(function (b) {
        var t = el('button', 'tile s' + statusOf(b.id), b.seq);
        t.dataset.id = b.id; t.dataset.s = String(statusOf(b.id)); t.title = b.id;
        tl.appendChild(t); tiles.set(b.id, t);
      });
      sec.appendChild(tl);
      sec.appendChild(buildRows(o));
      o.el = sec; o.cnt = cnt; o.mb = mb;
      box.appendChild(sec);
    });
    box.onclick = function (e) { var t = e.target.closest('.tile, .drow'); if (t) openBag(t.dataset.id); };
    wireHover(box);
    listBuilt = true;
  }

  var COLS = ['#', 'Status', 'Age  •  Gender', 'Blanket', 'Stuffed animal', 'Book', 'Pajamas', 'Bag ID'];
  function buildRows(o) {
    var wrap = el('div', 'rowswrap'), tb = el('table', 'rows'), th = el('thead'), hr = el('tr');
    COLS.forEach(function (c) { hr.appendChild(el('th', null, c)); });
    th.appendChild(hr); tb.appendChild(th);
    var body = el('tbody');
    o.bags.forEach(function (b) {
      var s = statusOf(b.id), tr = el('tr', 'drow'), lines = cardLines(b);
      tr.dataset.id = b.id; tr.tabIndex = 0;
      tr.appendChild(el('td', 'num', '#' + b.seq));
      var st = el('td'), chip = el('span', 'chip s' + s + 'bg', STATUS[s]); st.appendChild(chip); tr.appendChild(st);
      tr.appendChild(el('td', null, ageGender(b)));
      lines.forEach(function (l, i) { tr.appendChild(el('td', null, (i === 1 && l[0] === 'Teen' ? 'Teen: ' : '') + l[1])); });
      tr.appendChild(el('td', 'mono', b.id));
      tr._chip = chip; tr._txt = cardText(b);
      body.appendChild(tr); rows.set(b.id, tr);
    });
    tb.appendChild(body); wrap.appendChild(tb);
    return wrap;
  }
  function paintRow(id, st) {
    var r = rows.get(id); if (!r) return;
    r._chip.className = 'chip s' + st + 'bg'; r._chip.textContent = STATUS[st];
  }
  function setListMode(m) {
    listMode = m; ls('pnn-listmode', m);
    document.body.classList.toggle('details', m === 'details');
    $('#f-mode').textContent = m === 'details' ? 'Show tiles' : 'Show details';
    $('#f-compact').classList.toggle('hidden', m === 'details');
    hidePop();
  }

  // ---------- hover card on tiles (mouse only; a tap opens the full dialog) ----------
  var canHover = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)').matches : false;
  function hidePop() { var p = $('#pop'); if (p) p.classList.add('hidden'); }
  function showPop(t) {
    var bag = roster.get(t.dataset.id); if (!bag) return;
    var p = $('#pop'), s = statusOf(bag.id), v = statuses.get(bag.id);
    $('#pop-title').textContent = bagLine(bag);
    var st = $('#pop-status'); st.className = 'chip s' + s + 'bg';
    st.textContent = STATUS[s] + (v && v.t ? ', ' + ago(v.t) : '');
    fillCard($('#pop-card'), bag);
    $('#pop-id').textContent = bag.id;
    p.classList.remove('hidden');
    var r = t.getBoundingClientRect(), w = p.offsetWidth, h = p.offsetHeight;
    var x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    var y = r.bottom + 8;
    if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 8);
    p.style.left = x + 'px'; p.style.top = y + 'px';
  }
  function wireHover(box) {
    if (!canHover) return;
    box.addEventListener('mouseover', function (e) {
      var t = e.target.closest('.tile'); if (t) showPop(t); else hidePop();
    });
    box.addEventListener('mouseleave', hidePop);
    window.addEventListener('scroll', hidePop, { passive: true });
  }

  function renderList() {
    if (!listBuilt) buildList();
    tiles.forEach(function (t, id) { paintTile(t, statusOf(id), false); paintRow(id, statusOf(id)); });
    applyFilter();
    renderCounts();
  }

  function renderCounts() {
    var tot = [0, 0, 0, 0];
    orgs.forEach(function (o) {
      var c = [0, 0, 0, 0];
      o.bags.forEach(function (b) { c[statusOf(b.id)]++; });
      for (var i = 0; i < 4; i++) tot[i] += c[i];
      var n = o.bags.length;
      o.cnt.textContent = c[3] + ' of ' + n + ' complete' + (c[1] ? '  •  ' + c[1] + ' shopping' : '') + (c[2] ? '  •  ' + c[2] + ' filled' : '');
      for (var j = 0; j < 4; j++) o.mb.children[j].style.width = (100 * c[j] / n) + '%';
    });
    var all = roster.size || 1;
    for (var k = 0; k < 4; k++) {
      $('#sum' + k + ' b').textContent = tot[k];
      $('#bar' + k).style.width = (100 * tot[k] / all) + '%';
    }
    $('#pct').textContent = Math.round(100 * tot[3] / all) + '% complete  •  ' + roster.size + ' bags';
    renderLongest();
  }

  function renderLongest() {
    var box = $('#longest'), out = [];
    statuses.forEach(function (v, id) { if (v.s === 1 && v.t && roster.has(id)) out.push([id, v.t]); });
    out.sort(function (a, b) { return a[1] - b[1]; });
    out = out.filter(function (x) { return Date.now() - x[1] > 15 * 60 * 1000; }).slice(0, 6);
    box.textContent = '';
    box.classList.toggle('hidden', !out.length);
    if (!out.length) return;
    box.appendChild(el('b', null, 'Out shopping more than 15 minutes'));
    out.forEach(function (x) {
      var bag = roster.get(x[0]), b = el('button', null, '#' + bag.seq + ' ' + bag.org + ', ' + ago(x[1]));
      b.onclick = function () { openBag(x[0]); };
      box.appendChild(b); box.appendChild(el('br'));
    });
  }

  function applyFilter() {
    var q = filter.q.trim().toUpperCase().replace(/\s+/g, ' ');
    var hit = null, exact = false;
    // A bag number or code jumps to that bag. Anything else (a size, "Spanish", "Teen") narrows the list.
    if (q) roster.forEach(function (b) { if (b.id === q || b.id.slice(6) === q || b.seq === q.replace(/^#/, '')) exact = true; });
    var words = !exact && q.length >= 2 ? q.split(' ') : null;
    orgs.forEach(function (o) {
      var any = false;
      var orgOk = !filter.org || filter.org === o.name;
      o.bags.forEach(function (b) {
        var t = tiles.get(b.id), r = rows.get(b.id), s = statusOf(b.id);
        var vis = orgOk && filter.st[s];
        var match = exact && (b.id === q || b.id.slice(6) === q || b.seq === q.replace(/^#/, ''));
        if (words && vis) vis = words.every(function (w) { return r._txt.indexOf(w) >= 0; });
        t.classList.toggle('hit', !!match); r.classList.toggle('hit', !!match);
        if (match && !hit) hit = listMode === 'details' ? r : t;
        t.classList.toggle('hidden', !vis && !match); r.classList.toggle('hidden', !vis && !match);
        if (vis || match) any = true;
      });
      o.el.classList.toggle('hidden', !any);
    });
    for (var i = 0; i < 4; i++) $('#sum' + i).classList.toggle('off', !filter.st[i]);
    if (hit && hit.scrollIntoView) hit.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function openBag(id) {
    var bag = roster.get(id), v = statuses.get(id), s = v ? v.s : 0;
    var d = $('#dlg');
    $('#dlg-title').textContent = '#' + bag.seq + '  ' + bag.org;
    $('#dlg-id').textContent = id;
    $('#dlg-status').textContent = STATUS[s] + (v && v.t ? ', ' + ago(v.t) + (v.by ? ' by ' + v.by : '') : '');
    fillCard($('#dlg-card'), bag);
    var set = $('#dlg-set'); set.textContent = '';
    STATUS.forEach(function (name, i) {
      var b = el('button', 's' + i + 'bg', name);
      b.disabled = i === s;
      if (i === s) b.style.opacity = '.4';
      b.onclick = function () {
        var who = station || 'Live list';
        store.setStatus(id, i, who + ' (list)', s).then(function () { closeDlg(); toast('#' + bag.seq + ' set to ' + name + '.'); });
      };
      set.appendChild(b);
    });
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
  }

  function paintTile(t, st, flash) {
    if (t.dataset.s === String(st)) return;
    t.dataset.s = String(st);
    t.classList.remove('s0', 's1', 's2', 's3', 'flash');
    t.classList.add('s' + st);
    if (flash) { void t.offsetWidth; t.classList.add('flash'); }
  }

  function closeDlg() { var d = $('#dlg'); if (d.close) d.close(); else d.removeAttribute('open'); }

  function onChanges(changes, initial) {
    if (changes === null) { statuses.clear(); if (view === 'list') renderList(); return; }
    changes.forEach(function (c) {
      statuses.set(c[0], c[1]);
      var t = tiles.get(c[0]);
      if (t) paintTile(t, c[1].s, !initial);
      paintRow(c[0], c[1].s);
    });
    if (view === 'list') {
      clearTimeout(onChanges._t);
      onChanges._t = setTimeout(function () { applyFilter(); renderCounts(); }, 150);
    }
  }

  // Only live-list screens listen to every change; scanning phones read one bag at a time.
  var unsub = null;
  function ensureSub(on) {
    if (on && !unsub) unsub = store.subscribe(onChanges);
    if (!on && unsub && !isDemo) { unsub(); unsub = null; }
  }

  // ---------- setup ----------
  function linkFor(v, m) {
    var p = new URLSearchParams();
    if (eventKey) p.set('k', eventKey);
    if (isDemo && !eventKey) p.set('demo', '1');
    p.set('v', v); if (m) p.set('m', m);
    return location.href.split('#')[0] + '#' + p.toString();
  }
  var qrLib = null;
  function loadQrLib() {
    if (window.qrcode) return Promise.resolve(window.qrcode);
    if (qrLib) return qrLib;
    qrLib = new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
      s.onload = function () { res(window.qrcode); }; s.onerror = rej;
      document.head.appendChild(s);
    });
    return qrLib;
  }
  function renderSetup() {
    $('#setup-mode').textContent = isDemo
      ? 'Demo mode: made-up bags, saved on this device only. Nothing is shared between phones yet.'
      : 'Live mode: scans are shared through Firebase. Roster: ' + roster.size + ' bags in ' + orgs.length + ' organizations.';
    $('#roster-card').classList.toggle('hidden', isDemo);
    $('#qr-card').classList.toggle('hidden', !!window.PNN_PREVIEW);
    $('#export').classList.toggle('hidden', !!window.PNN_PREVIEW);
    if (window.PNN_PREVIEW) return;
    $('#sim-card').classList.toggle('hidden', !isDemo);
    var box = $('#qrs'); box.textContent = '';
    var items = [['Hand out', 'scan', 'out'], ['Filled', 'scan', 'fill'], ['Quality check', 'scan', 'qc'], ['Live list', 'list', null], ['Home', 'home', null]];
    loadQrLib().then(function (qrcode) {
      items.forEach(function (it) {
        var url = linkFor(it[1], it[2]);
        var q = qrcode(0, 'M'); q.addData(url); q.make();
        var f = el('figure'), w = el('div'), img = new Image();
        img.src = q.createDataURL(4, 2); img.alt = it[0];
        w.appendChild(img); f.appendChild(w); f.appendChild(el('figcaption', null, it[0]));
        box.appendChild(f);
      });
    }).catch(function () { box.textContent = 'Couldn’t load the QR maker. Check the connection.'; });
  }

  function parseCSV(text) {
    var rows = [], row = [], f = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { row.push(f); f = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += ch;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  function rosterFromCSV(text) {
    var rows = parseCSV(text.replace(/^﻿/, ''));
    var head = (rows.shift() || []).map(function (h) { return h.trim().toLowerCase(); });
    var iId = head.indexOf('bagid'), iSeq = head.indexOf('seq'), iOrg = head.indexOf('org');
    var iAge = head.indexOf('age'), iGen = head.indexOf('gender'), iSize = head.indexOf('size'), iBook = head.indexOf('book');
    function col(r, i) { return i >= 0 ? String(r[i] || '').trim() : ''; }
    if (iId < 0 || iOrg < 0) throw new Error('The file needs BagID and Org columns (export the "Labels 2026" tab as CSV).');
    var out = [], seen = {};
    rows.forEach(function (r) {
      var id = normalize(r[iId]);
      if (!id) return;
      if (seen[id]) throw new Error('Bag ID ' + id + ' appears twice.');
      seen[id] = 1;
      // Only these columns are kept. Names, rooms, families, preferences and every other column are dropped here, on this device.
      out.push({ id: id, seq: col(r, iSeq), org: col(r, iOrg), age: col(r, iAge), gender: col(r, iGen), size: col(r, iSize), book: col(r, iBook) });
    });
    return out;
  }

  function download(name, text) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function wireSetup() {
    $('#roster-file').onchange = function (e) {
      var f = e.target.files[0]; if (!f) return;
      f.text().then(function (txt) {
        var rows = rosterFromCSV(txt);
        if (!rows.length) throw new Error('No bag IDs found in that file.');
        var n = new Set(rows.map(function (r) { return r.org; })).size;
        if (!confirm('Load ' + rows.length + ' bags in ' + n + ' organizations? Sent: bag ID, number, organization, age, gender, pajama size and book language. Names, rooms, families and preferences stay on this device.')) return;
        return store.uploadRoster(rows).then(function () { toast('Loaded ' + rows.length + ' bags. Reloading…'); setTimeout(function () { location.reload(); }, 1200); });
      }).catch(function (err) { toast(err.message || String(err), 6000); });
      e.target.value = '';
    };
    var armed = 0;
    $('#reset').onclick = function () {
      var b = $('#reset');
      if (Date.now() - armed > 6000) {
        armed = Date.now(); b.textContent = 'Tap again to reset every bag on every phone';
        setTimeout(function () { if (Date.now() - armed >= 6000) b.textContent = 'Set every bag back to Not started'; }, 6100);
        return;
      }
      armed = 0; b.textContent = 'Set every bag back to Not started';
      store.resetAll().then(function () { toast('All bags are back to Not started.'); });
    };
    $('#export').onclick = function () {
      var lines = ['BagID,Seq,Org,Status,Changed,By'];
      roster.forEach(function (b, id) {
        var v = statuses.get(id);
        lines.push([id, b.seq, '"' + b.org.replace(/"/g, '""') + '"', STATUS[v ? v.s : 0], v && v.t ? new Date(v.t).toISOString() : '', '"' + (v && v.by || '').replace(/"/g, '""') + '"'].join(','));
      });
      download('pnn-bag-status.csv', lines.join('\n'));
    };
    $('#sim').onchange = function (e) { if (store.simulate) store.simulate(e.target.checked); };
  }

  // ---------- start ----------
  function wire() {
    $('#home-btn').onclick = function () { go('home'); };
    $('#back').onclick = function () { go('home'); };
    $('#setup-link').onclick = function (e) { e.preventDefault(); go('setup'); };
    $('#undo').onclick = undo;
    $('#manual').onsubmit = function (e) {
      e.preventDefault();
      var v = $('#manual-id').value.trim().toUpperCase();
      if (!v) return;
      if (/^[A-Z0-9]{5}$/.test(v)) v = 'PNN26-' + v;
      $('#manual-id').value = '';
      handleCode(v);
    };
    $('#photo').onchange = function (e) {
      var f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      setResult('info', { big: 'Reading photo…', line: '' });
      decodeFile(f).then(function (code) {
        if (code) handleCode(code);
        else { beep('bad'); setResult('bad', { big: 'No QR code found', line: 'Try again closer, with the code filling most of the photo.' }); }
      });
    };
    $('#cam-retry').onclick = startCamera;
    for (var i = 0; i < 4; i++) (function (i) {
      $('#sum' + i).onclick = function () {
        var allOn = filter.st.every(Boolean);
        if (allOn) filter.st = [false, false, false, false];
        filter.st[i] = allOn ? true : !filter.st[i];
        if (!filter.st.some(Boolean)) filter.st = [true, true, true, true];
        applyFilter();
      };
    })(i);
    $('#f-org').onchange = function (e) { filter.org = e.target.value; applyFilter(); };
    $('#f-q').oninput = function (e) { filter.q = e.target.value; applyFilter(); };
    $('#f-compact').onclick = function () {
      var on = !document.body.classList.contains('compact');
      document.body.classList.toggle('compact', on); ls('pnn-compact', on ? '1' : '');
      $('#f-compact').textContent = on ? 'Show numbers' : 'Fit to screen';
    };
    if (ls('pnn-compact')) { document.body.classList.add('compact'); $('#f-compact').textContent = 'Show numbers'; }
    $('#dlg-close').onclick = closeDlg;
    $('#f-mode').onclick = function () { setListMode(listMode === 'details' ? 'tiles' : 'details'); applyFilter(); };
    setListMode(listMode);
    $('#key-form').onsubmit = function (e) {
      e.preventDefault();
      var k = $('#key-input').value.trim();
      if (k) { ls('pnn-key', k); nav.set('k', k); try { location.hash = nav.toString(); } catch (x) {} location.reload(); }
    };
    wireSetup();
    setInterval(function () { if (view === 'list') renderLongest(); }, 30000);
  }

  function start() {
    wire();
    station = ls('pnn-station') || '';
    var p = params();
    var wantDemo = p.get('demo') === '1' || !CFG.firebase;
    $('#event-name').textContent = CFG.eventName || 'Bag scanner';
    $('#preview-note').classList.toggle('hidden', !window.PNN_PREVIEW);
    if (!wantDemo) {
      eventKey = p.get('k') || ls('pnn-key') || '';
      if (!eventKey) { $('#demo-tag').classList.add('hidden'); show('nokey'); return; }
      ls('pnn-key', eventKey);
      isDemo = false;
      store = window.PNNFirebaseStore(CFG.firebase, eventKey, { onError: function (e) { toast('Sync problem: ' + (e && e.code || e && e.message || e), 6000); } });
      $('#demo-tag').classList.add('hidden');
    } else {
      store = window.PNNDemoStore();
    }
    buildHome();
    renderNet();
    $('#loading').classList.remove('hidden');
    store.init().then(function (r) {
      $('#loading').classList.add('hidden');
      roster.clear();
      var byOrg = new Map();
      r.roster.forEach(function (b) {
        roster.set(b.id, b);
        if (!byOrg.has(b.org)) byOrg.set(b.org, []);
        byOrg.get(b.org).push(b);
      });
      orgs = Array.from(byOrg, function (x) { return { name: x[0], bags: x[1] }; });
      if (!roster.size && !isDemo) toast('No bags loaded yet. Open Setup to load the bag list.', 6000);
      store.onPending(function (n) { pendingCount = n; renderNet(); });
      store.onRound(function () { undoStack = []; recent = []; renderRecent(); });
      if (isDemo) ensureSub(true);
      route();
    }).catch(function (e) {
      $('#loading').classList.add('hidden');
      console.error(e);
      toast('Couldn’t connect: ' + (e && (e.code || e.message) || e), 8000);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
