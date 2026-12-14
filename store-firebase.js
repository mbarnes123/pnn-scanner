/* Live store: Cloud Firestore.
   Data layout (everything sits under the event key, which only people with the link know):
     events/{key}/meta/config      { round }              bump the round to start over
     events/{key}/meta/roster      { tsv, count }         "bagId \t seq \t org \t age \t gender \t size \t book" per line, never names
     events/{key}/meta/days        { json }               event days and which organization is filled on which day
     events/{key}/r{round}/s0..s15 { "PNN26-XXXXX": { s, t, ct, by } }   current status, 16 shards
     events/{key}/log/{auto}       { id, from, to, by, round, t, ct }   every scan, for the record
   Scanners read one shard per scan; only live-list screens listen to all 16 shards. */
(function () {
  'use strict';
  var V = '10.14.1', BASE = 'https://www.gstatic.com/firebasejs/' + V + '/';
  var SHARDS = 16;

  function shardOf(id) {
    var h = 0;
    for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return 's' + (h % SHARDS);
  }

  function withTimeout(p, ms) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error('timeout')); }, ms); })]);
  }

  window.PNNFirebaseStore = function (cfg, key, opts) {
    opts = opts || {};
    var F, db, round = 1, pending = 0, pendingCb = function () {}, roundCbs = [];
    var subs = [], unsubShards = null, known = {}, resyncTimer = null;

    function col() { return F.collection(db, 'events', key, 'r' + round); }
    function track(p) {
      pending++; pendingCb(pending);
      return p.then(function (v) { pending--; pendingCb(pending); return v; },
        function (e) { pending--; pendingCb(pending); throw e; });
    }
    function readDoc(ref) {
      // Prefer the server, but never make a volunteer wait on weak wifi.
      return withTimeout(F.getDoc(ref), 2500).catch(function () {
        return F.getDocFromCache(ref).catch(function () { return null; });
      });
    }
    function tval(v) {
      if (!v) return null;
      var t = v.t && v.t.toMillis ? v.t.toMillis() : (v.ct || null);
      return { s: v.s | 0, t: t, by: v.by || '' };
    }

    function listen() {
      if (unsubShards) unsubShards();
      known = {};
      var first = true;
      unsubShards = F.onSnapshot(col(), function (snap) {
        var changes = [];
        snap.docChanges().forEach(function (ch) {
          var data = ch.doc.data({ serverTimestamps: 'estimate' }) || {};
          Object.keys(data).forEach(function (id) {
            var v = tval(data[id]), old = known[id];
            if (!old || old.s !== v.s || old.t !== v.t) { known[id] = v; changes.push([id, v]); }
          });
        });
        var init = first; first = false;
        if (changes.length || init) subs.forEach(function (cb) { cb(changes, init); });
      }, function (err) { console.error(err); if (opts.onError) opts.onError(err); });
      // Safety net: some browsers let the live connection stall without an error. Every 20 seconds, and whenever the
      // screen comes back into view, read the statuses from the server and pass on anything the live feed missed.
      clearInterval(resyncTimer);
      resyncTimer = setInterval(resync, 20000);
    }
    function resync() {
      if (!unsubShards || !F.getDocsFromServer) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      var r = round;
      F.getDocsFromServer(col()).then(function (snap) {
        if (r !== round || !unsubShards) return;
        var changes = [];
        snap.forEach(function (d) {
          var data = d.data({ serverTimestamps: 'estimate' }) || {};
          Object.keys(data).forEach(function (id) {
            var v = tval(data[id]), old = known[id];
            if (!old || old.s !== v.s) { known[id] = v; changes.push([id, v]); }
          });
        });
        if (changes.length) subs.forEach(function (cb) { cb(changes, false); });
      }).catch(function () {});
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () { if (!document.hidden) resync(); });
      window.addEventListener('focus', resync);
      window.addEventListener('online', resync);
    }

    return {
      kind: 'firebase',
      init: function () {
        var load = opts.load || function (name) { return import(BASE + name + '.js'); };
        return Promise.all([load('firebase-app'), load('firebase-firestore'), load('firebase-auth')]).then(function (mods) {
          var App = mods[0], A = mods[2]; F = mods[1];
          var app = opts.appName ? App.initializeApp(cfg, opts.appName) : App.initializeApp(cfg);
          try {
            if (opts.memoryCache) throw new Error('memory');
            db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
          } catch (e) { db = F.getFirestore(app); }
          var auth = A.getAuth(app);
          if (cfg.emulatorHost) {
            F.connectFirestoreEmulator(db, cfg.emulatorHost, cfg.emulatorPort || 8080);
            A.connectAuthEmulator(auth, 'http://' + cfg.emulatorHost + ':' + (cfg.emulatorAuthPort || 9099), { disableWarnings: true });
          }
          return A.signInAnonymously(auth);
        }).then(function () {
          return Promise.all([
            readDoc(F.doc(db, 'events', key, 'meta', 'config')),
            readDoc(F.doc(db, 'events', key, 'meta', 'roster')),
            readDoc(F.doc(db, 'events', key, 'meta', 'days'))
          ]);
        }).then(function (snaps) {
          var c = snaps[0], r = snaps[1];
          round = c && c.exists() ? (c.data().round || 1) : 1;
          // Follow resets made on another device.
          F.onSnapshot(F.doc(db, 'events', key, 'meta', 'config'), function (s) {
            var nr = s.exists() ? (s.data().round || 1) : 1;
            if (nr !== round) {
              round = nr;
              subs.forEach(function (cb) { cb(null); });
              if (subs.length) listen();
              roundCbs.forEach(function (cb) { cb(round); });
            }
          }, function () {});
          var tsv = r && r.exists() ? (r.data().tsv || '') : '';
          var rows = tsv.split('\n').filter(Boolean).map(function (l) {
            var p = l.split('\t');
            return { id: p[0], seq: p[1] || '', org: p[2] || '', age: p[3] || '', gender: p[4] || '', size: p[5] || '', book: p[6] || '' };
          });
          var days = null;
          try { days = snaps[2] && snaps[2].exists() ? JSON.parse(snaps[2].data().json || 'null') : null; } catch (e) { days = null; }
          return { roster: rows, round: round, days: days };
        });
      },
      subscribe: function (cb) {
        subs.push(cb);
        if (!unsubShards) listen();
        else cb(Object.keys(known).map(function (id) { return [id, known[id]]; }), true);
        return function () {
          subs = subs.filter(function (x) { return x !== cb; });
          if (!subs.length && unsubShards) { unsubShards(); unsubShards = null; known = {}; clearInterval(resyncTimer); }
        };
      },
      getStatus: function (id) {
        if (known[id]) return Promise.resolve(known[id]);
        return readDoc(F.doc(db, 'events', key, 'r' + round, shardOf(id))).then(function (s) {
          if (!s || !s.exists()) return null;
          var d = s.data({ serverTimestamps: 'estimate' }) || {};
          return tval(d[id]);
        });
      },
      setStatus: function (id, s, by, from) {
        var now = Date.now(), entry = {};
        entry[id] = { s: s, t: F.serverTimestamp(), ct: now, by: by };
        // Writes are queued on the phone when offline and sent when the connection returns.
        var p1 = track(F.setDoc(F.doc(db, 'events', key, 'r' + round, shardOf(id)), entry, { merge: true }));
        var p2 = track(F.addDoc(F.collection(db, 'events', key, 'log'),
          { id: id, from: from, to: s, by: by, round: round, t: F.serverTimestamp(), ct: now }));
        Promise.all([p1, p2]).catch(function (e) { if (opts.onError) opts.onError(e); });
        return Promise.resolve();
      },
      // Many totes to one status at once (recount of one organization), in batches.
      setMany: function (ids, s, by, fromMap) {
        var now = Date.now(), ops = [];
        var shards = {};
        ids.forEach(function (id) {
          var sh = shardOf(id); shards[sh] = shards[sh] || {};
          shards[sh][id] = { s: s, t: F.serverTimestamp(), ct: now, by: by };
        });
        Object.keys(shards).forEach(function (sh) { ops.push(['set', F.doc(db, 'events', key, 'r' + round, sh), shards[sh]]); });
        ids.forEach(function (id) {
          ops.push(['log', F.doc(F.collection(db, 'events', key, 'log')),
            { id: id, from: (fromMap && fromMap[id]) || 0, to: s, by: by, round: round, t: F.serverTimestamp(), ct: now }]);
        });
        var chain = Promise.resolve();
        for (var i = 0; i < ops.length; i += 400) {
          (function (chunk) {
            chain = chain.then(function () {
              var b = F.writeBatch(db);
              chunk.forEach(function (o) { if (o[0] === 'set') b.set(o[1], o[2], { merge: true }); else b.set(o[1], o[2]); });
              return track(b.commit());
            });
          })(ops.slice(i, i + 400));
        }
        return chain;
      },
      // Live stats: every scan logged since a moment in time, as it arrives.
      watchLog: function (sinceMs, cb) {
        var q = F.query(F.collection(db, 'events', key, 'log'), F.where('t', '>=', F.Timestamp.fromMillis(sinceMs)));
        return F.onSnapshot(q, function (snap) {
          var add = [];
          snap.docChanges().forEach(function (ch) {
            if (ch.type !== 'added') return;
            var x = ch.doc.data({ serverTimestamps: 'estimate' });
            if (x.round !== round) return;
            add.push({ id: x.id, from: x.from, to: x.to, by: x.by || '', t: x.t && x.t.toMillis ? x.t.toMillis() : x.ct });
          });
          if (add.length) cb(add);
        }, function (err) { console.error(err); });
      },
      onPending: function (cb) { pendingCb = cb; cb(pending); },
      onRound: function (cb) { roundCbs.push(cb); },
      uploadRoster: function (rows) {
        var tsv = rows.map(function (r) {
          return [r.id, r.seq, r.org, r.age, r.gender, r.size, r.book].map(function (x) { return String(x || '').replace(/[\t\n\r]/g, ' '); }).join('\t');
        }).join('\n');
        return F.setDoc(F.doc(db, 'events', key, 'meta', 'roster'), { tsv: tsv, count: rows.length, updated: F.serverTimestamp() });
      },
      saveDays: function (cfg) {
        return F.setDoc(F.doc(db, 'events', key, 'meta', 'days'), { json: JSON.stringify(cfg), updated: F.serverTimestamp() });
      },
      resetAll: function () {
        return F.setDoc(F.doc(db, 'events', key, 'meta', 'config'), { round: round + 1, resetAt: F.serverTimestamp() }, { merge: true });
      },
      exportLog: function () {
        return F.getDocs(F.query(F.collection(db, 'events', key, 'log'), F.orderBy('ct'))).then(function (qs) {
          return qs.docs.map(function (d) {
            var x = d.data({ serverTimestamps: 'estimate' });
            return { id: x.id, from: x.from, to: x.to, by: x.by, round: x.round, t: x.t && x.t.toMillis ? x.t.toMillis() : x.ct };
          });
        });
      },
      _shardOf: shardOf
    };
  };
})();
