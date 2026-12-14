/* Project Night Night bag scanner + live list. Plain script, no build step. */
(function () {
  'use strict';

  // A tote goes Out (grey), comes back to the collection table (Collected, yellow), then is checked at the
  // bagging site (Bagged, green). Status 2 is no longer used; any old 2 reads as Collected.
  var STATUS = ['Out', 'Collected', 'Collected', 'Bagged'];
  var USED = [0, 1, 3];
  function norm(s) { s = s | 0; return s === 2 ? 1 : s; }
  // Two scan sites, in the order a tote reaches them.
  var MODES = {
    collect: { to: 1, title: 'Collection table', sub: 'Scan each tote that comes back filled. Marks it Collected.', sw: 's1bg', icon: '1' },
    bag:     { to: 3, title: 'Bagging site', sub: 'Scan each tote before bagging. Marks it Bagged.', sw: 's3bg', icon: '2' },
    look:    { to: null, title: 'Look up', sub: 'Scan to see where a tote is. Changes nothing.', sw: 'lookbg', icon: '?' }
  };
  var OLD_MODES = { out: 'collect', fill: 'collect', qc: 'bag' }; // station links from before Dec 12
  // Event days. Which organization is filled on which day is kept with the bag list (Setup > Event days).
  var DEFAULT_DAYS = { days: [{ id: 'all', label: 'All totes' }], assign: {} };
  var ID_RE = /PNN26-[A-Z0-9]{5}/;

  var CFG = window.PNN_CONFIG || {};
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var store, roster = new Map(), orgs = [], statuses = new Map();
  var view = 'home', mode = null, eventKey = '', isDemo = true;
  var colors = {}, days = DEFAULT_DAYS.days, assign = {}, day = 'all';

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
  function statusOf(id) { var v = statuses.get(id); return v ? norm(v.s) : 0; }
  function normalize(raw) {
    var m = String(raw || '').toUpperCase().replace(/\s+/g, '').match(ID_RE);
    return m ? m[0] : null;
  }

  // ---------- event days ----------
  function setDays(cfg) {
    cfg = cfg && cfg.days && cfg.days.length ? cfg : DEFAULT_DAYS;
    days = cfg.days; assign = cfg.assign || {}; colors = cfg.colors || {};
  }
  // Each organization's printed card color (Setup > Event days). The name always shows too, since colors repeat.
  var COLOR_HEX = {
    'white': '#ffffff', 'yellow': '#ffd400', 'gold': '#c9a227', 'purple': '#7b3fe4', 'green': '#2e9e44', 'blue': '#1e6fd9',
    'red': '#d93025', 'orange': '#f28c00', 'pink': '#f48fb1', 'light blue': '#7cc4f2', 'grey': '#9e9e9e', 'black': '#111111',
    'neon yellow': '#e6ff00', 'neon pink': '#ff2fa8', 'neon green': '#39ff14', 'neon orange': '#ff6a00', 'neon blue': '#00b3ff'
  };
  function orgColor(org) { var c = colors[org]; return c && COLOR_HEX[c] ? c : ''; }
  function orgSwatch(org) {
    var c = orgColor(org); if (!c) return null;
    var sw = el('span', 'orgsw'); sw.style.background = COLOR_HEX[c]; sw.title = c + ' card'; return sw;
  }
  function lastDay() { return days[days.length - 1].id; }
  function dayOfOrg(org) { return assign[org] && dayById(assign[org]) ? assign[org] : lastDay(); }
  function dayOfBag(b) { return dayOfOrg(b.org); }
  function dayById(id) { for (var i = 0; i < days.length; i++) if (days[i].id === id) return days[i]; return null; }
  function dayLabel(id) { var d = dayById(id); return d ? d.label : id === 'all' ? 'Both days' : ''; }
  function multiDay() { return days.length > 1; }
  function inDay(b, d) { d = d || day; return !multiDay() || d === 'all' || dayOfBag(b) === d; }
  function todayStr() { var n = new Date(); return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0'); }
  function defaultDay() {
    if (!multiDay()) return days[0].id;
    var today = todayStr();
    for (var i = 0; i < days.length; i++) if (days[i].id >= today) return days[i].id;
    return lastDay();
  }
  function chooseDay(d, remember) {
    day = d === 'all' && multiDay() ? 'all' : dayById(d) ? d : defaultDay();
    if (remember) ls('pnn-day', day + '|' + todayStr()); // a phone's choice lasts for the day it was made
  }
  function rememberedDay() { var v = (ls('pnn-day') || '').split('|'); return v[1] === todayStr() ? v[0] : ''; }

  // ---------- sound + buzz ----------
  // Loud, high-pitched tones carry in a noisy room. They play through whatever the phone is using
  // (speaker, earbuds or a Bluetooth speaker) at the phone's media volume.
  var actx = null, comp = null;
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {} // iPhone: play even with the ring switch on silent
  function audio() {
    if (!actx) {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      comp = actx.createGain(); comp.gain.value = 1; comp.connect(actx.destination); // full volume, no limiter
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  function unlockAudio() { try { audio(); } catch (e) {} }
  document.addEventListener('touchend', unlockAudio, { passive: true });
  document.addEventListener('click', unlockAudio);
  // Each phone picks its own success tone, so phones side by side can tell whose scan it was.
  var TONES = {
    chirp: { label: 'Chirp (high, two notes)', seq: [[2093, 0.1, 'square'], [2794, 0.18, 'square']] },
    dingdong: { label: 'Ding-dong', seq: [[1568, 0.18, 'square'], [1047, 0.26, 'square']] },
    triple: { label: 'Triple blip (very high)', seq: [[3136, 0.07, 'square'], [3136, 0.07, 'square'], [3136, 0.07, 'square']] },
    sweep: { label: 'Swoop up', seq: [[900, 0.35, 'square', 3200]] },
    long: { label: 'One long beep', seq: [[2349, 0.45, 'square']] },
    warble: { label: 'Warble', seq: [[2637, 0.07, 'square'], [1760, 0.07, 'square'], [2637, 0.07, 'square'], [1760, 0.07, 'square'], [2637, 0.07, 'square']] }
  };
  function toneKey() { var k = ls('pnn-tone'); return TONES[k] ? k : 'chirp'; }
  function beep(kind) {
    try {
      var a = audio();
      // ok: this phone's chosen tone. warn: three mid beeps. bad: long low buzz.
      var seq = kind === 'ok' ? (TONES[toneKey()] || TONES.chirp).seq
        : kind === 'warn' ? [[1319, 0.1, 'square'], [1319, 0.1, 'square'], [1319, 0.1, 'square']]
        : [[392, 0.5, 'square']];
      var t = a.currentTime + 0.01;
      seq.forEach(function (n) {
        var o = a.createOscillator(), g = a.createGain();
        o.type = n[2]; o.frequency.setValueAtTime(n[0], t);
        if (n[3]) o.frequency.exponentialRampToValueAtTime(n[3], t + n[1]);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(1, t + 0.005);
        g.gain.setValueAtTime(1, t + n[1] - 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + n[1]);
        o.connect(g); g.connect(comp); o.start(t); o.stop(t + n[1] + 0.01);
        t += n[1] + 0.04;
      });
    } catch (e) {}
    buzz(kind);
  }
  // Android: the vibrate call. iPhone (iOS 18+): Safari has no vibrate call, but tapping a
  // switch-style checkbox gives a short haptic tap, so we tap a hidden one 1-3 times.
  var hapticLabel = null;
  function buzz(kind) {
    try {
      if (navigator.vibrate) { navigator.vibrate(kind === 'ok' ? [150, 60, 150] : kind === 'warn' ? [80, 60, 80, 60, 80] : 500); return; }
      if (!hapticLabel) {
        var inp = document.createElement('input'); inp.type = 'checkbox'; inp.setAttribute('switch', ''); inp.id = 'haptic-sw';
        hapticLabel = document.createElement('label'); hapticLabel.htmlFor = 'haptic-sw';
        var box = document.createElement('div'); box.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden';
        box.appendChild(inp); box.appendChild(hapticLabel); document.body.appendChild(box);
      }
      var n = kind === 'ok' ? 2 : kind === 'warn' ? 3 : 1;
      for (var i = 0; i < n; i++) setTimeout(function () { hapticLabel.click(); }, i * 120);
    } catch (e) {}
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
    $('#go-home').classList.toggle('hidden', v === 'home' || v === 'nokey');
    if (store) ensureSub(v === 'list' || v === 'scan' || v === 'setup');
    if (store) watchLog(v === 'list');
    if (v === 'list') renderList();
    if (v === 'setup') renderSetup();
    window.scrollTo(0, 0);
  }

  function route() {
    var p = params();
    var v = p.get('v') || 'home';
    if (!store) return;
    if (p.get('d') && p.get('d') !== day) { chooseDay(p.get('d'), true); buildHome(); }
    if (v === 'scan') {
      var m = OLD_MODES[p.get('m')] || p.get('m');
      mode = MODES[m] ? m : 'collect';
      if (day === 'all') chooseDay(defaultDay(), true);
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
  function dayBags(d) { var n = 0; roster.forEach(function (b) { if (inDay(b, d)) n++; }); return n; }
  function dayOrgs(d) { return orgs.filter(function (o) { return o.name !== 'Test sheet' && inDay(o.bags[0], d); }).map(function (o) { return o.name; }); }
  function buildHome() {
    // Which day this phone is scanning for.
    var dbox = $('#days'); dbox.textContent = '';
    $('#day-card').classList.toggle('hidden', !multiDay());
    if (multiDay()) {
      days.forEach(function (d) {
        var b = el('button', 'seg' + (d.id === day ? ' on' : ''), d.label);
        b.type = 'button'; b.setAttribute('aria-pressed', d.id === day ? 'true' : 'false');
        b.onclick = function () { chooseDay(d.id, true); nav.set('d', day); buildHome(); };
        dbox.appendChild(b);
      });
      var cur = day === 'all' ? defaultDay() : day;
      $('#day-info').textContent = roster.size ? dayBags(cur) + ' totes: ' + dayOrgs(cur).join(', ') : '';
    }
    var box = $('#modes'); box.textContent = '';
    ['collect', 'bag'].forEach(function (k) {
      var m = MODES[k], b = el('button', 'mode site');
      var sw = el('span', 'sw ' + m.sw, m.icon), tx = el('div');
      tx.appendChild(el('b', null, m.title)); tx.appendChild(el('span', null, m.sub));
      b.appendChild(sw); b.appendChild(tx);
      b.onclick = function () { go('scan', { m: k }); };
      box.appendChild(b);
    });
    var more = $('#more'); more.textContent = '';
    [['▦', 'Live list', 'Every tote, colored by where it is', function () { go('list'); }],
     ['?', 'Look up a tote', 'Scan to see where it is', function () { go('scan', { m: 'look' }); }]].forEach(function (x) {
      var b = el('button', 'mini'); b.type = 'button';
      b.appendChild(el('span', 'ic', x[0]));
      var t = el('div'); t.appendChild(el('b', null, x[1])); t.appendChild(el('span', null, x[2])); b.appendChild(t);
      b.onclick = x[3]; more.appendChild(b);
    });
  }

  // ---------- scanning ----------
  var stream = null, video, canvas, cctx, detector = null, scanning = false, lastCode = '', lastAt = 0, busy = false;
  var undoStack = [], recent = [];

  function openScan() {
    var m = MODES[mode];
    $('#scan-title').textContent = m.title;
    $('#scan-sub').textContent = m.sub;
    $('#scan-day').textContent = multiDay() ? dayLabel(day) : '';
    $('#scan-day').classList.toggle('hidden', !multiDay());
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

  // A good scan flashes green, then fades back to "Ready for the next tote" so every new scan
  // is a fresh flash. Warnings and errors stay until the next scan.
  var RESULT_HOLD = 1500, resultTimer = null;
  function setResult(kind, o) {
    var r = $('#result');
    clearTimeout(resultTimer);
    r.className = 'result ' + kind; r.textContent = '';
    if (kind === 'idle') { r.textContent = 'Point the camera at a tote’s QR code.'; return; }
    if (kind === 'ok' || kind === 'warn' || kind === 'bad') { void r.offsetWidth; r.classList.add('pop'); }
    if (kind === 'ok') {
      resultTimer = setTimeout(function () {
        r.className = 'result ready';
        var last = r.querySelector('.big'); if (last) last.textContent = 'Last: ' + last.textContent;
        r.insertBefore(el('div', 'readyline', 'Ready for the next tote'), r.firstChild);
      }, RESULT_HOLD);
    }
    r.appendChild(el('div', 'big', o.big));
    var rb = o.id && roster.get(o.id), rsw = rb && orgSwatch(rb.org);
    if (rsw) { var tag = el('div', 'orgtag'); tag.appendChild(rsw); tag.appendChild(el('span', null, rb.org + ': ' + orgColor(rb.org) + ' card')); r.appendChild(tag); }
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
    if (!hasDetails(bag)) { box.appendChild(el('div', 'muted', 'No card details loaded for this tote.')); return; }
    box.appendChild(el('div', 'ag', ageGender(bag)));
    cardLines(bag).forEach(function (l) {
      var r = el('div', 'ln'); r.appendChild(el('span', null, l[0] + ': ')); r.appendChild(el('b', null, l[1] || '—'));
      box.appendChild(r);
    });
  }

  function handleCode(raw, anyDay) {
    var id = normalize(raw);
    if (!id) { beep('bad'); setResult('bad', { big: 'Not a tote code', line: 'This QR code isn’t one of our tote labels.', id: String(raw).slice(0, 60) }); return Promise.resolve(); }
    var bag = roster.get(id);
    if (!bag) { beep('bad'); setResult('bad', { big: 'Not on the tote list', line: 'Set this tote aside and show it to the organizer.', id: id }); return Promise.resolve(); }
    busy = true;
    var m = MODES[mode];
    return store.getStatus(id).then(function (cur) {
      var c = cur ? norm(cur.s) : 0;
      var other = multiDay() && !inDay(bag);
      if (m.to === null) {
        beep('ok');
        setResult('info', { big: STATUS[c], line: bagLine(bag) + (multiDay() ? '  •  ' + dayLabel(dayOfBag(bag)) : '') + (cur && cur.t ? '  •  ' + ago(cur.t) + (cur.by ? ' at ' + cur.by : '') : ''), id: id });
        return;
      }
      if (other && !anyDay) {
        beep('warn');
        setResult('warn', {
          big: 'This tote is for ' + dayLabel(dayOfBag(bag)), line: bagLine(bag) + '. Nothing changed. Set it aside unless the organizer says otherwise.', id: id,
          acts: [['Record it anyway', function () { busy = true; handleCode(id, true); }]]
        });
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
    return store.setStatus(id, to, MODES[mode].title, from).then(function () {
      undoStack.push({ id: id, to: to, from: from });
      if (undoStack.length > 20) undoStack.shift();
      recent.unshift({ id: id, bag: bag, to: to, t: Date.now() });
      recent = recent.slice(0, 8);
      renderRecent();
      var skipped = !forced && to === 3 && from === 0;
      var note = skipped ? '. It was never scanned at the collection table, that’s OK.' : forced ? '. Set back.' : '';
      beep(skipped ? 'warn' : 'ok');
      setResult(skipped ? 'warn' : 'ok', { big: STATUS[to], line: bagLine(bag) + note, id: id });
    });
  }

  function undo() {
    var u = undoStack.pop();
    if (!u) { toast('Nothing to undo.'); return; }
    var bag = roster.get(u.id);
    store.setStatus(u.id, u.from, MODES[mode].title + ' (undo)', u.to).then(function () {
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
      li.appendChild(el('span', 'what', '#' + r.bag.seq + ' ' + r.bag.org));
      li.appendChild(el('span', 'when', clock(r.t)));
      ol.appendChild(li);
    });
  }

  // ---------- live list ----------
  var tiles = new Map(), rows = new Map(), listBuilt = false, filter = { org: '', st: [true, true, true, true], q: '' };
  var listMode = ls('pnn-listmode') === 'details' ? 'details' : 'tiles';

  function buildList() {
    var box = $('#orgs'); box.textContent = ''; tiles.clear();
    fillOrgSelect();
    orgs.forEach(function (o) {
      var sec = el('section', 'org'); sec.dataset.org = o.name;
      var oc = orgColor(o.name);
      if (oc) { sec.classList.add('has-oc'); sec.style.setProperty('--oc', COLOR_HEX[oc]); }
      var head = el('div', 'orghead');
      var h3 = el('h3', null, o.name), sw = orgSwatch(o.name);
      if (sw) { h3.insertBefore(sw, h3.firstChild); h3.appendChild(el('span', 'occ', ' ' + oc + ' card')); }
      head.appendChild(h3);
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

  function fillOrgSelect() {
    var sel = $('#f-org'); sel.textContent = '';
    sel.appendChild(el('option', null, 'All organizations')).value = '';
    orgs.forEach(function (o) {
      if (!inDay(o.bags[0])) return;
      var opt = el('option', null, o.name + ' (' + o.bags.length + ')'); opt.value = o.name; sel.appendChild(opt);
    });
    if (filter.org && !orgs.some(function (o) { return o.name === filter.org && inDay(o.bags[0]); })) filter.org = '';
    sel.value = filter.org;
    var ds = $('#f-day'); ds.textContent = '';
    ds.classList.toggle('hidden', !multiDay());
    days.concat(multiDay() ? [{ id: 'all', label: 'Both days' }] : []).forEach(function (d) {
      var o = el('option', null, d.label); o.value = d.id; ds.appendChild(o);
    });
    ds.value = day;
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
      if (!inDay(o.bags[0])) return;
      var c = [0, 0, 0, 0];
      o.bags.forEach(function (b) { c[statusOf(b.id)]++; });
      for (var i = 0; i < 4; i++) tot[i] += c[i];
      var n = o.bags.length;
      o.cnt.textContent = c[3] + ' of ' + n + ' bagged' + (c[1] ? '  •  ' + c[1] + ' collected' : '');
      for (var j = 0; j < 4; j++) o.mb.children[j].style.width = (100 * c[j] / n) + '%';
    });
    var n = tot[0] + tot[1] + tot[2] + tot[3], all = n || 1;
    for (var k = 0; k < 4; k++) {
      $('#sum' + k + ' b').textContent = tot[k];
      $('#bar' + k).style.width = (100 * tot[k] / all) + '%';
    }
    $('#pct').textContent = Math.round(100 * tot[3] / all) + '% bagged  •  ' + n + ' totes' + (multiDay() ? '  •  ' + dayLabel(day) : '');
    renderStats();
  }

  // ---------- live stats: paces from the scan log, waits from each Collected tote's scan time ----------
  var PACE_MIN = 10, WARN_MIN = 5, LATE_MIN = 10;
  var liveLog = [], unLog = null, logSince = 0;
  function watchLog(on) {
    if (on && !unLog && store && store.watchLog) {
      liveLog = []; logSince = Date.now() - 15 * 60000;
      unLog = store.watchLog(logSince, function (add) {
        liveLog = liveLog.concat(add);
        var cut = Date.now() - 20 * 60000;
        if (liveLog.length > 400) liveLog = liveLog.filter(function (x) { return x.t >= cut; });
        clearTimeout(watchLog._t); watchLog._t = setTimeout(renderStats, 200);
      });
    }
    if (!on && unLog) { unLog(); unLog = null; liveLog = []; }
  }
  function isUndo(x) { return /\(undo\)$/.test(x.by); }
  function isManual(x) { return x.by === 'Live list' || x.by.indexOf('Setup') === 0; }
  function paces(now) {
    var since = now - PACE_MIN * 60000, c = 0, b = 0;
    liveLog.forEach(function (x) {
      if (x.t < since || x.t > now + 60000 || isManual(x)) return;
      var bag = roster.get(x.id); if (!bag || !inDay(bag)) return;
      if (isUndo(x)) { if (x.from === 1 && x.to === 0) c--; if (x.from === 3) b--; return; }
      if (x.from === 0 && x.to === 1) c++;
      if (x.to === 3 && x.from !== 3) b++;
    });
    return { c: Math.max(0, c) / PACE_MIN, b: Math.max(0, b) / PACE_MIN };
  }
  function waiting(now) {
    var list = [];
    roster.forEach(function (bag) {
      if (!inDay(bag)) return;
      var v = statuses.get(bag.id);
      if (v && norm(v.s) === 1) list.push({ bag: bag, min: v.t ? Math.max(0, (now - v.t) / 60000) : 0 });
    });
    return list.sort(function (a, b) { return b.min - a.min; });
  }
  function fmtPace(x) { return (Math.round(x * 10) / 10).toFixed(1); }
  function renderStats() {
    var box = $('#stats'); if (!box || view !== 'list') return;
    var now = Date.now(), p = paces(now), w = waiting(now), left = 0;
    roster.forEach(function (bag) { if (inDay(bag) && statusOf(bag.id) !== 3) left++; });
    var o5 = w.filter(function (x) { return x.min >= WARN_MIN; }).length, o10 = w.filter(function (x) { return x.min >= LATE_MIN; }).length;
    var hasPace = !!(store && store.watchLog);
    $('#st-col').textContent = hasPace ? fmtPace(p.c) + '/min' : '–';
    $('#st-bag').textContent = hasPace ? fmtPace(p.b) + '/min' : '–';
    var d = p.c - p.b, trend = !hasPace || (p.c === 0 && p.b === 0) ? 'No scans in the last 10 min' :
      d > 0.5 ? '▲ Line at QC growing' : d < -0.5 ? '▼ Line at QC shrinking' : '● Keeping pace';
    $('#st-trend').textContent = trend;
    $('#st-trend').className = d > 0.5 && hasPace ? 'up' : '';
    $('#st-wait').textContent = w.length;
    $('#st-waitsub').textContent = o5 ? o5 + ' over 5 min  •  ' + o10 + ' over 10' : 'None over 5 min';
    $('#stat-wait').className = 'stat' + (o10 ? ' late' : o5 ? ' warn' : '');
    if (!left) { $('#st-end').textContent = 'Done'; $('#st-endsub').textContent = 'Every tote bagged'; }
    else if (p.b > 0.05) {
      $('#st-end').textContent = clock(now + left / p.b * 60000);
      $('#st-endsub').textContent = left + ' not bagged yet';
    } else { $('#st-end').textContent = '–'; $('#st-endsub').textContent = left + ' not bagged yet'; }
    renderLongest(w, now);
  }
  function renderLongest(w, now) {
    now = now || Date.now(); w = w || waiting(now);
    var age = {};
    w.forEach(function (x) { age[x.bag.id] = x.min; });
    tiles.forEach(function (t, id) {
      var m = age[id];
      t.classList.toggle('w5', m !== undefined && m >= WARN_MIN && m < LATE_MIN);
      t.classList.toggle('w10', m !== undefined && m >= LATE_MIN);
      var r = rows.get(id);
      if (r) { r.classList.toggle('w5', m !== undefined && m >= WARN_MIN && m < LATE_MIN); r.classList.toggle('w10', m !== undefined && m >= LATE_MIN); }
    });
    var box = $('#longest'), old = w.filter(function (x) { return x.min >= WARN_MIN; }).slice(0, 6);
    box.textContent = '';
    box.classList.toggle('hidden', !old.length);
    if (!old.length) return;
    box.appendChild(el('b', null, 'Collected but not bagged, longest first'));
    old.forEach(function (x) {
      var b = el('button', x.min >= LATE_MIN ? 'late' : 'warn', '#' + x.bag.seq + '  ' + x.bag.org + '  •  ' + Math.floor(x.min) + ' min');
      b.type = 'button'; b.onclick = function () { openBag(x.bag.id); };
      box.appendChild(b);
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
      var orgOk = (!filter.org || filter.org === o.name) && inDay(o.bags[0]);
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
    var bag = roster.get(id), v = statuses.get(id), s = v ? norm(v.s) : 0;
    var d = $('#dlg');
    $('#dlg-title').textContent = '#' + bag.seq + '  ' + bag.org;
    $('#dlg-day').textContent = multiDay() ? dayLabel(dayOfBag(bag)) : '';
    $('#dlg-id').textContent = id;
    $('#dlg-status').textContent = STATUS[s] + (v && v.t ? ', ' + ago(v.t) + (v.by ? ' at ' + v.by : '') : '');
    fillCard($('#dlg-card'), bag);
    var set = $('#dlg-set'); set.textContent = '';
    USED.forEach(function (i) {
      var name = STATUS[i], b = el('button', 's' + i + 'bg', name);
      b.disabled = i === s;
      if (i === s) b.style.opacity = '.4';
      b.onclick = function () {
        store.setStatus(id, i, 'Live list', s).then(function () { closeDlg(); toast('#' + bag.seq + ' set to ' + name + '.'); });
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
    if (changes === null) { statuses.clear(); if (view === 'list') renderList(); if (view === 'setup') renderOrgReset(); return; }
    changes.forEach(function (c) {
      statuses.set(c[0], c[1]);
      var t = tiles.get(c[0]), st = norm(c[1].s);
      if (t) paintTile(t, st, !initial);
      paintRow(c[0], st);
    });
    if (view === 'setup' && !orgArmedNow()) { clearTimeout(onChanges._s); onChanges._s = setTimeout(renderOrgReset, 300); }
    if (view === 'list') {
      clearTimeout(onChanges._t);
      onChanges._t = setTimeout(function () { applyFilter(); renderCounts(); }, 150);
    }
  }

  // Live-list and scan screens keep every tote's status in hand, so a scan answers at once instead of asking the server.
  var unsub = null;
  function ensureSub(on) {
    if (on && !unsub) unsub = store.subscribe(onChanges);
    if (!on && unsub && !isDemo) { unsub(); unsub = null; }
  }

  // ---------- setup ----------
  function linkFor(v, m, d) {
    var p = new URLSearchParams();
    if (eventKey) p.set('k', eventKey);
    if (isDemo && !eventKey) p.set('demo', '1');
    p.set('v', v); if (m) p.set('m', m); if (d) p.set('d', d);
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
      ? 'Demo mode: made-up totes, saved on this device only. Nothing is shared between phones yet.'
      : 'Live mode: scans are shared through Firebase. Roster: ' + roster.size + ' totes in ' + orgs.length + ' organizations.';
    $('#roster-card').classList.toggle('hidden', isDemo);
    $('#qr-card').classList.toggle('hidden', !!window.PNN_PREVIEW);
    $('#export').classList.toggle('hidden', !!window.PNN_PREVIEW);
    renderDaysCard();
    renderOrgReset();
    if (window.PNN_PREVIEW) return;
    $('#sim-card').classList.toggle('hidden', !isDemo);
    var box = $('#qrs'); box.textContent = '';
    var items = [];
    days.forEach(function (d) {
      var pre = multiDay() ? d.label + ': ' : '', dd = multiDay() ? d.id : null;
      items.push([pre + 'Bagging site', 'scan', 'bag', dd], [pre + 'Collection table', 'scan', 'collect', dd], [pre + 'Live list', 'list', null, dd]);
    });
    items.push(['Home', 'home', null, null]);
    loadQrLib().then(function (qrcode) {
      items.forEach(function (it) {
        var url = linkFor(it[1], it[2], it[3]);
        var q = qrcode(0, 'M'); q.addData(url); q.make();
        var f = el('figure'), w = el('div'), img = new Image();
        img.src = q.createDataURL(4, 2); img.alt = it[0];
        w.appendChild(img); f.appendChild(w); f.appendChild(el('figcaption', null, it[0]));
        box.appendChild(f);
      });
    }).catch(function () { box.textContent = 'Couldn’t load the QR maker. Check the connection.'; });
  }

  // Which organization is filled on which day. Saved with the bag list, so every phone follows it.
  function orgArmedNow() { return !!(window.__orgArmed && window.__orgArmed()); }
  function renderOrgReset() {
    var sel = $('#orgreset-org'); if (!sel) return;
    var keep = sel.value; sel.textContent = '';
    var o0 = el('option', null, 'Pick an organization…'); o0.value = ''; sel.appendChild(o0);
    orgs.forEach(function (og) {
      var org = og.name, n = 0, done = 0;
      roster.forEach(function (b, id) { if (b.org === org) { n++; var v = statuses.get(id); if (v && norm(v.s) > 0) done++; } });
      var o = el('option', null, org + ' (' + done + ' of ' + n + ' scanned)'); o.value = org; sel.appendChild(o);
    });
    sel.value = keep;
    if (window.__orgResetLabel) window.__orgResetLabel();
  }
  function renderDaysCard() {
    var card = $('#days-card'), tb = $('#days-table');
    card.classList.toggle('hidden', !multiDay());
    if (!multiDay()) return;
    tb.textContent = '';
    orgs.forEach(function (o) {
      var tr = el('tr'); tr.appendChild(el('td', null, o.name + ' (' + o.bags.length + ')'));
      var tdc = el('td'), cs = el('select'); cs.dataset.color = o.name; cs.setAttribute('aria-label', 'Card color for ' + o.name);
      [''].concat(Object.keys(COLOR_HEX)).forEach(function (c) { var op = el('option', null, c || 'Card color…'); op.value = c; cs.appendChild(op); });
      cs.value = orgColor(o.name); tdc.appendChild(cs); tr.appendChild(tdc);
      var td = el('td'), sel = el('select'); sel.dataset.org = o.name;
      days.forEach(function (d) { var op = el('option', null, d.label); op.value = d.id; sel.appendChild(op); });
      sel.value = dayOfOrg(o.name); td.appendChild(sel); tr.appendChild(td); tb.appendChild(tr);
    });
    var tot = $('#days-totals'); tot.textContent = days.map(function (d) { return d.label + ': ' + dayBags(d.id) + ' totes'; }).join('  •  ');
  }
  function saveDaysCard() {
    var a = {};
    document.querySelectorAll('#days-table select[data-org]').forEach(function (sel) { a[sel.dataset.org] = sel.value; });
    var c = {};
    document.querySelectorAll('#days-table select[data-color]').forEach(function (sel) { if (sel.value) c[sel.dataset.color] = sel.value; });
    var cfg = { days: days, assign: a, colors: c };
    store.saveDays(cfg).then(function () {
      setDays(cfg); chooseDay(day); listBuilt = false; buildHome(); renderDaysCard();
      toast('Event days saved. Other phones pick it up when they reopen the app.');
    }).catch(function (e) { toast('Couldn’t save: ' + (e && e.message || e), 6000); });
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
        if (!confirm('Load ' + rows.length + ' totes in ' + n + ' organizations? Sent: tote ID, number, organization, age, gender, pajama size and book language. Names, rooms, families and preferences stay on this device.')) return;
        return store.uploadRoster(rows).then(function () { toast('Loaded ' + rows.length + ' totes. Reloading…'); setTimeout(function () { location.reload(); }, 1200); });
      }).catch(function (err) { toast(err.message || String(err), 6000); });
      e.target.value = '';
    };
    var armed = 0;
    $('#reset').onclick = function () {
      var b = $('#reset');
      if (Date.now() - armed > 6000) {
        armed = Date.now(); b.textContent = 'Tap again to reset every tote on every phone';
        setTimeout(function () { if (Date.now() - armed >= 6000) b.textContent = 'Set every tote back to Out'; }, 6100);
        return;
      }
      armed = 0; b.textContent = 'Set every tote back to Out';
      store.resetAll().then(function () { toast('All totes are back to Out.'); });
    };
    // Reset one organization (for a recount). Two taps, and the button names the org and count.
    var orgArmed = 0;
    window.__orgArmed = function () { return orgArmed && Date.now() - orgArmed < 6000; };
    function orgResetIds() {
      var org = $('#orgreset-org').value, to = +$('#orgreset-to').value, ids = [], from = {};
      roster.forEach(function (b, id) {
        if (b.org !== org) return;
        var v = statuses.get(id), c = v ? norm(v.s) : 0;
        if (c > to) { ids.push(id); from[id] = c; }
      });
      return { org: org, to: to, ids: ids, from: from };
    }
    function orgResetLabel() {
      var r = orgResetIds(), b = $('#orgreset-go');
      orgArmed = 0;
      b.disabled = !r.org || !r.ids.length;
      b.textContent = !r.org ? 'Pick an organization' : !r.ids.length ? 'Nothing to reset for ' + r.org
        : 'Set ' + r.ids.length + ' ' + r.org + ' totes back to ' + STATUS[r.to];
    }
    $('#orgreset-org').onchange = orgResetLabel;
    $('#orgreset-to').onchange = orgResetLabel;
    window.__orgResetLabel = orgResetLabel;
    $('#orgreset-go').onclick = function () {
      var r = orgResetIds(), b = $('#orgreset-go');
      if (!r.ids.length) { orgResetLabel(); return; }
      if (Date.now() - orgArmed > 6000) {
        orgArmed = Date.now();
        b.textContent = 'Tap again to set ' + r.ids.length + ' ' + r.org + ' totes back to ' + STATUS[r.to] + ' on every phone';
        b.classList.add('armed');
        setTimeout(function () { if (orgArmed && Date.now() - orgArmed >= 6000) { b.classList.remove('armed'); orgResetLabel(); } }, 6100);
        return;
      }
      b.classList.remove('armed'); b.disabled = true; b.textContent = 'Resetting…';
      store.setMany(r.ids, r.to, 'Setup: reset ' + r.org, r.from).then(function () {
        toast(r.ids.length + ' ' + r.org + ' totes are back to ' + STATUS[r.to] + '.', 5000);
      }).catch(function (e) { toast('Reset failed: ' + (e && e.message || e), 6000); })
        .then(function () { $('#orgreset-org').value = ''; orgResetLabel(); });
    };
    $('#export').onclick = function () {
      var lines = ['BagID,Seq,Org,Day,Status,Changed,By'];
      roster.forEach(function (b, id) {
        var v = statuses.get(id);
        lines.push([id, b.seq, '"' + b.org.replace(/"/g, '""') + '"', '"' + dayLabel(dayOfBag(b)) + '"', STATUS[v ? norm(v.s) : 0], v && v.t ? new Date(v.t).toISOString() : '', '"' + (v && v.by || '').replace(/"/g, '""') + '"'].join(','));
      });
      download('pnn-bag-status.csv', lines.join('\n'));
    };
    $('#sim').onchange = function (e) { if (store.simulate) store.simulate(e.target.checked); };
    $('#days-save').onclick = saveDaysCard;
  }

  // ---------- start ----------
  function wire() {
    $('#home-btn').onclick = function () { go('home'); };
    $('#go-home').onclick = function () { go('home'); };
    $('#back').onclick = function () { go('home'); };
    $('#setup-link').onclick = function (e) { e.preventDefault(); go('setup'); };
    $('#undo').onclick = undo;
    var tsel = $('#tone');
    if (tsel) {
      Object.keys(TONES).forEach(function (k) { var o = el('option', null, TONES[k].label); o.value = k; tsel.appendChild(o); });
      tsel.value = toneKey();
      tsel.onchange = function () { ls('pnn-tone', tsel.value); beep('ok'); };
      $('#tone-test').onclick = function () { beep('ok'); };
    }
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
        var allOn = USED.every(function (j) { return filter.st[j]; });
        if (allOn) filter.st = [false, false, false, false];
        filter.st[i] = allOn ? true : !filter.st[i];
        if (!USED.some(function (j) { return filter.st[j]; })) filter.st = [true, true, true, true];
        applyFilter();
      };
    })(i);
    $('#f-org').onchange = function (e) { filter.org = e.target.value; applyFilter(); };
    $('#f-day').onchange = function (e) { chooseDay(e.target.value, true); nav.set('d', day); fillOrgSelect(); applyFilter(); renderCounts(); };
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
    setInterval(function () { if (view === 'list') renderStats(); }, 15000);
  }

  function start() {
    wire();
    var p = params();
    var wantDemo = p.get('demo') === '1' || !CFG.firebase;
    $('#event-name').textContent = CFG.eventName || 'Tote scanner';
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
      setDays(r.days);
      chooseDay(p.get('d') || rememberedDay() || defaultDay());
      if (day === 'all') chooseDay(defaultDay());
      buildHome();
      if (!roster.size && !isDemo) toast('No totes loaded yet. Open Setup to load the tote list.', 6000);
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
