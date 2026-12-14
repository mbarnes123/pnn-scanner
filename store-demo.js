/* Demo store: made-up bags, kept in this browser only.
   Tabs on the same device stay in sync (BroadcastChannel), nothing leaves the device. */
(function () {
  'use strict';

  // Made-up group names with roughly the 2026 sizes. Bag IDs are invented; no child or partner data.
  var ORGS = [['Group A', 75], ['Group B', 40], ['Group C', 30], ['Group D', 75], ['Group E', 53], ['Group F', 38], ['Group G', 320], ['Group H', 46], ['Group I', 15], ['Group J', 24], ['Group K', 230], ['Group L', 105], ['Group M', 60], ['Group N', 160], ['Group O', 28], ['Group P', 69], ['Group Q', 87], ['Group R', 103], ['Group S', 262]];
  // The six codes on the label test sheet, so it can be scanned here.
  var TEST = [
    ['PNN26-TEST1', 'Group A'], ['PNN26-TEST2', 'Group I'], ['PNN26-TEST3', 'Group M'],
    ['PNN26-TEST4', 'Group S'], ['PNN26-TEST5', 'Group G'], ['PNN26-TEST6', 'Group K']
  ];
  var KEY = 'pnn-demo-v1';

  function rng(seed) { return function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }

  // Made-up card details (no names) so the detail view has something to show.
  var AGES = ['Newborn', '6 mos', '1 yr', '2 yrs', '3 yrs', '4 yrs', '5 yrs', '6 yrs', '7 yrs', '8 yrs', '9 yrs', '10 yrs', '11 yrs', '12 yrs', '13 yrs', '14 yrs', '15 yrs', '16 yrs', '17 yrs', 'Adult'];
  var SIZES = ['0-3M', '6-9M', '12M', '2T', '3T', '4T', '5T', 'Kids 6-7 (youth S)', 'Kids 8 (youth M)', 'Kids 8', 'Kids 10-12 (youth L)', 'Kids 10-12 (youth L)', 'Kids 14-16 (youth XL)', 'Adult S', 'Adult S', 'Adult M', 'Adult M', 'Adult L', 'Adult XL', 'Adult L'];
  function details(r, row) {
    var a = Math.floor(r() * AGES.length);
    row.age = AGES[a]; row.size = SIZES[a];
    row.gender = r() < 0.49 ? 'Girl' : r() < 0.97 ? 'Boy' : 'Neutral';
    var b = r(); row.book = b < 0.9 ? 'English' : b < 0.97 ? 'Spanish' : 'Either';
    return row;
  }

  function makeRoster() {
    var r = rng(20261214), A = '23456789ABCDEFGHJKMNPQRSTUVWXYZ', seen = {}, rows = [], seq = 0;
    // Same made-up details as the printed test sheet.
    var TD = [['7 yrs', 'Girl', 'Kids 6-7 (youth S)', 'Spanish'], ['16 yrs', 'Boy', 'Kids 14-16 (youth XL)', 'English'], ['10 mos', 'Boy', '12M', 'English'],
      ['3 yrs', 'Girl', '3T', 'Either'], ['14 yrs', 'Boy', 'Adult M', 'English'], ['5 yrs', 'Girl', '5T', 'English']];
    TEST.forEach(function (t, i) {
      rows.push({ id: t[0], seq: String(++seq), org: t[1], age: TD[i][0], gender: TD[i][1], size: TD[i][2], book: TD[i][3] }); seen[t[0]] = 1;
    });
    ORGS.forEach(function (o) {
      for (var i = 0; i < o[1] - (o[0] === 'Group S' ? 6 : 0); i++) {
        var id;
        do { id = 'PNN26-'; for (var k = 0; k < 5; k++) id += A[Math.floor(r() * A.length)]; } while (seen[id]);
        seen[id] = 1;
        rows.push(details(r, { id: id, seq: String(++seq), org: o[0] }));
      }
    });
    return rows;
  }

  function load() {
    try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.st) return s; } catch (e) {}
    return { st: {}, log: [] };
  }
  function save(state) { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }

  window.PNNDemoStore = function () {
    var state = load(), subs = [], logSubs = [], chan = null, simTimer = null, roster = makeRoster();
    // Made-up groups G, I, O and S stand in for the four organizations filled on the first day.
    var days = { days: [{ id: '2026-12-13', label: 'Sun Dec 13' }, { id: '2026-12-14', label: 'Mon Dec 14' }],
      assign: { 'Group G': '2026-12-13', 'Group I': '2026-12-13', 'Group O': '2026-12-13', 'Group S': '2026-12-13' },
      colors: { 'Group I': 'yellow', 'Group S': 'white', 'Group G': 'gold', 'Group O': 'purple', 'Group A': 'neon pink' } };
    try { var sd = JSON.parse(localStorage.getItem(KEY + '-days') || 'null'); if (sd && sd.days) days = sd; } catch (e) {}
    try { chan = new BroadcastChannel('pnn-demo'); } catch (e) {}

    function emit(changes) { subs.forEach(function (cb) { cb(changes); }); }
    if (chan) chan.onmessage = function (ev) {
      var m = ev.data || {};
      if (m.type === 'set') { state.st[m.id] = m.v; emit([[m.id, m.v]]); }
      if (m.type === 'reset') { state = load(); emit(null); }
    };

    function apply(id, s, by, from) {
      var v = { s: s, t: Date.now(), by: by };
      state.st[id] = v;
      state.log.push({ id: id, from: from, to: s, by: by, t: v.t });
      if (state.log.length > 6000) state.log = state.log.slice(-6000);
      save(state);
      if (chan) chan.postMessage({ type: 'set', id: id, v: v });
      emit([[id, v]]);
      logSubs.forEach(function (cb) { cb([{ id: id, from: from, to: s, by: by, t: v.t }]); });
    }

    return {
      kind: 'demo',
      init: function () { return Promise.resolve({ roster: roster, days: days }); },
      saveDays: function (cfg) { days = cfg; try { localStorage.setItem(KEY + '-days', JSON.stringify(cfg)); } catch (e) {} return Promise.resolve(); },
      subscribe: function (cb) {
        subs.push(cb);
        cb(Object.keys(state.st).map(function (id) { return [id, state.st[id]]; }), true);
        return function () { subs = subs.filter(function (x) { return x !== cb; }); };
      },
      getStatus: function (id) { return Promise.resolve(state.st[id] || null); },
      setStatus: function (id, s, by, from) { apply(id, s, by, from); return Promise.resolve(); },
      setMany: function (ids, s, by, fromMap) { ids.forEach(function (id) { apply(id, s, by, fromMap && fromMap[id]); }); return Promise.resolve(); },
      onPending: function () {},
      onRound: function () {},
      uploadRoster: function () { return Promise.reject(new Error('The demo uses made-up bags only.')); },
      resetAll: function () {
        state = { st: {}, log: [] }; save(state);
        if (chan) chan.postMessage({ type: 'reset' });
        emit(null); return Promise.resolve();
      },
      exportLog: function () { return Promise.resolve(state.log.slice()); },
      watchLog: function (sinceMs, cb) {
        logSubs.push(cb);
        cb(state.log.filter(function (x) { return x.t >= sinceMs; }));
        return function () { logSubs = logSubs.filter(function (x) { return x !== cb; }); };
      },
      // Demo only: moves random bags along so the live list has something to show.
      simulate: function (on, speedMs) {
        clearInterval(simTimer); simTimer = null;
        if (!on) return;
        simTimer = setInterval(function () {
          for (var n = 0; n < 3; n++) {
            var b = roster[Math.floor(Math.random() * roster.length)];
            var cur = (state.st[b.id] || { s: 0 }).s;
            if (cur < 3) apply(b.id, cur === 0 ? 1 : 3, 'Simulator', cur);
          }
        }, speedMs || 400);
      }
    };
  };
})();
