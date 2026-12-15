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

  // config.json: weather place and, when photos come from Immich, its URL and read-only key.
  var config = null;
  function loadConfig() {
    if (!config) config = fetchOk('/family/config.json', 'json').catch(function (e) { config = null; throw e; });
    return config;
  }

  // Immich entries carry an id: images and videos load straight from the server. iCloud entries
  // carry a file name under /family/photo/.
  function photoUrls(p, cfg) {
    if (!p.id) return { src: '/family/photo/' + p.file, video: p.video ? '/family/photo/' + p.video : undefined };
    var base = cfg.immich + '/api/assets/' + p.id, key = 'apiKey=' + encodeURIComponent(cfg.immichKey);
    return { src: base + '/thumbnail?size=preview&' + key, video: p.video ? base + '/video/playback?' + key : undefined };
  }

  function loadPhotos() {
    return Promise.all([fetchOk('/family/photos.json', 'json'), loadConfig()]).then(function (r) {
      var list = r[0], cfg = r[1];
      if (!list || !list.length) return;
      D.photos = list.map(function (p) {
        var d = p.date ? new Date(p.date) : new Date();
        // Immich's localDateTime is the wall-clock time where the photo was taken, marked Z.
        var day = p.id && p.date ? p.date.slice(0, 10) : localDay(d);
        var u = photoUrls(p, cfg);
        return {
          id: p.id,
          ar: p.w && p.h ? p.w / p.h : undefined,
          src: u.src,
          video: u.video,
          fav: !!p.fav,
          o: p.h > p.w ? 'p' : 'l',
          date: day,
          place: p.caption || (p.from || '').split(' ')[0],
          from: 'family',
          tag: day,
          added: p.added ? new Date(p.added).getTime() : 0
        };
      });
      console.log('family: ' + D.photos.length + ' photos');
    });
  }

  function toEvent(id, title, loc, notes, start, end, allDay) {
    return {
      id: id, title: title || '(No title)', people: D.ALL.slice(),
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
      D.people = [{ id: 'home', name: 'Family', color: '#2D5BFF', rgb: '45 91 255', ink: '#FFFFFF', home: true, status: 'Home' }];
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

  // Weather from Open-Meteo (no key). The place comes from the kiosk ("place" extra:
  // "lat,lon,label", e.g. a ZIP centroid) so it stays on the frame; Houston city centre otherwise.
  // D.weather.t/c/p are indexed by hour of day; hours already past today hold tomorrow's value at
  // that hour, which is what the "next N hours" strip reads.
  var place = { lat: 29.76, lon: -95.37, label: 'Houston' };
  function loadPlace() {
    return loadConfig().then(function (cfg) {
      var a = String(cfg.place || '').split(',');
      if (a.length >= 2 && !isNaN(+a[0]) && !isNaN(+a[1])) {
        place = { lat: +a[0], lon: +a[1], label: (a.slice(2).join(',') || 'Houston').trim() };
      }
    });
  }
  function wxUrl() {
    return 'https://api.open-meteo.com/v1/forecast?latitude=' + place.lat + '&longitude=' + place.lon +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day' +
      '&hourly=temperature_2m,precipitation_probability,weather_code,is_day' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max,wind_speed_10m_max' +
      '&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=America%2FChicago&forecast_days=8';
  }
  function cond(code, day) {
    if (code <= 1) return day ? 'sun' : 'moon';
    if (code === 2) return 'partly';
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return 'rain';
    return 'cloud';
  }
  var CODE_TEXT = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
    66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 80: 'Showers',
    81: 'Showers', 82: 'Heavy showers', 95: 'Thunderstorms', 96: 'Storms, hail', 99: 'Storms, hail' };
  function loadWeather() {
    return fetchOk(wxUrl(), 'json').catch(function (err) {
      // Right after boot Wi-Fi may not be up yet; try again shortly.
      setTimeout(function () { soft(loadWeather()); }, 60 * 1000);
      throw err;
    }).then(function (w) {
      var h = new Date().getHours(), H = w.hourly, t = [], c = [], p = [], Dy = w.daily;
      for (var x = 0; x < 24; x++) {
        var i = x >= h ? x : x + 24;
        t[x] = Math.round(H.temperature_2m[i]);
        c[x] = cond(H.weather_code[i], H.is_day[i]);
        p[x] = H.precipitation_probability[i] || 0;
      }
      t[h] = Math.round(w.current.temperature_2m);
      var next = [];
      for (var k = h; k < h + 24; k++) {
        next.push({ time: new Date(H.time[k]), t: Math.round(H.temperature_2m[k]), c: cond(H.weather_code[k], H.is_day[k]), p: H.precipitation_probability[k] || 0 });
      }
      next[0].t = t[h]; // "Now" shows the current reading, not the hourly forecast
      D.weather = {
        unit: 'F', place: place.label,
        hi: Math.round(Dy.temperature_2m_max[0]), lo: Math.round(Dy.temperature_2m_min[0]),
        feels: Math.round(w.current.apparent_temperature), humidity: w.current.relative_humidity_2m,
        wind: Math.round(w.current.wind_speed_10m), t: t, c: c, p: p,
        now: CODE_TEXT[w.current.weather_code] || '',
        uv: Math.round(Dy.uv_index_max[0]), rain: Dy.precipitation_probability_max[0] || 0,
        sunrise: new Date(Dy.sunrise[0]), sunset: new Date(Dy.sunset[0]),
        tomorrow: {
          hi: Math.round(Dy.temperature_2m_max[1]), lo: Math.round(Dy.temperature_2m_min[1]),
          rain: Dy.precipitation_probability_max[1] || 0
        },
        hours: next,
        days: Dy.time.map(function (d, n) {
          var a = d.split('-');
          return {
            date: new Date(+a[0], +a[1] - 1, +a[2]), c: cond(Dy.weather_code[n], 1), text: CODE_TEXT[Dy.weather_code[n]] || '',
            hi: Math.round(Dy.temperature_2m_max[n]), lo: Math.round(Dy.temperature_2m_min[n]),
            rain: Dy.precipitation_probability_max[n] || 0, wind: Math.round(Dy.wind_speed_10m_max[n]), uv: Math.round(Dy.uv_index_max[n])
          };
        })
      };
      if (window.App && App.emit) App.emit('data');
    });
  }

  // Latest Space City Weather post (RSS fetched by the kiosk), cleaned down to text, lists and images.
  var KEEP = { P: 1, H2: 1, H3: 1, H4: 1, UL: 1, OL: 1, LI: 1, STRONG: 1, B: 1, EM: 1, I: 1, BR: 1, FIGURE: 1, FIGCAPTION: 1, IMG: 1, BLOCKQUOTE: 1 };
  function clean(node, doc) {
    Array.prototype.slice.call(node.childNodes).forEach(function (n) {
      if (n.nodeType === 3) return;
      if (n.nodeType !== 1) { n.remove(); return; }
      clean(n, doc);
      if (!KEEP[n.tagName]) {
        if (/^(SCRIPT|STYLE|IFRAME|FORM|NOSCRIPT|SVG|VIDEO|AUDIO)$/.test(n.tagName)) { n.remove(); return; }
        while (n.firstChild) n.parentNode.insertBefore(n.firstChild, n);
        n.remove();
        return;
      }
      var src = n.tagName === 'IMG' ? n.getAttribute('src') : null;
      Array.prototype.slice.call(n.attributes).forEach(function (a) { n.removeAttribute(a.name); });
      if (n.tagName === 'IMG') {
        if (src && /^https:\/\//.test(src)) { n.setAttribute('src', src); n.setAttribute('loading', 'lazy'); } else n.remove();
      }
    });
  }
  function loadScw() {
    return fetchOk('/family/scw.xml', 'text').then(function (xml) {
      var doc = new DOMParser().parseFromString(xml, 'application/xml');
      var it = doc.querySelector('item');
      if (!it) return;
      function t(tag) { var n = it.getElementsByTagName(tag)[0]; return n ? n.textContent.trim() : ''; }
      var body = new DOMParser().parseFromString('<div>' + t('content:encoded') + '</div>', 'text/html').body.firstChild;
      clean(body);
      D.scw = { title: t('title'), author: t('dc:creator'), date: new Date(t('pubDate')), html: body.innerHTML };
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

  // Hacker News front page (fetched by the kiosk from api.hackerwebapp.com).
  function loadNews() {
    return fetchOk('/family/hn.json', 'json').then(function (list) {
      D.news = (list || []).filter(function (x) { return x.title; }).slice(0, 30).map(function (x) {
        return {
          title: x.title, domain: x.domain || '', points: x.points || 0,
          comments: x.comments_count || 0, user: x.user || '', ago: x.time_ago || ''
        };
      });
      if (window.App && App.emit) App.emit('data');
    });
  }

  function soft(p) { return p.catch(function (err) { console.log('family: ' + err.message); }); }
  // On the kiosk (page served from the APK) use the real clock instead of the demo time.
  window.FAMILY_LIVE = location.host === '127.0.0.1:8765';
  if (window.FAMILY_LIVE) document.documentElement.classList.add('family-live');
  window.FAMILY_READY = Promise.all([soft(loadPhotos()), soft(loadCalendar()), soft(loadShopping()), soft(loadPlace().catch(function () {}).then(loadWeather)), soft(loadNews()), soft(loadScw())]);
  // The kiosk syncs every 30 minutes; pick up new photos and events without a reload, and
  // reload the page once a night so long-running views start fresh.
  setInterval(function () { soft(loadPhotos()); soft(loadCalendar()); soft(loadShopping()); soft(loadWeather()); soft(loadNews()); soft(loadScw()); }, 10 * 60 * 1000);
  setInterval(function () {
    var n = new Date();
    if (n.getHours() === 3 && n.getMinutes() < 10) location.reload();
  }, 10 * 60 * 1000);
})();
