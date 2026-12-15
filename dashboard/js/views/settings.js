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

  function secs(n) { return n === 0 ? '끄기' : n < 60 ? n + '초' : n / 60 + '분'; }
  function hour(h) { return h === 0 ? '밤 12시' : h === 12 ? '낮 12시' : h < 12 ? '오전 ' + h + '시' : '오후 ' + (h - 12) + '시'; }

  var ROWS = [
    { key: 'home', title: 'Today로 돌아가기', sub: '다른 화면에서 이 시간 동안 안 만지면 Today로 돌아가요',
      opts: [30, 60, 120, 300, 600, 0], label: secs },
    { key: 'ambient', title: '사진 액자 모드', sub: '이 시간 동안 안 만지면 사진 전체 화면(밤에는 야간 시계)으로 바뀌어요',
      opts: [60, 120, 300, 600, 1800, 0], label: secs },
    { key: 'photosStay', title: 'Photos 화면 유지', sub: 'Photos 화면은 안 만져도 그대로 두기 (야간 시계 시간에는 넘어가요)',
      opts: [true, false], label: function (v) { return v ? '켜기' : '끄기'; } },
    { key: 'nightFrom', title: '야간 시계 시작', sub: '검은 화면에 빨간 시계. 끄기를 고르면 밤에도 사진 액자로 있어요',
      opts: [21, 22, 23, 0, 1, -1], label: function (v) { return v < 0 ? '끄기' : hour(v); } },
    { key: 'nightTo', title: '야간 시계 끝', sub: '이 시간부터 다시 사진 액자로 돌아와요',
      opts: [5, 6, 7, 8], label: hour },
    { key: 'slide', title: '사진 넘기는 간격', sub: '모든 슬라이드쇼에 적용 (기본: 화면마다 12~15초)',
      opts: [0, 8, 15, 30, 60, 120], label: function (v) { return v ? secs(v) : '기본'; } }
  ];

  function render(el) {
    el.innerHTML = '<div class="set"><header class="set-head"><h1 class="serif">Settings</h1>' +
      '<small>이 액자에만 저장돼요</small></header><div class="set-list">' +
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
      if (el._wired) return;
      el._wired = true;
      el.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-k]');
        if (!b) return;
        var k = b.dataset.k, raw = b.dataset.v;
        App.idle[k] = raw === 'true' ? true : raw === 'false' ? false : +raw;
        save();
        render(el);
        // Running slideshows picked their speed when they started.
        if (k === 'slide') setTimeout(function () { location.reload(); }, 300);
      });
    }
  });
})();
