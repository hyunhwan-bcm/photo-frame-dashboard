// Hacker News front page (30 stories), styled after hackerwebapp.com. Data from family.js.
(function () {
  'use strict';
  var D = window.DATA;

  function item(x, i) {
    return '<li class="hn-item"><span class="hn-rank num">' + (i + 1) + '</span><div class="hn-body">' +
      '<div class="hn-title">' + App.esc(x.title) + (x.domain ? ' <span class="hn-domain">(' + App.esc(x.domain) + ')</span>' : '') + '</div>' +
      '<div class="hn-meta"><b class="num">' + x.points + '</b> points by ' + App.esc(x.user) + ' · ' + App.esc(x.ago) +
      ' · ' + x.comments + ' comments</div></div></li>';
  }

  App.register('hn', {
    show: function (el) {
      var list = D.news || [];
      el.innerHTML = '<div class="hn">' +
        '<header class="hn-head"><span class="hn-logo">Y</span><h1 class="serif">Hacker News</h1>' +
        '<small>Top ' + list.length + ' · updates every 30 min</small></header>' +
        (list.length ? '<ol class="hn-list">' + list.map(item).join('') + '</ol>'
          : '<div class="hn-empty">Stories load when the frame is online.</div>') +
        '</div>';
    }
  });
})();
