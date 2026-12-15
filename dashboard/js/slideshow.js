// Photo slideshow used by the Photos view, ambient mode and the home tile.
(function () {
  'use strict';
  var D = window.DATA;

  function src(p, big) {
    if (p.src) return p.src;
    var w = p.o === 'p' ? 800 : 1600, h = p.o === 'p' ? 1200 : 1000;
    if (!big) { w = Math.round(w / 2); h = Math.round(h / 2); }
    return App.img(p.seed, w, h);
  }
  App.photoSrc = src;

  function parseDate(p) { var a = p.date.split('-'); return new Date(+a[0], +a[1] - 1, +a[2]); }
  App.photoMeta = function (p) {
    var d = parseDate(p), now = App.now();
    var years = now.getFullYear() - d.getFullYear();
    // Only earlier years count as "on this day"; a photo taken today is just new.
    var onThisDay = years > 0 && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var fresh = !!p.added && now - p.added < 3 * 86400000;
    var kicker = !onThisDay && fresh ? 'Just added' : onThisDay ? years + (years === 1 ? ' year' : ' years') + ' ago today' : (years > 0 ? years + (years === 1 ? ' year ago' : ' years ago') : 'This year');
    return {
      date: App.fmt.month(d) + ' ' + d.getDate() + ', ' + d.getFullYear(),
      monthYear: App.fmt.month(d) + ' ' + d.getFullYear(),
      kicker: kicker, onThisDay: onThisDay, fresh: fresh, place: p.place, from: App.person(p.from)
    };
  };

  function caption(ps, size) {
    var m = App.photoMeta(ps[0]);
    return '<div class="cap cap--' + (size || 'l') + '">' +
      '<div class="cap-kicker">' + (m.onThisDay ? '<b>On this day</b> · ' : '') + m.kicker + (m.place ? ' · ' + App.esc(m.place) : '') + '</div>' +
      '<div class="cap-date serif">' + (ps.length > 1 ? m.monthYear : m.date) + '</div>' +
      '</div>';
  }
  // Tall photos in a wide frame are zoomed in part of the way (ZOOM 1.8: up to 45% of the height
  // is cropped at most), framed around the faces Immich found, over a blurred copy instead of black bars.
  var ZOOM = 1.8;
  function bg(p) { return '<div class="fillbg"><img src="' + src(p) + '" alt=""></div>'; }
  function zoomed(p) {
    var ar = (p.ar || 0.75) * ZOOM;
    return '<div class="zoombox" style="aspect-ratio:' + ar.toFixed(3) + '"><img class="fitimg"' + focusAttr(p) + ' src="' + src(p, true) + '" alt=""></div>';
  }
  function focusAttr(p) { return p.id ? ' data-focus="' + p.id + '"' : ''; }

  // Face centres from the kiosk (/family/focus/<id>, which asks Immich), cached per photo.
  var focusCache = {};
  function focusOf(id) {
    if (!focusCache[id]) {
      focusCache[id] = fetch('/family/focus/' + id).then(function (r) { return r.ok ? r.json() : {}; })
        .catch(function () { return {}; });
    }
    return focusCache[id];
  }
  // Point object-position so the faces sit a little above the middle of what is visible.
  function placeFocus(img, f) {
    var nw = img.naturalWidth, nh = img.naturalHeight, bw = img.clientWidth, bh = img.clientHeight;
    if (!nw || !bw || f.x == null) return;
    var k = Math.max(bw / nw, bh / nh), dw = nw * k, dh = nh * k;
    function pos(c, d, b, aim) { return d - b < 1 ? 50 : Math.max(0, Math.min(100, (c * d - b * aim) / (d - b) * 100)); }
    img.style.objectPosition = pos(f.x, dw, bw, 0.5).toFixed(1) + '% ' + pos(f.y, dh, bh, 0.42).toFixed(1) + '%';
  }
  function applyFocus(node) {
    Array.prototype.forEach.call(node.querySelectorAll('img[data-focus]'), function (img) {
      focusOf(img.dataset.focus).then(function (f) {
        if (img.complete) placeFocus(img, f); else img.addEventListener('load', function () { placeFocus(img, f); });
      });
    });
  }

  function kb(p, still) {
    var dx = (Math.random() > 0.5 ? 1 : -1) * (1 + Math.random() * 2.5) + '%';
    var dy = (Math.random() > 0.5 ? 1 : -1) * (0.5 + Math.random() * 1.5) + '%';
    return '<div class="kb' + (still ? ' kb--still' : '') + '" style="--dx:' + dx + ';--dy:' + dy + '"><img' + focusAttr(p) + ' src="' + src(p, true) + '" alt=""></div>';
  }

  var BUILD = {
    cover: function (ps, o) {
      var p = ps[0];
      if (p.video) {
        return '<div class="slide slide--fit">' + bg(p) +
          '<video class="fitimg" src="' + p.video + '" poster="' + src(p, true) + '" autoplay muted loop playsinline></video>' +
          (o.captions ? caption(ps) : '') + '</div>';
      }
      if (p.o === 'p') {
        return '<div class="slide slide--fit">' + bg(p) + zoomed(p) + (o.captions ? caption(ps) : '') + '</div>';
      }
      return '<div class="slide slide--cover">' + kb(p) + (o.captions ? caption(ps) : '') + '</div>';
    },
    pair: function (ps, o) {
      return '<div class="slide slide--pair"><div class="pane">' + kb(ps[0], true) + '</div><div class="pane">' + kb(ps[1], true) + '</div>' + (o.captions ? caption(ps, 'm') : '') + '</div>';
    },
    collage: function (ps, o) {
      return '<div class="slide slide--collage"><div class="pane pane--a">' + kb(ps[0], true) + '</div><div class="pane pane--b">' + kb(ps[1], true) + '</div><div class="pane pane--c">' + kb(ps[2], true) + '</div>' + (o.captions ? caption(ps, 'm') : '') + '</div>';
    },
    polaroid: function (ps) {
      var p = ps[0], m = App.photoMeta(p), rot = (Math.random() * 5 - 2.5).toFixed(1);
      return '<div class="slide slide--polaroid"><img class="blurfill" src="' + src(p) + '" alt="">' +
        '<figure class="polaroid polaroid--' + p.o + '" style="transform:rotate(' + rot + 'deg)"><div class="polaroid-img"><img src="' + src(p, true) + '" alt=""></div>' +
        '<figcaption class="serif"><i>' + App.esc(m.place) + ', ' + m.monthYear + '</i></figcaption></figure></div>';
    }
  };

  App.Slideshow = function (el, opts) {
    this.el = el;
    this.o = Object.assign({ layout: 'auto', interval: 15000, captions: true }, opts || {});
    if (App.idle.slide) this.o.interval = App.idle.slide * 1000;
    this.recent = [];
    this.history = [];
    this.count = 0;
    this.timer = null;
    this.current = null;
  };
  var S = App.Slideshow.prototype;

  // Every slide is a fresh weighted random draw from the whole album (no fixed cycle). Weights
  // multiply: photos taken in RECENT_YEAR or later x3 (older x1), on-this-day from an earlier
  // year x4, added to the album in the last three days x1.5, favourites x2. The most recent draws
  // (up to half the album, at most 300) are skipped so nothing repeats soon.
  var RECENT_YEAR = 2024;
  function weight(p) {
    var m = App.photoMeta(p);
    var w = +p.date.slice(0, 4) >= RECENT_YEAR ? 3 : 1;
    if (m.onThisDay) w *= 4;
    else if (m.fresh) w *= 1.5;
    return w * (p.fav ? 2 : 1);
  }
  S.refill = function () { this.recent = []; };
  S.take = function (pred) {
    var recent = this.recent || (this.recent = []);
    var pool = D.photos.filter(function (p) { return (!pred || pred(p)) && recent.indexOf(p) < 0; });
    if (!pool.length) pool = D.photos.filter(function (p) { return !pred || pred(p); });
    if (!pool.length) return null;
    var total = 0, w = pool.map(function (p) { var x = weight(p); total += x; return x; });
    var r = Math.random() * total, k = 0;
    while (k < pool.length - 1 && (r -= w[k]) >= 0) k++;
    var p = pool[k];
    recent.push(p);
    var keep = Math.min(300, Math.floor(D.photos.length / 2));
    while (recent.length > keep) recent.shift();
    return p;
  };
  S.pick = function () {
    var layout = this.o.layout, n = this.count++;
    var first = this.take();
    if (!first) return null;
    var self = this;
    function sibling(pred0) {
      var pred = function (x) { return !x.video && pred0(x); }; // videos only play full-frame
      return self.take(pred) || D.photos.filter(function (x) { return x !== first && pred(x); })[0];
    }
    if (first.video) return { layout: 'cover', photos: [first] };
    if (layout === 'auto') {
      if (first.o === 'p') layout = D.photos.some(function (x) { return x !== first && x.tag === first.tag; }) ? 'pair' : 'polaroid';
      else layout = n % 5 === 3 ? 'collage' : n % 5 === 4 ? 'polaroid' : 'cover';
    }
    var ps = [first];
    if (layout === 'pair') {
      if (first.o !== 'p') { first = sibling(function (x) { return x.o === 'p'; }); ps = [first]; }
      ps.push(sibling(function (x) { return x !== first && x.o === 'p' && x.tag === first.tag; }) || sibling(function (x) { return x !== first && x.o === 'p'; }));
    }
    if (layout === 'collage') {
      ps.push(sibling(function (x) { return x !== first; }));
      ps.push(sibling(function (x) { return ps.indexOf(x) < 0; }));
    }
    return { layout: layout, photos: ps };
  };

  S.render = function (slide) {
    var self = this;
    this.current = slide;
    var wrap = document.createElement('div');
    wrap.innerHTML = BUILD[slide.layout](slide.photos, this.o);
    var node = wrap.firstChild;
    node.style.opacity = '0';
    // Fallback look if images can't load (offline)
    Array.prototype.forEach.call(node.querySelectorAll('img'), function (im) {
      im.addEventListener('error', function () { im.classList.add('is-broken'); });
    });
    var old = Array.prototype.slice.call(this.el.children);
    this.el.appendChild(node);
    applyFocus(node);
    var first = node.querySelector('.zoombox img, .kb img, video, .polaroid img') || node.querySelector('img');
    var shown = false;
    function show() {
      if (shown) return; shown = true;
      node.classList.add('is-in');
      node.style.opacity = '';
      old.forEach(function (o) { o.remove(); });
    }
    if (first && !first.complete) { first.addEventListener('load', show); first.addEventListener('error', show); setTimeout(show, 2500); }
    else show();
    if (this.o.onChange) this.o.onChange(slide);
  };

  S.next = function () {
    var s = this.pick();
    if (!s) return;
    if (this.current) this.history.push(this.current);
    this.render(s);
    this.restart();
  };
  S.prev = function () {
    if (!this.history.length) return;
    this.render(this.history.pop());
    this.restart();
  };
  S.setLayout = function (l) { this.o.layout = l; this.next(); };
  S.restart = function () {
    var self = this;
    clearInterval(this.timer);
    this.timer = setInterval(function () { self.next(); }, this.o.interval);
  };
  S.start = function () { if (!this.current) this.next(); else this.restart(); };
  S.stop = function () { clearInterval(this.timer); this.timer = null; };
})();
