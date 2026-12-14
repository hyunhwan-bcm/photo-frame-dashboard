// Real family data from the kiosk's FamilySync (iCloud shared album + published calendar),
// served by the APK at /family/. Replaces the mock photos and events when available; when the
// page runs anywhere else (dev server, hosted demo) the requests fail and the mock data stays.
import ICAL from 'ical.js';

(function () {
  'use strict';
  var D = window.DATA;
  var PAST_DAYS = 60, FUTURE_DAYS = 400;

  function localDay(d) {
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  function fetchOk(url, kind) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(url + ' ' + r.status);
      return r[kind]();
    });
  }

  function loadPhotos() {
    return fetchOk('/family/photos.json', 'json').then(function (list) {
      if (!list || !list.length) return;
      D.photos = list.map(function (p) {
        var d = p.date ? new Date(p.date) : new Date();
        var day = localDay(d);
        return {
          src: '/family/photo/' + p.file,
          video: p.video ? '/family/photo/' + p.video : undefined,
          o: p.h > p.w ? 'p' : 'l',
          date: day,
          place: p.caption || (p.from || '').split(' ')[0],
          from: 'family',
          tag: day
        };
      });
      console.log('family: ' + D.photos.length + ' photos');
    });
  }

  function toEvent(id, title, loc, notes, start, end, allDay) {
    return {
      id: id, title: title || '(제목 없음)', people: D.ALL.slice(),
      start: start, end: end, allDay: allDay,
      loc: loc || undefined, notes: notes || undefined
    };
  }

  function loadCalendar() {
    return fetchOk('/family/calendar.ics', 'text').then(function (text) {
      var comp = new ICAL.Component(ICAL.parse(text));
      comp.getAllSubcomponents('vtimezone').forEach(function (tz) {
        ICAL.TimezoneService.register(tz);
      });
      var from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - PAST_DAYS);
      var to = new Date(from); to.setDate(to.getDate() + PAST_DAYS + FUTURE_DAYS);
      var out = [], n = 0;
      var vevents = comp.getAllSubcomponents('vevent');
      // Modified occurrences (RECURRENCE-ID) are applied through their parent event.
      var parents = {}, exceptions = [];
      vevents.forEach(function (v) {
        var e = new ICAL.Event(v);
        if (e.isRecurrenceException()) exceptions.push(e); else parents[e.uid] = e;
      });
      exceptions.forEach(function (e) { if (parents[e.uid]) parents[e.uid].relateException(e); });

      Object.keys(parents).forEach(function (uid) {
        var e = parents[uid];
        function push(start, end, title, loc, notes) {
          var s = start.toJSDate(), x = end ? end.toJSDate() : new Date(s.getTime() + (start.isDate ? 86400000 : 3600000));
          if (x < from || s > to) return;
          out.push(toEvent('f' + (++n), title, loc, notes, s, x, start.isDate));
        }
        if (!e.isRecurring()) {
          push(e.startDate, e.endDate, e.summary, e.location, e.description);
          return;
        }
        var it = e.iterator(), next, guard = 0;
        while ((next = it.next()) && guard++ < 2000) {
          if (next.toJSDate() > to) break;
          var o = e.getOccurrenceDetails(next);
          push(o.startDate, o.endDate, o.item.summary, o.item.location, o.item.description);
        }
      });
      out.sort(function (a, b) { return a.start - b.start; });
      // One shared lane until each family member gets their own calendar.
      D.people = [{ id: 'home', name: '우리 가족', color: '#2D5BFF', rgb: '45 91 255', ink: '#FFFFFF', home: true, status: 'Home' }];
      D.ALL = ['home'];
      out.forEach(function (e) { e.people = ['home']; });
      D.events = out;
      D.busyExtras = [];
      console.log('family: ' + out.length + ' events');
    });
  }

  // Shopping list from a shared iCloud note: each heading becomes a store tab, read-only here.
  // Items checked off on the frame (not in the note) are remembered on this frame only.
  var CHECKED = 'family.shopChecked';
  function readChecked() {
    try { return JSON.parse(localStorage.getItem(CHECKED) || '{}') || {}; } catch (e) { return {}; }
  }
  function shopSave() {
    var out = {};
    (D.groceries || []).forEach(function (g) { if (g.key && g.done && !g.noteDone) out[g.key] = true; });
    try { localStorage.setItem(CHECKED, JSON.stringify(out)); } catch (e) { /* storage off */ }
  }

  function loadShopping() {
    return fetchOk('/family/shopping.json', 'json').then(function (list) {
      if (!Array.isArray(list)) return;
      var stores = [], ids = {}, gid = 0;
      function storeFor(name) {
        name = name || 'Misc';
        if (!ids[name]) { ids[name] = 's' + stores.length; stores.push({ id: ids[name], name: name }); }
        return ids[name];
      }
      var local = readChecked();
      var items = list.map(function (it) {
        var store = storeFor(it.section);
        var key = (it.section || '') + '|' + it.text;
        return { id: 'n' + (++gid), key: key, noteDone: !!it.done, name: it.text, cat: it.section || 'Misc', qty: 1, store: store, done: !!it.done || !!local[key], note: '' };
      });
      var order = { all: stores.map(function (x) { return x.name; }) };
      stores.forEach(function (x) { order[x.id] = [x.name]; });
      D.stores = stores.length ? stores : [{ id: 's0', name: 'Shopping' }];
      D.catOrder = stores.length ? order : { all: [], s0: [] };
      D.groceries = items;
      D.usuals = [];
      D.shopReadOnly = true;
      window.App.shopSave = shopSave; // app.js has run by the time a fetch resolves
      shopSave();
      console.log('family: ' + items.length + ' shopping items');
    });
  }

  // Houston weather from Open-Meteo (no key). D.weather is indexed by hour of day; hours already
  // past today hold tomorrow's value at that hour, which is what the "next N hours" strip reads.
  var WX = 'https://api.open-meteo.com/v1/forecast?latitude=29.76&longitude=-95.37' +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m' +
    '&hourly=temperature_2m,precipitation_probability,weather_code,is_day' +
    '&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max' +
    '&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=America%2FChicago&forecast_days=2';
  function cond(code, day) {
    if (code <= 1) return day ? 'sun' : 'moon';
    if (code === 2) return 'partly';
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return 'rain';
    return 'cloud';
  }
  function loadWeather() {
    return fetchOk(WX, 'json').catch(function (err) {
      // Right after boot Wi-Fi may not be up yet; try again shortly.
      setTimeout(function () { soft(loadWeather()); }, 60 * 1000);
      throw err;
    }).then(function (w) {
      var h = new Date().getHours(), H = w.hourly, t = [], c = [], p = [];
      for (var x = 0; x < 24; x++) {
        var i = x >= h ? x : x + 24;
        t[x] = Math.round(H.temperature_2m[i]);
        c[x] = cond(H.weather_code[i], H.is_day[i]);
        p[x] = H.precipitation_probability[i] || 0;
      }
      t[h] = Math.round(w.current.temperature_2m);
      D.weather = {
        unit: 'F',
        hi: Math.round(w.daily.temperature_2m_max[0]), lo: Math.round(w.daily.temperature_2m_min[0]),
        feels: Math.round(w.current.apparent_temperature), humidity: w.current.relative_humidity_2m,
        wind: Math.round(w.current.wind_speed_10m), t: t, c: c, p: p,
        uv: Math.round(w.daily.uv_index_max[0]), rain: w.daily.precipitation_probability_max[0] || 0,
        sunrise: new Date(w.daily.sunrise[0]), sunset: new Date(w.daily.sunset[0]),
        tomorrow: {
          hi: Math.round(w.daily.temperature_2m_max[1]), lo: Math.round(w.daily.temperature_2m_min[1]),
          rain: w.daily.precipitation_probability_max[1] || 0
        }
      };
      if (window.App && App.emit) App.emit('data');
    });
  }

  // Mock-only screens.
  document.addEventListener('DOMContentLoaded', function () {
    ['agents', 'tasks', 'control'].forEach(function (v) {
      var a = document.querySelector('#rail [data-go="' + v + '"]');
      if (a) a.remove();
    });
  });

  // New York Times home-page headlines (RSS fetched by the kiosk).
  function loadNews() {
    return fetchOk('/family/news.xml', 'text').then(function (xml) {
      var doc = new DOMParser().parseFromString(xml, 'application/xml');
      D.news = Array.prototype.slice.call(doc.querySelectorAll('item'), 0, 12).map(function (it) {
        function t(sel) { var n = it.querySelector(sel); return n ? n.textContent.trim() : ''; }
        // Section from the article URL (/2026/12/13/world/…); <category> holds keyword tags.
        var m = /nytimes\.com\/\d{4}\/\d\d\/\d\d\/([a-z-]+)\//.exec(t('link'));
        var section = m ? m[1].replace(/-/g, ' ') : '';
        return { title: t('title'), desc: t('description'), date: new Date(t('pubDate')), section: section };
      }).filter(function (n) { return n.title; });
      if (window.App && App.emit) App.emit('data');
    });
  }

  function soft(p) { return p.catch(function (err) { console.log('family: ' + err.message); }); }
  // On the kiosk (page served from the APK) use the real clock instead of the demo time.
  window.FAMILY_LIVE = location.host === '127.0.0.1:8765';
  window.FAMILY_READY = Promise.all([soft(loadPhotos()), soft(loadCalendar()), soft(loadShopping()), soft(loadWeather()), soft(loadNews())]);
  // The kiosk syncs every 30 minutes; pick up new photos and events without a reload, and
  // reload the page once a night so long-running views start fresh.
  setInterval(function () { soft(loadPhotos()); soft(loadCalendar()); soft(loadShopping()); soft(loadWeather()); soft(loadNews()); }, 10 * 60 * 1000);
  setInterval(function () {
    var n = new Date();
    if (n.getHours() === 3 && n.getMinutes() < 10) location.reload();
  }, 10 * 60 * 1000);
})();
