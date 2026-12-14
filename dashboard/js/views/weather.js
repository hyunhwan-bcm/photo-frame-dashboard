// Weather detail (opened from the Today weather strip): now, next 24 hours, 8-day forecast and
// the latest Space City Weather post. Data from family.js.
(function () {
  'use strict';
  var D = window.DATA;

  function hours(W) {
    return '<div class="wx-hours">' + W.hours.filter(function (h, i) { return i % 2 === 0; }).map(function (h, i) {
      var label = i === 0 ? 'Now' : ((h.time.getHours() % 12 || 12) + (h.time.getHours() >= 12 ? 'p' : 'a'));
      return '<div class="wx-hr' + (h.p >= 50 ? ' is-wet' : '') + '"><span>' + label + '</span>' + App.icon(h.c, 24) +
        '<b class="num">' + h.t + '°</b><small>' + (h.p ? h.p + '%' : '') + '</small></div>';
    }).join('') + '</div>';
  }

  function days(W) {
    var lo = Math.min.apply(null, W.days.map(function (d) { return d.lo; }));
    var hi = Math.max.apply(null, W.days.map(function (d) { return d.hi; }));
    var span = Math.max(1, hi - lo);
    return '<ol class="wx-days">' + W.days.map(function (d, i) {
      var name = i === 0 ? 'Today' : App.fmt.dayShort(d.date);
      var left = (d.lo - lo) / span * 100, width = (d.hi - d.lo) / span * 100;
      return '<li class="wx-day"><b>' + name + '</b>' + App.icon(d.c, 26) +
        '<span class="wx-day-t">' + App.esc(d.text) + '</span>' +
        '<span class="wx-day-p' + (d.rain >= 50 ? ' is-wet' : '') + '">' + (d.rain ? d.rain + '%' : '') + '</span>' +
        '<span class="num wx-lo">' + d.lo + '°</span>' +
        '<span class="wx-bar"><i style="left:' + left + '%;width:' + Math.max(width, 4) + '%"></i></span>' +
        '<span class="num wx-hi">' + d.hi + '°</span></li>';
    }).join('') + '</ol>';
  }

  function article(a) {
    if (!a) return '<div class="wx-scw-empty">The latest Space City Weather post loads when the frame is online.</div>';
    return '<div class="label">Space City Weather · ' + App.fmt.dayShort(a.date) + ' ' + App.fmt.monthShort(a.date) + ' ' + a.date.getDate() +
      ', ' + App.fmt.time(a.date) + (a.author ? ' · ' + App.esc(a.author) : '') + '</div>' +
      '<h2 class="serif">' + App.esc(a.title) + '</h2><div class="wx-scw-body">' + a.html + '</div>';
  }

  App.register('weather', {
    show: function (el) {
      var W = D.weather;
      if (!W || !W.days) {
        el.innerHTML = '<div class="wx"><div class="wx-scw-empty">The forecast loads when the frame is online.</div></div>';
        return;
      }
      el.innerHTML = '<div class="wx">' +
        '<section class="wx-left">' +
        '  <header class="wx-now">' + App.icon(W.c[W.hours[0].time.getHours()] || 'cloud', 64) +
        '    <span class="num wx-temp">' + W.t[new Date().getHours()] + '°</span>' +
        '    <div><div class="label">' + App.esc(W.place) + ' · now</div><b>' + App.esc(W.now) + '</b>' +
        '    <small>Feels ' + W.feels + '° · Humidity ' + W.humidity + '% · Wind ' + W.wind + ' mph · UV ' + W.uv + '</small>' +
        '    <small>Sunrise ' + App.fmt.time(W.sunrise) + ' · Sunset ' + App.fmt.time(W.sunset) + '</small></div>' +
        '  </header>' + hours(W) + days(W) +
        '</section>' +
        '<article class="wx-scw card">' + article(D.scw) + '</article>' +
        '</div>';
    }
  });
})();
