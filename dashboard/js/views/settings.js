// Settings: idle timeouts, night clock hours and slide speed, kept in localStorage on the frame.
(function () {
  'use strict';
  var KEY = 'family.settings';
  // The family kiosk starts with Photos kept up and the night clock from midnight.
  if (window.FAMILY_LIVE) { App.idle.photosStay = true; App.idle.nightFrom = 0; }
  try { Object.assign(App.idle, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* keep defaults */ }
  function save() {
    var s = App.idle;
    localStorage.setItem(KEY, JSON.stringify({ home: s.home, ambient: s.ambient, photosStay: s.photosStay, nightFrom: s.nightFrom, nightTo: s.nightTo, slide: s.slide }));
  }

  function secs(n) { return n === 0 ? 'Off' : n < 60 ? n + ' s' : n / 60 + ' min'; }
  function hour(h) { return h === 0 ? 'Midnight' : h === 12 ? 'Noon' : h < 12 ? h + ' AM' : (h - 12) + ' PM'; }

  var ROWS = [
    { key: 'home', title: 'Back to Today', sub: 'Other screens return to Today after this long untouched',
      opts: [30, 60, 120, 300, 600, 0], label: secs },
    { key: 'ambient', title: 'Photo frame', sub: 'Full-screen photos (the night clock at night) after this long untouched',
      opts: [60, 120, 300, 600, 1800, 0], label: secs },
    { key: 'photosStay', title: 'Keep Photos open', sub: 'The Photos screen stays up when untouched (until the night clock)',
      opts: [true, false], label: function (v) { return v ? 'On' : 'Off'; } },
    { key: 'nightFrom', title: 'Night clock from', sub: 'Red clock on black. Off keeps the photo frame all night',
      opts: [21, 22, 23, 0, 1, -1], label: function (v) { return v < 0 ? 'Off' : hour(v); } },
    { key: 'nightTo', title: 'Night clock until', sub: 'Back to the photo frame from this hour',
      opts: [5, 6, 7, 8], label: hour },
    { key: 'slide', title: 'Slide interval', sub: 'For every slideshow (default: 12–15 s depending on the screen)',
      opts: [0, 8, 15, 30, 60, 120], label: function (v) { return v ? secs(v) : 'Default'; } }
  ];

  // ---- sync status, from the kiosk's /family/status.json
  var SOURCES = [['photos', 'Photos'], ['calendar', 'Calendar'], ['shopping', 'Shopping'], ['news', 'Hacker News'], ['weather', 'Weather post']];
  var status = null, poll = null;
  function ago(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : Math.floor(s / 3600) + ' h ago';
  }
  function syncHTML() {
    if (!window.FAMILY_LIVE) return '';
    if (!status) return '<div class="set-sync"><div class="set-sync-head"><b>Sync</b><small>Loading…</small></div></div>';
    var now = status.now, src = status.sources || {};
    var head = status.running ? 'Syncing now…' :
      (status.lastRun ? 'Last ' + ago(now - status.lastRun) : '') +
      (status.nextRun > now ? ' · next in ' + Math.max(1, Math.round((status.nextRun - now) / 60000)) + ' min' : '');
    return '<div class="set-sync"><div class="set-sync-head"><b>Sync</b><small>' + head + '</small>' +
      '<button data-sync' + (status.running ? ' disabled' : '') + '>Sync now</button></div>' +
      SOURCES.filter(function (s) { return src[s[0]]; }).map(function (s) {
        var o = src[s[0]], bad = o.error && (!o.ok || o.errorAt > o.ok);
        return '<div class="set-src' + (bad ? ' is-bad' : '') + '"><i></i><b>' + s[1] + '</b>' +
          '<span>' + (bad ? 'Failed ' + ago(now - o.errorAt) + ' · ' + App.esc(o.error) + (o.ok ? ' (last OK ' + ago(now - o.ok) + ')' : '')
            : ago(now - o.ok) + ' · ' + App.esc(o.detail || '')) + '</span></div>';
      }).join('') + '</div>';
  }
  function refresh(el, path) {
    return fetch(path || '/family/status.json', { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (j) { status = j; var box = el.querySelector('.set-sync'); if (box) box.outerHTML = syncHTML(); })
      .catch(function () {});
  }

  function render(el) {
    el.innerHTML = '<div class="set"><header class="set-head"><h1 class="serif">Settings</h1>' +
      '<small>Saved on this frame</small></header><div class="set-list">' + syncHTML() +
      ROWS.map(function (r) {
        return '<div class="set-row"><div class="set-txt"><b>' + r.title + '</b><small>' + r.sub + '</small></div>' +
          '<div class="set-opts">' + r.opts.map(function (v) {
            return '<button data-k="' + r.key + '" data-v="' + v + '" class="' + (App.idle[r.key] === v ? 'is-on' : '') + '">' + r.label(v) + '</button>';
          }).join('') + '</div></div>';
      }).join('') + '</div></div>';
  }

  App.register('settings', {
    show: function (el) {
      render(el);
      if (window.FAMILY_LIVE) {
        refresh(el);
        clearInterval(poll);
        poll = setInterval(function () { refresh(el); }, 3000);
      }
      if (el._wired) return;
      el._wired = true;
      el.addEventListener('click', function (e) {
        if (e.target.closest('button[data-sync]')) { refresh(el, '/family/sync'); return; }
        var b = e.target.closest('button[data-k]');
        if (!b) return;
        var k = b.dataset.k, raw = b.dataset.v;
        App.idle[k] = raw === 'true' ? true : raw === 'false' ? false : +raw;
        save();
        render(el);
        // Running slideshows picked their speed when they started.
        if (k === 'slide') setTimeout(function () { location.reload(); }, 300);
      });
    },
    hide: function () { clearInterval(poll); poll = null; }
  });
})();
