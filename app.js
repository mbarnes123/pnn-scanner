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
    if (v === 'list') partyQuiet();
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
     ['?', 'Look up a tote', 'Scan to see where it is', function () { go('scan', { m: 'look' }); }],
     ['★', 'Tote Checker game', 'Spot the mistakes in a tote', function () { location.href = 'game.html'; }]].forEach(function (x) {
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
      partyCheck(o, c[3], n);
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

  // ---------- celebrations: when every tote in a group turns green, the live list throws an 8-bit party ----------
  var party = { on: ls('pnn-party') !== 'off', done: {}, quietUntil: Date.now() + 5000, queue: [], busy: false, raf: 0, timer: 0, testN: 0, lastPop: 0 };
  var CHEERS = ['Amazing teamwork!', 'Keep it going!', 'On to the next group!', 'Great job, everyone!',
    'So many cozy nights!', 'You all are crushing it!', 'Look at all that green!', 'High fives all around!'];
  function partyQuiet(ms) { party.quietUntil = Math.max(party.quietUntil, Date.now() + (ms || 4000)); }
  function partyCheck(o, bagged, n) {
    if (o.name === 'Test sheet' || !n) return;
    var full = bagged === n, was = party.done[o.name];
    party.done[o.name] = full;
    if (full && was === false && Date.now() > party.quietUntil && party.on && view === 'list') celebrate(o);
  }
  function dayTally() {
    var done = 0, total = 0;
    orgs.forEach(function (o) {
      if (o.name === 'Test sheet' || !inDay(o.bags[0])) return;
      total++;
      if (o.bags.every(function (b) { return statusOf(b.id) === 3; })) done++;
    });
    return { done: done, total: total };
  }
  function celebrate(o, test) {
    party.queue.push({ o: o, test: !!test });
    if (!party.busy) nextParty();
  }

  // Eight looks, handed out to the day's groups in collection order.
  var STYLES = [
    { id: 'fireworks', banner: 'Level clear!', song: 'clear' },
    { id: 'coins', banner: 'Bonus stage!', song: 'coin' },
    { id: 'rockets', banner: 'Mission complete!', song: 'power' },
    { id: 'warp', banner: 'Warp speed!', song: 'power' },
    { id: 'rainbow', banner: 'Perfect!', song: 'fanfare' },
    { id: 'blocks', banner: 'Combo!', song: 'clear' },
    { id: 'trophy', banner: 'Trophy unlocked!', song: 'fanfare' },
    { id: 'hearts', banner: 'So much love!', song: 'coin' }
  ];
  function nextParty() {
    var job = party.queue.shift();
    if (!job) { party.busy = false; return; }
    party.busy = true;
    var o = job.o, tally = dayTally(), all = !job.test && tally.total && tally.done === tally.total;
    var idx = job.test ? party.testN++ % STYLES.length : Math.max(0, dayOrgs(day).indexOf(o.name)) % STYLES.length;
    var st = STYLES[idx], cheerLine = CHEERS[Math.floor(Math.random() * CHEERS.length)];
    var tallyLine = job.test ? 'Test celebration ' + (idx + 1) + ' of ' + STYLES.length : tally.done + ' of ' + tally.total + ' groups done';
    $('#party-title').textContent = all ? 'Every tote is bagged!' : o.name + ' is all green!';
    $('#party-sub').textContent = all ? 'All ' + tally.total + ' groups are done. Thank you, everyone!' : o.bags.length + ' totes bagged. ' + cheerLine;
    $('#party-tally').textContent = tallyLine;
    var oc = orgColor(o.name);
    var lines = all ? [
      { t: 'You win!', sc: 3, cyc: true },
      { t: 'Every tote is bagged!', sc: 2, col: PAL.g },
      { t: 'All ' + tally.total + ' groups done', sc: 1, col: PAL.w },
      { t: 'Thank you, everyone!', sc: 1, col: PAL.y }
    ] : [
      { t: st.banner, sc: 1, col: PAL.y, blink: true },
      { t: o.name, sc: 3, cyc: true, wrap: true },
      { t: 'is all green!', sc: 2, col: PAL.g },
      { t: o.bags.length + ' totes bagged', sc: 1, col: PAL.w },
      { t: cheerLine, sc: 1, col: PAL.c },
      { t: tallyLine, sc: 1, col: PAL.l }
    ];
    $('#party').classList.remove('hidden');
    var ms = 15000; // closes by itself after 15 seconds, or sooner on a tap
    runPixel(all ? 'finale' : st.id, lines, oc ? COLOR_HEX[oc] : null, ms);
    if (party.on) chip(all ? 'finale' : st.song);
    clearTimeout(party.timer);
    party.timer = setTimeout(endParty, ms);
  }
  function endParty() {
    clearTimeout(party.timer);
    cancelAnimationFrame(party.raf);
    var c = $('#party-canvas'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
    $('#party').classList.add('hidden');
    setTimeout(nextParty, 400);
  }

  // ----- pixel art -----
  var FONT = {"A":"ehhvhhh","B":"uhhuhhu","C":"ehggghe","D":"uhhhhhu","E":"vgguggv","F":"vgguggg","G":"ehgnhhf","H":"hhhvhhh","I":"e44444e","J":"72222ic","K":"hikokih","L":"ggggggv","M":"hrllhhh","N":"hhpljhh","O":"ehhhhhe","P":"uhhuggg","Q":"ehhhlid","R":"uhhukih","S":"fgge11u","T":"v444444","U":"hhhhhhe","V":"hhhhha4","W":"hhhllla","X":"hha4ahh","Y":"hha4444","Z":"v1248gv","0":"ehjlphe","1":"4c4444e","2":"eh1248v","3":"v2421he","4":"26aiv22","5":"vgu11he","6":"68guhhe","7":"v124888","8":"ehhehhe","9":"ehhf12c","!":"4444404",".":"00000cc",",":"0000c48","'":"4480000","-":"000v000","&":"cik8lid","/":"122488g",":":"0cc0cc0","?":"eh12404","#":"aavavaa","+":"044v440","(":"2488842",")":"8422248"," ":"0000000"}; // 5x7 letters, one base-32 digit per row
  var PAL = { k: '#000000', w: '#fcfcfc', l: '#bcbcbc', d: '#7c7c7c', r: '#f83800', o: '#fca044', y: '#f8b800', c: '#fce0a8',
    g: '#58d854', G: '#00a800', b: '#3cbcfc', B: '#0058f8', p: '#d800cc', m: '#f878f8', u: '#ac7c00', x: '#503000', h: '#e40058' };
  var BRIGHT = [PAL.r, PAL.o, PAL.y, PAL.g, PAL.b, PAL.m, PAL.w];
  var SPR = {
    coin: ['..OOOO..', '.OYYYYO.', 'OYWYYYYO', 'OYWYOYYO', 'OYWYOYYO', 'OYYYOYYO', '.OYYYYO.', '..OOOO..'],
    heart: ['.RR.RR.', 'RWRRRRR', 'RRRRRRR', '.RRRRR.', '..RRR..', '...R...'],
    cloud: ['...WWW....', '.WWWWWWW..', 'WWWWWWWWWW', '.WWWWWWWW.'],
    trophy: ['..YYYYYYYYYY..', 'YYYWYYYYYYYYYY', 'Y.YWYYYYYYYY.Y', 'Y.YWYYYYYYYY.Y', '.YYWYYYYYYYYY.', '..YYYYYYYYYY..',
      '...YYYYYYYY...', '.....YYYY.....', '......YY......', '......YY......', '.....OOOO.....', '....OOOOOO....',
      '...BBBBBBBB...', '...BBBBBBBB...']
  };
  var SPC = { Y: PAL.y, W: PAL.w, O: PAL.u, B: PAL.x, R: PAL.h };
  function spr(g, rows, x, y, sc) {
    for (var r = 0; r < rows.length; r++) for (var c = 0; c < rows[r].length; c++) {
      var k = rows[r][c]; if (k === '.') continue;
      g.fillStyle = SPC[k]; g.fillRect(x + c * sc, y + r * sc, sc, sc);
    }
  }
  function clean(s) { return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[‘’]/g, "'").toUpperCase(); }
  function tw(s, sc) { return s.length ? (s.length * 6 - 1) * sc : 0; }
  function ptext(g, s, x, y, sc, col, wave) {
    g.fillStyle = col;
    for (var i = 0; i < s.length; i++) {
      var gl = FONT[s[i]] || FONT['?'], dy = wave ? Math.round(Math.sin(wave + i * 0.55) * sc) : 0;
      for (var r = 0; r < 7; r++) {
        var bits = parseInt(gl[r], 32);
        for (var c = 0; c < 5; c++) if (bits & (16 >> c)) g.fillRect(x + (i * 6 + c) * sc, y + dy + r * sc, sc, sc);
      }
    }
  }
  function fitLines(lines, maxW) {
    var out = [];
    lines.forEach(function (L) {
      var t = clean(L.t), sc = L.sc, min = L.wrap ? Math.max(1, L.sc - 1) : 1;
      while (sc > min && tw(t, sc) > maxW) sc--;
      while (sc > 1 && !L.wrap && tw(t, sc) > maxW) sc--;
      if (tw(t, sc) <= maxW) { out.push(Object.assign({}, L, { t: t, sc: sc })); return; }
      var cur = '';
      t.split(' ').forEach(function (wd) {
        var nx = cur ? cur + ' ' + wd : wd;
        if (tw(nx, sc) > maxW && cur) { out.push(Object.assign({}, L, { t: cur, sc: sc })); cur = wd; } else cur = nx;
      });
      if (cur) out.push(Object.assign({}, L, { t: cur, sc: sc }));
    });
    return out;
  }

  function runPixel(style, lines, ocHex, ms) {
    var c = $('#party-canvas'), W = window.innerWidth || 800, H = window.innerHeight || 600;
    var ps = Math.max(2, Math.round(Math.min(W, H) / 170)), cw = Math.ceil(W / ps), ch = Math.ceil(H / ps);
    c.width = cw; c.height = ch; c.style.width = W + 'px'; c.style.height = H + 'px';
    var g = c.getContext('2d'); g.imageSmoothingEnabled = false;
    var cols = BRIGHT.slice(); if (ocHex) cols.unshift(ocHex, ocHex);
    var pick = function () { return cols[Math.floor(Math.random() * cols.length)]; };
    var L = fitLines(lines, cw - 16), boxW = 0, boxH = 10;
    L.forEach(function (l) { boxW = Math.max(boxW, tw(l.t, l.sc)); boxH += 7 * l.sc + 3 + (l.cyc ? 2 * l.sc : 0); });
    boxW += 14;
    var bx = Math.floor((cw - boxW) / 2), by = Math.floor((ch - boxH) / 2);
    if (style === 'trophy') by = Math.min(ch - boxH - 2, by + Math.floor(ch * 0.12));
    var fx = style === 'finale'
      ? [makeFx('warp', cw, ch, pick, by, ms, true), makeFx('fireworks', cw, ch, pick, by, ms, false), makeFx('coins', cw, ch, pick, by, ms, false)]
      : [makeFx(style, cw, ch, pick, by, ms, true)];
    var t0 = performance.now(), last = t0, border = ocHex || PAL.B;
    function frame(now) {
      var el = now - t0, dt = Math.min(3, (now - last) / 16.7); last = now;
      fx.forEach(function (f) { f(g, el, dt); });
      var drop = el < 450 ? Math.round(-(by + boxH) * Math.pow(1 - el / 450, 2)) : 0, y0 = by + drop;
      g.fillStyle = PAL.w; g.fillRect(bx - 2, y0 - 2, boxW + 4, boxH + 4);
      g.fillStyle = border; g.fillRect(bx - 1, y0 - 1, boxW + 2, boxH + 2);
      g.fillStyle = PAL.k; g.fillRect(bx, y0, boxW, boxH);
      var y = y0 + 5;
      L.forEach(function (l, i) {
        var col = l.cyc ? BRIGHT[Math.floor(el / 110) % (BRIGHT.length - 1)] : l.col;
        if (l.cyc) y += l.sc;
        if (!l.blink || Math.floor(el / 380) % 2 === 0) ptext(g, l.t, Math.floor((cw - tw(l.t, l.sc)) / 2), y, l.sc, col, l.cyc ? el / 170 : 0);
        y += 7 * l.sc + 3 + (l.cyc ? l.sc : 0);
      });
      if (Math.floor(el / 600) % 2 === 0) { var tp = 'TAP TO CLOSE'; ptext(g, tp, Math.floor((cw - tw(tp, 1)) / 2), ch - 9, 1, PAL.w); }
      if (el < ms) party.raf = requestAnimationFrame(frame);
    }
    cancelAnimationFrame(party.raf);
    party.raf = requestAnimationFrame(frame);
  }

  // One background-and-effect painter per style. Each returns draw(g, elapsedMs, dt).
  function makeFx(style, cw, ch, pick, boxTop, ms, bg) {
    var R = Math.random, parts = [], i, next = 0, stop = ms - 1600;
    var stars = []; for (i = 0; i < Math.round(cw * ch / 260); i++) stars.push({ x: Math.floor(R() * cw), y: Math.floor(R() * ch), t: Math.floor(R() * 4) });
    function starfield(g, el, base) {
      g.fillStyle = base; g.fillRect(0, 0, cw, ch);
      stars.forEach(function (s) { g.fillStyle = (Math.floor(el / 280) + s.t) % 4 ? PAL.w : PAL.d; g.fillRect(s.x, s.y, 1, 1); });
    }
    function burst(x, y, n, sp, sz) {
      var col = pick();
      for (var k = 0; k < n; k++) {
        var a = k / n * 6.283 + R() * 0.2, s = sp * (0.5 + R() * 0.7);
        parts.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, c: R() < 0.2 ? PAL.w : col, sz: sz || 1 });
      }
      pop();
    }
    function stepParts(g, dt, grav) {
      for (var k = parts.length - 1; k >= 0; k--) {
        var p = parts[k];
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += (grav || 0.025) * dt; p.vx *= 0.99; p.life -= 0.011 * dt;
        if (p.life <= 0) { parts.splice(k, 1); continue; }
        if (p.life < 0.3 && Math.floor(p.life * 60) % 2) continue;
        g.fillStyle = p.c; g.fillRect(Math.round(p.x), Math.round(p.y), p.sz, p.sz);
      }
    }
    if (style === 'fireworks') return function (g, el, dt) {
      if (bg) starfield(g, el, '#000028');
      if (el > next && el < stop) { burst(cw * (0.15 + R() * 0.7), ch * (0.1 + R() * 0.35), 44, 1.3, 1); next = el + 380 + R() * 420; }
      stepParts(g, dt);
    };
    if (style === 'coins') {
      var coins = [], clouds = [];
      for (i = 0; i < Math.round(cw / 6); i++) coins.push({ x: R() * cw, y: -10 - R() * ch, vy: 0.5 + R() * 0.7, ph: R() * 6 });
      for (i = 0; i < 5; i++) clouds.push({ x: R() * cw, y: 4 + R() * ch * 0.4, s: 0.05 + R() * 0.08 });
      return function (g, el, dt) {
        if (bg) {
          g.fillStyle = '#5c94fc'; g.fillRect(0, 0, cw, ch);
          clouds.forEach(function (cl) { spr(g, SPR.cloud, Math.round((cl.x + el * cl.s / 16) % (cw + 12)) - 12, Math.round(cl.y), 1); });
          g.fillStyle = PAL.G; g.fillRect(0, ch - 5, cw, 5); g.fillStyle = PAL.g; g.fillRect(0, ch - 5, cw, 1);
        }
        coins.forEach(function (k) {
          k.y += k.vy * dt;
          if (k.y > ch && el < stop) { k.y = -10; k.x = R() * cw; }
          var f = Math.abs(Math.cos(el / 160 + k.ph)), dw = Math.max(1, Math.round(8 * f)), x0 = Math.round(k.x + (8 - dw) / 2), y0 = Math.round(k.y);
          for (var d = 0; d < dw; d++) {
            var sc2 = Math.floor(d * 8 / dw);
            for (var r = 0; r < 8; r++) { var ch2 = SPR.coin[r][sc2]; if (ch2 === '.') continue; g.fillStyle = SPC[ch2]; g.fillRect(x0 + d, y0 + r, 1, 1); }
          }
        });
      };
    }
    if (style === 'rockets') {
      var rockets = [];
      return function (g, el, dt) {
        if (bg) starfield(g, el, '#200040');
        if (el > next && el < stop) { rockets.push({ x: Math.round(cw * (0.1 + R() * 0.8)), y: ch, vy: -(1.4 + R() * 0.8), top: ch * (0.08 + R() * 0.3) }); next = el + 450 + R() * 400; }
        for (var k = rockets.length - 1; k >= 0; k--) {
          var q = rockets[k]; q.y += q.vy * dt;
          if (q.y <= q.top) { burst(q.x, q.y, 36, 1.1, 2); rockets.splice(k, 1); continue; }
          var yy = Math.round(q.y);
          g.fillStyle = PAL.r; g.fillRect(q.x, yy, 2, 1);
          g.fillStyle = PAL.w; g.fillRect(q.x, yy + 1, 2, 4);
          g.fillStyle = Math.floor(el / 60) % 2 ? PAL.y : PAL.o; g.fillRect(q.x, yy + 5, 2, 2 + Math.floor(el / 60) % 2);
        }
        stepParts(g, dt, 0.02);
      };
    }
    if (style === 'warp') {
      var cx = cw / 2, cy = ch / 2, ws = [];
      for (i = 0; i < 150; i++) ws.push({ a: R() * 6.283, d: R() * cw * 0.5, sp: 0.2 + R() * 0.5, c: R() < 0.75 ? PAL.w : pick() });
      return function (g, el, dt) {
        if (bg) { g.fillStyle = PAL.k; g.fillRect(0, 0, cw, ch); }
        ws.forEach(function (s) {
          s.d += s.sp * dt * (1 + s.d * 0.04);
          if (s.d > cw * 0.75) { s.d = 1 + R() * 4; s.a = R() * 6.283; }
          var n = Math.max(1, Math.min(6, Math.round(s.d / 12)));
          for (var k = 0; k < n; k++) {
            var dd = s.d - k * 1.2;
            g.fillStyle = k ? PAL.d : s.c; g.fillRect(Math.round(cx + Math.cos(s.a) * dd), Math.round(cy + Math.sin(s.a) * dd), 1, 1);
          }
        });
      };
    }
    if (style === 'rainbow') {
      var RB = [PAL.r, PAL.o, PAL.y, PAL.g, PAL.b, PAL.p], bw = 4;
      return function (g, el) {
        var off = Math.floor(el / 45);
        for (var y = 0; y < ch; y++) for (var x = -((off + y) % (bw * 6)); x < cw; x += bw) {
          g.fillStyle = RB[Math.floor((x + off + y + bw * 600) / bw) % 6]; g.fillRect(x, y, bw, 1);
        }
        if (el > next && el < stop) { burst(cw * R(), ch * R(), 16, 0.8, 1); next = el + 250; }
        stepParts(g, 1, 0);
      };
    }
    if (style === 'blocks') {
      var nc = Math.floor(cw / 3), heights = [], piles = [], falling = [], cap = Math.floor(ch * 0.35 / 3);
      for (i = 0; i < nc; i++) { heights.push(0); piles.push([]); }
      return function (g, el, dt) {
        g.fillStyle = '#101018'; g.fillRect(0, 0, cw, ch);
        g.fillStyle = '#1c1c2c'; for (var gx = 0; gx < cw; gx += 3) g.fillRect(gx, 0, 1, ch);
        if (el < stop) for (var s = 0; s < 2; s++) { var col = Math.floor(R() * nc); if (heights[col] < cap) falling.push({ c: col, y: -3, col: pick() }); }
        for (var k = falling.length - 1; k >= 0; k--) {
          var b = falling[k]; b.y += 1.6 * dt;
          var floor = ch - (heights[b.c] + 1) * 3;
          if (b.y >= floor) { piles[b.c].push(b.col); heights[b.c]++; falling.splice(k, 1); continue; }
          g.fillStyle = b.col; g.fillRect(b.c * 3, Math.round(b.y), 3, 3);
        }
        piles.forEach(function (p, cI) { p.forEach(function (col, h) { g.fillStyle = col; g.fillRect(cI * 3, ch - (h + 1) * 3, 3, 3); g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(cI * 3 + 2, ch - (h + 1) * 3, 1, 3); }); });
      };
    }
    if (style === 'trophy') {
      var tsc = Math.max(1, Math.min(4, Math.floor((boxTop - 8) / 15))), sparks = [];
      return function (g, el, dt) {
        var off = Math.floor(el / 60) % 16;
        for (var y = -16; y < ch; y += 8) for (var x = -16; x < cw; x += 8) {
          g.fillStyle = ((x + y) / 8) % 2 ? '#2c0070' : '#3c1090'; g.fillRect(x + off, y + off, 8, 8);
        }
        var tx = Math.round((cw - 14 * tsc) / 2), ty = Math.round(boxTop - 14 * tsc - 6 + Math.sin(el / 220) * 2 * tsc);
        if (ty > -14 * tsc) spr(g, SPR.trophy, tx, ty, tsc);
        if (R() < 0.35 * dt) sparks.push({ x: tx + R() * 14 * tsc + (R() - 0.5) * 30, y: Math.max(1, ty) + R() * 14 * tsc, l: 1 });
        for (var k = sparks.length - 1; k >= 0; k--) {
          var s = sparks[k]; s.l -= 0.03 * dt; if (s.l <= 0) { sparks.splice(k, 1); continue; }
          var r = s.l > 0.5 ? 2 : 1, sx = Math.round(s.x), sy = Math.round(s.y);
          g.fillStyle = PAL.w; g.fillRect(sx - r, sy, 2 * r + 1, 1); g.fillRect(sx, sy - r, 1, 2 * r + 1);
        }
        if (el > next && el < stop) { burst(cw * (0.1 + R() * 0.8), ch * (0.1 + R() * 0.3), 24, 0.9, 1); next = el + 700; }
        stepParts(g, dt);
      };
    }
    // hearts
    var hearts = [];
    for (i = 0; i < Math.round(cw / 4); i++) hearts.push({ x: R() * cw, y: R() * ch * 1.3, vy: 0.35 + R() * 0.5, ph: R() * 6, s: R() < 0.4 ? 3 : 2 });
    return function (g, el, dt) {
      g.fillStyle = '#fcc4fc'; g.fillRect(0, 0, cw, ch);
      hearts.forEach(function (h) {
        h.y -= h.vy * dt;
        if (h.y < -14 && el < stop) { h.y = ch + 4; h.x = R() * cw; }
        spr(g, SPR.heart, Math.round(h.x + Math.sin(el / 400 + h.ph) * 4), Math.round(h.y), h.s);
      });
    };
  }

  // ----- chiptune sounds, made on the fly (no sound files) -----
  var SONGS = {
    clear: [[67, .08], [72, .08], [76, .08], [79, .08], [84, .08], [88, .08], [91, .3], [0, .06], [88, .1], [91, .5]],
    coin: [[81, .06], [88, .06], [93, .25], [0, .12], [81, .06], [88, .06], [93, .25], [0, .12], [76, .08], [79, .08], [84, .08], [88, .45]],
    power: [[60, .045], [62, .045], [64, .045], [65, .045], [67, .045], [69, .045], [71, .045], [72, .045], [74, .045], [76, .045], [77, .045], [79, .045], [81, .045], [83, .045], [84, .12], [0, .05], [84, .5]],
    fanfare: [[72, .12], [76, .12], [79, .12], [0, .1], [79, .1], [81, .1], [83, .1], [84, .6]]
  };
  SONGS.finale = SONGS.fanfare.concat([[0, .15]], SONGS.clear);
  function chip(name) {
    try {
      var a = audio(), t = a.currentTime + 0.05;
      SONGS[name].forEach(function (n) {
        if (n[0]) {
          [[n[0], 'square', 0.16], [n[0] - 12, 'triangle', 0.22]].forEach(function (v) {
            var o = a.createOscillator(), gn = a.createGain();
            o.type = v[1]; o.frequency.setValueAtTime(440 * Math.pow(2, (v[0] - 69) / 12), t);
            gn.gain.setValueAtTime(v[2], t); gn.gain.setValueAtTime(v[2], t + n[1] * 0.8); gn.gain.linearRampToValueAtTime(0.0001, t + n[1]);
            o.connect(gn); gn.connect(comp); o.start(t); o.stop(t + n[1] + 0.02);
          });
        }
        t += n[1];
      });
    } catch (e) {}
  }
  var noiseBuf = null;
  function pop() {
    if (!party.on || Date.now() - party.lastPop < 180) return;
    party.lastPop = Date.now();
    try {
      var a = audio();
      if (!noiseBuf) {
        var len = Math.floor(a.sampleRate * 0.35); noiseBuf = a.createBuffer(1, len, a.sampleRate);
        var d = noiseBuf.getChannelData(0), v = 0;
        for (var i = 0; i < len; i++) { if (i % 6 === 0) v = Math.random() * 2 - 1; d[i] = v * Math.pow(1 - i / len, 2); }
      }
      var src = a.createBufferSource(), lp = a.createBiquadFilter(), gn = a.createGain();
      src.buffer = noiseBuf; lp.type = 'lowpass'; lp.frequency.value = 1400 + Math.random() * 1200; gn.gain.value = 0.5;
      src.connect(lp); lp.connect(gn); gn.connect(comp); src.start();
    } catch (e) {}
  }
  function renderPartyBtn() {
    $('#f-party').textContent = party.on ? 'Celebrations: on' : 'Celebrations: off';
    $('#f-party').classList.toggle('on', party.on);
  }

  // ---------- live stats: paces from the scan log, waits from each Collected tote's scan time ----------
  var PACE_MIN = 5, WARN_MIN = 5, LATE_MIN = 10;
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
    var d = p.c - p.b, trend = !hasPace || (p.c === 0 && p.b === 0) ? 'No scans in the last 5 min' :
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
    if (initial || changes === null) partyQuiet();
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
    $('#f-party').onclick = function () { party.on = !party.on; ls('pnn-party', party.on ? 'on' : 'off'); renderPartyBtn(); if (party.on) unlockAudio(); };
    $('#f-party-test').onclick = function () {
      unlockAudio();
      var o = orgs.filter(function (x) { return x.name !== 'Test sheet' && inDay(x.bags[0]); })[0] || orgs[0];
      if (o) celebrate(o, true);
    };
    $('#party').onclick = endParty;
    renderPartyBtn();
    $('#f-day').onchange = function (e) { partyQuiet(); chooseDay(e.target.value, true); nav.set('d', day); fillOrgSelect(); applyFilter(); renderCounts(); };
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
