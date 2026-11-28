'use strict';
// ============================================================
// 黑胶墙 → 详情页 打开动画
//
// 时间轴（p: 0→1，总长 MLIB_OA_DURATION = 900ms）：
//   邻居 0–0.3 | 背景 0.15–0.3 | 主封面位移 0.15–1（缓出）
//   主封面旋转 0.2–1（先慢后快再慢）| 控件 0.2–0.5
//   主封面在 p=1 时仍差约 10° / 50px，再用 350ms 长尾收尾。
//
// 真实详情弹窗在点击瞬间就打开，但被 body.mlib-opening 隐藏；
// 动画结束后淡出覆盖层、露出真实详情页（数据/结构不动）。
// ============================================================

var MLIB_OA_DURATION = 900;
var MLIB_OA_TAIL = 350;

(function () {
  // 默认开启；需要临时关闭时调用 window.__mlibOpenAnimEnable(false)
  if (window.__mlibOpenAnimEnabled == null) window.__mlibOpenAnimEnabled = true;
  var busy = false;
  var oaPhase = 'closed';
  function srcTitleSafe() { try { return panelSource ? panelSource.title : ''; } catch (e) { return ''; } }
  function oaLog(tag, extra) {
    try {
      var rec = Object.assign({ t: Date.now(), tag: tag, phase: oaPhase }, extra || {});
      window.__mlibOaLog = window.__mlibOaLog || [];
      window.__mlibOaLog.push(rec);
      if (window.__mlibOaLog.length > 400) window.__mlibOaLog.shift();
      console.info('[oa] ' + tag + ' ' + JSON.stringify(rec));
    } catch (e) {}
  }
  window.__mlibOaOpening = function () { return !!busy && oaPhase === 'opening'; };
  var overlay = null;
  var coverEl = null;
  var chromeEl = null;
  var bgEl = null;
  var spineColor = '#1b2a2e';
  var spineText = '';
  var coverSrc = '';
  var startRect = null;
  var endRect = null;
  var side = 1;
  var neighborCards = [];
  var neighborBase = [];
  var spacing = 96;
  var gridRef = null;
  var modalEl = null;
  var coverTarget = null;
  var freezeAt = null;
  var panelSource = null;
  var heroCard = null;
  var rafId = 0;

  function clamp01(v) { return Math.max(0, Math.min(1, v)); }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  function vinylActive() {
    return typeof isMlibVinylActive === 'function' && isMlibVinylActive();
  }

  function modalIdsFor(grid) {
    if (grid && grid.id === 'mlib-playlists-grid') {
      return { modal: 'am-playlist-detail-modal', cover: 'am-playlist-detail-cover' };
    }
    return { modal: 'am-album-detail-modal', cover: 'am-album-detail-cover' };
  }

  function cardsOf(grid) {
    var out = [];
    for (var i = 0; i < grid.children.length; i += 1) {
      var n = grid.children[i];
      if (n.classList && n.classList.contains('mlib-album-card') && !n.classList.contains('mlib-slab-reflection')) out.push(n);
    }
    return out;
  }

  // 取封面主色（与书脊同一套逻辑：/api/cover 代理 + canvas 采样）
  var colorCanvas = document.createElement('canvas');
  colorCanvas.width = 6; colorCanvas.height = 6;
  var colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true });
  function sampleDarkColor(src) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        try {
          colorCtx.clearRect(0, 0, 6, 6);
          colorCtx.drawImage(img, 0, 0, 6, 6);
          var d = colorCtx.getImageData(0, 0, 6, 6).data;
          var r = 0, g = 0, b = 0, n = 0;
          for (var i = 0; i < d.length; i += 4) {
            var lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
            if (lum < 8 || lum > 240) continue;
            r += d[i]; g += d[i + 1]; b += d[i + 2]; n += 1;
          }
          if (!n) { resolve('rgb(10,14,22)'); return; }
          r = r / n; g = g / n; b = b / n;
          // 压暗成深色背景（近黑的深蓝/深灰蓝）
          resolve('rgb(' + Math.round(r * 0.26 + 4) + ',' + Math.round(g * 0.27 + 8) + ',' + Math.round(b * 0.34 + 14) + ')');
        } catch (e) { resolve('rgb(10,14,22)'); }
      };
      img.onerror = function () { resolve('rgb(10,14,22)'); };
      img.src = '/api/cover?url=' + encodeURIComponent(src);
    });
  }

  // 强调色：取封面主色并提亮，写成 "R G B" 供 rgba(var(--x), a) 使用
  function sampleAccent(cover) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        try {
          colorCtx.clearRect(0, 0, 6, 6);
          colorCtx.drawImage(img, 0, 0, 6, 6);
          var d = colorCtx.getImageData(0, 0, 6, 6).data;
          var r = 0, g = 0, b = 0, n = 0;
          for (var i = 0; i < d.length; i += 4) {
            var lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
            if (lum < 16 || lum > 235) continue;
            r += d[i]; g += d[i + 1]; b += d[i + 2]; n += 1;
          }
          if (!n) { resolve('120 150 160'); return; }
          r = r / n; g = g / n; b = b / n;
          // 提亮 + 轻微饱和，保证在深底上可读
          var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          var sat = mx === 0 ? 1 : (mx - mn) / mx;
          var boost = sat < 0.18 ? 1.18 : 1.0;
          function ch(v, b2) { return Math.max(40, Math.min(235, Math.round((v * 0.72 + 44) * b2))); }
          resolve(ch(r, boost) + ' ' + ch(g, boost) + ' ' + ch(b, boost));
        } catch (e) { resolve('120 150 160'); }
      };
      img.onerror = function () { resolve('120 150 160'); };
      img.src = '/api/cover?url=' + encodeURIComponent(cover);
    });
  }

  function accentFromRgbString(str) {
    var m = String(str || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!m) return null;
    var r = Number(m[1]), g = Number(m[2]), b = Number(m[3]);
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    var sat = mx === 0 ? 1 : (mx - mn) / mx;
    var boost = sat < 0.18 ? 1.18 : 1.0;
    function ch(v) { return Math.max(40, Math.min(235, Math.round((v * 0.72 + 44) * boost))); }
    return ch(r) + ' ' + ch(g) + ' ' + ch(b);
  }

  // ---- 旧详情页同款主题取色 ----
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return { h: h, s: s, l: l };
  }
  function hslStr(h, s, l) {
    var r, g, b;
    if (s === 0) { r = g = b = l; } else {
      function hue2rgb(p, q, t) {
        if (t < 0) t += 1; if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
      }
      var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      var p = 2 * l - q;
      r = hue2rgb(p, q, h + 1 / 3); g = hue2rgb(p, q, h); b = hue2rgb(p, q, h - 1 / 3);
    }
    return Math.round(r * 255) + ', ' + Math.round(g * 255) + ', ' + Math.round(b * 255);
  }
  function themeVarsFromRgb(r, g, b) {
    var h = rgbToHsl(r, g, b);
    return {
      a: Math.round(r) + ', ' + Math.round(g) + ', ' + Math.round(b),
      light: hslStr(h.h, Math.min(1, h.s * 0.92), Math.min(0.62, h.l + 0.16)),
      dark: hslStr(h.h, Math.min(1, h.s * 1.04), Math.max(0.14, h.l - 0.20)),
      glow: hslStr(h.h, Math.min(1, h.s * 1.15), Math.min(0.60, h.l + 0.10))
    };
  }
  // 与旧详情页一致：32×32 采样 + HSL 直方图（面积 × 饱和加成）选主色
  function themeFromCover(cover) {
    return new Promise(function (resolve) {
      if (!cover) { resolve(null); return; }
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.onload = function () {
        try {
          var n = 32;
          colorCtx.clearRect(0, 0, n, n);
          var c = document.createElement('canvas'); c.width = n; c.height = n;
          var ctx = c.getContext('2d');
          if (!ctx) { resolve(null); return; }
          ctx.drawImage(img, 0, 0, n, n);
          var data = ctx.getImageData(0, 0, n, n).data;
          var buckets = {};
          var fr = 0, fg = 0, fb = 0, fn = 0;
          for (var i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 200) continue;
            var r = data[i], g = data[i + 1], b = data[i + 2];
            fr += r; fg += g; fb += b; fn += 1;
            var hsl = rgbToHsl(r, g, b);
            if (hsl.l < 0.10 || hsl.l > 0.94) continue;
            var key = Math.round(hsl.h * 18) + ':' + Math.round(hsl.s * 3) + ':' + Math.round(hsl.l * 3);
            if (!buckets[key]) buckets[key] = { n: 0, r: 0, g: 0, b: 0, s: hsl.s };
            var bk = buckets[key];
            bk.n += 1; bk.r += r; bk.g += g; bk.b += b;
          }
          var best = null;
          Object.keys(buckets).forEach(function (k) {
            var b0 = buckets[k];
            var score = b0.n * (0.45 + b0.s * 1.55);
            if (!best || score > best.score) best = { score: score, r: b0.r / b0.n, g: b0.g / b0.n, b: b0.b / b0.n };
          });
          if (best) { resolve(themeVarsFromRgb(best.r, best.g, best.b)); return; }
          if (fn) resolve(themeVarsFromRgb(fr / fn, fg / fn, fb / fn));
          else resolve(null);
        } catch (e) { resolve(null); }
      };
      img.onerror = function () { resolve(null); };
      img.src = '/api/cover?url=' + encodeURIComponent(cover);
    });
  }
  function applyPanelTheme(el, vars) {
    if (!el || !vars) return;
    el.style.setProperty('--mlib-theme-a', vars.a);
    el.style.setProperty('--mlib-theme-light', vars.light);
    el.style.setProperty('--mlib-theme-dark', vars.dark);
    el.style.setProperty('--mlib-theme-glow', vars.glow);
  }

  function buildOverlay(card, rect) {
    _oaBuilt = true;
    overlay = document.createElement('div');
    overlay.className = 'mlib-oa';
    bgEl = document.createElement('div');
    bgEl.className = 'mlib-oa-bg';
    overlay.appendChild(bgEl);

    var stage = document.createElement('div');
    stage.className = 'mlib-oa-stage';
    coverEl = document.createElement('div');
    coverEl.className = 'mlib-oa-cover';
    var box = document.createElement('div');
    box.className = 'mlib-oa-box';

    var front = document.createElement('div');
    front.className = 'mlib-oa-face mlib-oa-front';
    if (coverSrc) {
      var img = document.createElement('img');
      img.src = coverSrc;
      img.alt = '';
      front.appendChild(img);
    }
    var back = document.createElement('div');
    back.className = 'mlib-oa-face mlib-oa-back';
    back.style.transform = 'rotateY(180deg) translateZ(1px)';

    function spineFace(cls) {
      var s = document.createElement('div');
      s.className = 'mlib-oa-face mlib-oa-spine ' + cls;
      var t = document.createElement('span');
      t.className = 'mlib-oa-spine-text';
      t.textContent = spineText;
      s.appendChild(t);
      return s;
    }

    box.appendChild(front);
    box.appendChild(back);
    box.appendChild(spineFace('left'));
    box.appendChild(spineFace('right'));
    coverEl.appendChild(box);
    stage.appendChild(coverEl);

    chromeEl = document.createElement('div');
    chromeEl.className = 'mlib-oa-chrome';
    chromeEl.innerHTML =
      '<div class="mlib-oa-back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></div>'
      + '<div class="mlib-oa-title"></div>'
      + '<div class="mlib-oa-share"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 15V4M8.5 7.5 12 4l3.5 3.5"/><path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11A1.5 1.5 0 0 0 19 18.5V13"/></svg></div>';
    overlay.appendChild(stage);
    overlay.appendChild(chromeEl);
    overlay.style.opacity = '1';
    document.body.appendChild(overlay);
    coverEl.style.setProperty('--mlib-oa-spine-color', spineColor);
  }

  function setRect(el, r) {
    el.style.left = r.left + 'px';
    el.style.top = r.top + 'px';
    el.style.width = r.width + 'px';
    el.style.height = r.height + 'px';
  }

  var __oaMilestone = -1;
  function applyP(p) {
    var ms = Math.floor(p * 4);
    if (ms !== __oaMilestone) { __oaMilestone = ms; oaLog('progress', { p: Math.round(p * 100) / 100 }); }
    var pp = Math.max(0, Math.min(1.25, p));
    // 邻居：以被点专辑为中心推开，距离成正比；越远越淡越模糊
    var nk = easeOutCubic(clamp01(pp / 0.3));
    for (var i = 0; i < neighborCards.length; i += 1) {
      var card = neighborCards[i];
      var info = neighborBase[i];
      var push = info.dir * info.dist * 3 * spacing * nk;
      card.style.transform = 'translate3d(' + push.toFixed(1) + 'px, 0px, 0px) ' + info.base;
      card.style.setProperty('--mlib-light', String(Math.max(0.2, 1 - nk * 0.8)));
      card.style.setProperty('--mlib-blur', (nk * 3).toFixed(1) + 'px');
    }
    // 背景：0.15–0.3 变成详情页颜色（取自封面并压暗）
    if (bgEl) bgEl.style.opacity = String(clamp01((pp - 0.15) / 0.15));
    // 主封面位移：0.15–1 缓出；C 帧仍差 50px
    var tp = easeOutCubic(clamp01((pp - 0.15) / 0.85));
    if (coverEl && startRect && endRect) {
      var target = tp;
      var r = {
        left: lerp(startRect.left, endRect.left + 50, target),
        top: lerp(startRect.top, endRect.top, target),
        width: lerp(startRect.width, endRect.width, target),
        height: lerp(startRect.height, endRect.height, target)
      };
      setRect(coverEl, r);
      var t = Math.max(10, r.width * 0.08);
      coverEl.style.setProperty('--mlib-oa-t', t.toFixed(1) + 'px');
      coverEl.style.setProperty('--mlib-oa-w', r.width.toFixed(1) + 'px');
      // 旋转：0.2–0.5 从 90° 缓到 75°；0.5–1 快速转到约 10°
      var deg;
      if (pp < 0.5) {
        var k1 = clamp01((pp - 0.2) / 0.3);
        deg = 90 - 15 * easeOutCubic(k1);
      } else {
        var k2 = clamp01((pp - 0.5) / 0.5);
        deg = 75 - 65 * easeOutCubic(k2);
      }
      var rot = side * deg;
      coverEl.style.transform = 'perspective(1200px) rotateY(' + rot.toFixed(2) + 'deg)';
    }
    // 控件：0.2–0.5 交叉淡入
    if (chromeEl) chromeEl.style.opacity = String(clamp01((pp - 0.2) / 0.3));
    // 旧弹窗保持隐藏：动画结束后覆盖层原地变成新详情页
  }

  function openedIsPlaylist() {
    var pl = document.getElementById('am-playlist-detail-modal');
    if (pl && pl.classList.contains('show')) return true;
    var al = document.getElementById('am-album-detail-modal');
    if (al && al.classList.contains('show')) return false;
    return !!(gridRef && gridRef.id === 'mlib-playlists-grid');
  }

  function waitForTracks(cb) {
    var tries = 0;
    (function poll() {
      var wrap = document.getElementById(openedIsPlaylist() ? 'am-playlist-detail-tracks' : 'am-album-detail-tracks');
      if ((wrap && wrap.querySelectorAll('.am-album-track').length) || tries > 480) { cb(wrap); return; }
      tries += 1;
      requestAnimationFrame(poll);
    })();
  }

  function fmtDur(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  // 动态封面（Motion Artwork）：与旧详情页同一套逻辑 —— 只有单 mp4 才播，失败静默退回静态图
  function applyMotionArtwork(hero, src) {
    if (!src || !src.title || src.isPlaylist) return;
    var url = '/api/apple/library/album/motion?name=' + encodeURIComponent(src.title)
      + '&artist=' + encodeURIComponent(String(src.artist || ''));
    fetch(url, { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var m = data && data.motion;
        if (!m || !m.isDirectFile || !m.videoUrl) return;
        if (!hero.isConnected) return;
        var v = document.createElement('video');
        v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
        v.setAttribute('muted', ''); v.setAttribute('playsinline', '');
        v.preload = 'auto';
        if (src.cover) v.poster = src.cover;
        v.setAttribute('aria-hidden', 'true');
        v.addEventListener('error', function () { try { v.remove(); } catch (_) {} });
        v.addEventListener('loadeddata', function () {
          var img = hero.querySelector('img');
          if (img) img.style.display = 'none';
        });
        v.src = '/api/audio?url=' + encodeURIComponent(m.videoUrl);
        hero.appendChild(v);
        try { v.play().catch(function () {}); } catch (_) {}
      })
      .catch(function () {});
  }

  // 播放：Apple 走 AMC（与旧详情页同一通道），非 Apple 才走内部播放器
  function appleSource() {
    try { return (typeof mlibActiveSource === 'string' && mlibActiveSource) ? mlibActiveSource : 'apple'; }
    catch (e) { return 'apple'; }
  }
  function amcBridge() {
    return (window.mineradio && window.mineradio.amc) || null;
  }
  function toast(msg) { if (typeof showToast === 'function') showToast(msg); }
  function playAlbumStart(src) {
    // 非 Apple：一律交给 Mineradio 自己的播放器，绝不碰 AMC/UIA
    if (src.provider !== 'apple') {
      if (typeof window.playSongsInApp === 'function') window.playSongsInApp(src.tracks, 0, src.provider, src.title);
      else toast('播放器尚未就绪');
      return;
    }
    var amc = amcBridge();
    if (amc && typeof amc.playAlbum === 'function') {
      toast('正在让 Apple Music 播放：' + src.title);
      Promise.resolve(amc.playAlbum({ name: src.title, scopeLabel: '你的资料库', sectionLabel: '专辑' }))
        .then(function (res) { toast(res && res.verified ? '✓ Apple Music 已开始播放' : 'Apple Music 播放未确认'); })
        .catch(function () { toast('Apple Music 播放失败'); });
      return;
    }
    if (typeof window.playSongsInApp === 'function') window.playSongsInApp(src.tracks, 0, src.provider, src.title);
  }
  function playSongsInAppAt(src, index) {
    if (typeof window.playSongsInApp !== 'function') { toast('播放器尚未就绪'); return; }
    var song = (src.tracks || [])[index] || {};
    var label = String(song.name || song.title || '');
    window.playSongsInApp(src.tracks, index, src.provider, src.title);
    toast('Mineradio 已开始播放：' + label);
  }
  function playAlbumTrack(src, index) {
    // 非 Apple：交给 Mineradio 播放器，并指定起始曲目
    if (src.provider !== 'apple') {
      playSongsInAppAt(src, index);
      return;
    }
    var trackName = String((src.tracks[index] && (src.tracks[index].name || src.tracks[index].title)) || '');
    var amc = amcBridge();
    if (amc && typeof amc.playAlbum === 'function') {
      toast('正在让 Apple Music 播放：' + trackName);
      Promise.resolve(amc.playAlbum({ name: src.title, track: trackName, scopeLabel: '你的资料库', sectionLabel: '专辑' }))
        .then(function (res) { toast(res && res.verified ? '✓ Apple Music 已开始播放：' + trackName : 'Apple Music 未确认播放：' + trackName); })
        .catch(function () { toast('Apple Music 播放失败'); });
      return;
    }
    if (typeof window.playSongsInApp === 'function') window.playSongsInApp(src.tracks, index, src.provider, src.title);
  }
  function playPlaylistStart(src, shuffled) {
    // 非 Apple：歌单（含随机）全部交给 Mineradio 播放器
    if (src.provider !== 'apple') {
      if (typeof window.playSongsInApp === 'function') {
        var arr0 = src.tracks.slice();
        if (shuffled) {
          for (var s0 = arr0.length - 1; s0 > 0; s0 -= 1) {
            var r0 = Math.floor(Math.random() * (s0 + 1));
            var tmp0 = arr0[s0]; arr0[s0] = arr0[r0]; arr0[r0] = tmp0;
          }
        }
        window.playSongsInApp(arr0, 0, src.provider, src.title + (shuffled ? ' · 随机' : ''));
        toast('Mineradio 已开始播放：' + src.title + (shuffled ? '（随机）' : ''));
      } else toast('播放器尚未就绪');
      return;
    }
    var amc = amcBridge();
    var fn = shuffled ? (amc && amc.playPlaylistShuffled) : (amc && amc.playPlaylist);
    if (typeof fn === 'function') {
      toast('正在让 Apple Music 播放：' + src.title + (shuffled ? '（随机）' : ''));
      Promise.resolve(fn.call(amc, { name: src.title, scopeLabel: '你的资料库' }))
        .then(function (res) { toast(res && res.verified ? '✓ Apple Music 已开始播放' : 'Apple Music 播放未确认'); })
        .catch(function () { toast('Apple Music 播放失败'); });
      return;
    }
    if (typeof window.playSongsInApp === 'function') {
      var arr = src.tracks.slice();
      if (shuffled) {
        for (var i = arr.length - 1; i > 0; i -= 1) {
          var j = Math.floor(Math.random() * (i + 1));
          var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
        }
      }
      window.playSongsInApp(arr, 0, src.provider, src.title);
    }
  }

  function fillTracksEl(listEl, src) {
    if (!listEl) return;
    listEl.innerHTML = '';
    if (src.status === 'loading') {
      [62, 78, 54].forEach(function (w) {
        var sk = document.createElement('div');
        sk.className = 'am-album-skeleton';
        sk.style.width = w + '%';
        listEl.appendChild(sk);
      });
      return;
    }
    if (src.status === 'error') {
      var errBox = document.createElement('div');
      errBox.className = 'am-album-status';
      errBox.setAttribute('data-tone', 'warn');
      errBox.textContent = '曲目加载失败：' + (src.error || '未知错误');
      var retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'mlib-oa-btn mlib-oa-btn-ghost';
      retry.style.marginTop = '10px';
      retry.textContent = '重试';
      retry.addEventListener('click', function () { if (window.__mlibOaRetry) window.__mlibOaRetry(); });
      listEl.appendChild(errBox);
      listEl.appendChild(retry);
      return;
    }
    (src.tracks || []).forEach(function (t, i) {
      var row = document.createElement('div');
      row.className = 'am-album-track';
      row.setAttribute('data-am-track-index', String(i));
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      var no = document.createElement('div');
      no.className = 'am-album-track-no';
      no.textContent = String(src.isPlaylist ? (i + 1) : (Number(t.trackNumber) > 0 ? t.trackNumber : i + 1));
      var nm = document.createElement('div');
      nm.className = 'am-album-track-name';
      nm.textContent = String(t.name || t.title || '未命名曲目');
      var du = document.createElement('div');
      du.className = 'am-album-track-dur';
      du.textContent = fmtDur(t.duration);
      row.appendChild(no);
      var nmWrap = document.createElement('div');
      nmWrap.className = 'am-album-track-main';
      nmWrap.appendChild(nm);
      var albumArtist = String(src.sub || '').split('·')[0].trim();
      var trArtist = String(t.artist || '').trim();
      if (trArtist && albumArtist && trArtist !== albumArtist) {
        var ar = document.createElement('div');
        ar.className = 'am-album-track-artist';
        ar.textContent = trArtist;
        nmWrap.appendChild(ar);
      }
      row.appendChild(nmWrap);
      row.appendChild(du);
      listEl.appendChild(row);
    });
    if (!(src.tracks || []).length) {
      var empty = document.createElement('div');
      empty.className = 'am-album-status';
      empty.textContent = '没有可显示的曲目';
      listEl.appendChild(empty);
    }
  }
  function factsText(src) {
    var facts = [];
    // 国内源的 tracks 只包含「资料库里已保存的歌曲」，albumTotal 才是整张专辑数量；
    // 数量必须按实际列出曲目算，否则会出现「16 首却只列 3 首」。
    var count = (src.tracks || []).length;
    var total = Number(src.total) || count;
    if (count) facts.push(total > count ? (count + ' / ' + total + ' 首') : (count + ' 首'));
    if ((src.tracks || []).length) {
      var totalSec = 0;
      src.tracks.forEach(function (t) { totalSec += Number(t.duration || 0); });
      if (totalSec > 0) facts.push(fmtDur(totalSec).replace(':', ' 分 ') + ' 秒');
    }
    return facts.join('  ·  ');
  }
  function splitTitle(raw) {
    var t = String(raw || '').trim();
    var type = '';
    var m = t.match(/\s*[-–—]\s*(Single|EP|Album|LP)\s*$/i);
    if (m) { type = m[1]; t = t.slice(0, m.index).trim(); }
    var sub = '';
    var p = t.match(/^(.*?)\s*[（(]([^（()）]+)[)）]\s*$/);
    if (p) { t = p[1].trim(); sub = p[2].trim(); }
    // 再按「 - 」拆：后半段进副标题（与原括号副标题合并）
    var dash = t.indexOf(' - ');
    if (dash > 0) {
      var rest = t.slice(dash + 3).trim();
      t = t.slice(0, dash).trim();
      sub = sub ? (rest + ' · ' + sub) : rest;
    }
    return { main: t || raw || '未命名', sub: sub, type: type };
  }
  function buildDetailPanel() {
    if (!overlay || !panelSource) return;
    var src = panelSource;
    ['mlib-hero-page', 'mlib-flip', 'mlib-oa-detail', 'mlib-oa-close', 'mlib-oa-scrim'].forEach(function (cls) {
      var n = overlay.querySelectorAll('.' + cls);
      for (var k = n.length - 1; k >= 0; k -= 1) { if (n[k].parentNode) n[k].parentNode.removeChild(n[k]); }
    });

    var artist = String(src.sub || '').split('·')[0].trim();
    var year = (String(src.sub || '').split('·')[1] || '').trim();
    var parts = splitTitle(src.title);
    var typeTag = parts.type || (src.isPlaylist ? 'Playlist' : (src.total === 1 ? 'Single' : ''));
    var providerLabel = ({ apple: 'Apple Music', qq: 'QQ 音乐', kugou: '酷狗音乐', netease: '网易云音乐', qishui: '汽水音乐', spotify: 'Spotify' })[src.provider] || 'Apple Music';

    var page = document.createElement('div');
    page.className = 'mlib-hero-page';
    page.style.setProperty('--mlib-theme-glow', '120, 170, 180');

    var bg = document.createElement('div');
    bg.className = 'mlib-hero-bg';
    var sharp = document.createElement('div'); sharp.className = 'mlib-hero-img';
    var blurLayer = document.createElement('div'); blurLayer.className = 'mlib-hero-blur';
    var dark = document.createElement('div'); dark.className = 'mlib-hero-dark';
    var fade = document.createElement('div'); fade.className = 'mlib-hero-fade';
    [sharp, blurLayer].forEach(function (el) {
      if (src.cover) {
        el.style.backgroundImage = 'url("' + String(src.cover).replace(/"/g, '%22') + '")';
      }
    });
    bg.appendChild(sharp); bg.appendChild(blurLayer); bg.appendChild(dark); bg.appendChild(fade);
    page.appendChild(bg);

    var scroll = document.createElement('div');
    scroll.className = 'mlib-hero-scroll';
    var spacer = document.createElement('div');
    spacer.className = 'mlib-hero-spacer';
    scroll.appendChild(spacer);

    var head = document.createElement('div');
    head.className = 'mlib-hero-head';
    var kicker = document.createElement('div');
    kicker.className = 'mlib-hero-kicker';
    kicker.textContent = [providerLabel, typeTag, year].filter(Boolean).join('  ·  ');
    head.appendChild(kicker);
    var h = document.createElement('h1');
    h.className = 'mlib-hero-title';
    h.textContent = parts.main;
    head.appendChild(h);
    if (parts.sub) {
      var subEl = document.createElement('div');
      subEl.className = 'mlib-hero-sub';
      subEl.textContent = parts.sub;
      head.appendChild(subEl);
    }
    if (artist) {
      var artistEl = document.createElement('div');
      artistEl.className = 'mlib-hero-artist';
      artistEl.textContent = artist;
      head.appendChild(artistEl);
    }
    var metaLine = factsText(src);
    if (metaLine) {
      var meta = document.createElement('div');
      meta.className = 'mlib-hero-meta';
      meta.textContent = metaLine;
      head.appendChild(meta);
    }

    var actions = document.createElement('div');
    actions.className = 'mlib-hero-actions';
    var canPlay = (src.tracks || []).length > 0;
    if (src.desc) {
      var infoBtn = document.createElement('button');
      infoBtn.type = 'button'; infoBtn.className = 'mlib-hero-round';
      infoBtn.setAttribute('aria-label', '简介');
      infoBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 10.5V17M12 7.2v.4"/></svg>';
      infoBtn.addEventListener('click', function () {
        var d = page.querySelector('.mlib-hero-desc');
        if (d) d.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      actions.appendChild(infoBtn);
    }
    var playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'mlib-hero-play';
    playBtn.disabled = !canPlay;
    playBtn.setAttribute('aria-label', '播放');
    playBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 5.5v13l10.5-6.5z"/></svg>';
    playBtn.addEventListener('click', function () {
      if (!canPlay) return;
      if (src.isPlaylist) playPlaylistStart(src, false);
      else playAlbumStart(src);
      markPlaying(0);
    });
    actions.appendChild(playBtn);
    var favBtn = document.createElement('button');
    favBtn.type = 'button'; favBtn.className = 'mlib-hero-round';
    favBtn.setAttribute('aria-label', '收藏');
    var favKey = 'mlib:album:fav:' + (src.provider + ':' + src.id);
    var faved = false;
    try { faved = localStorage.getItem(favKey) === '1'; } catch (e) { faved = false; }
    function paintFav() {
      favBtn.classList.toggle('is-on', faved);
      favBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="' + (faved ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 4.6l2.3 4.7 5.2.8-3.8 3.7.9 5.2-4.6-2.4-4.6 2.4.9-5.2L4.5 10l5.2-.8z"/></svg>';
    }
    paintFav();
    favBtn.addEventListener('click', function () {
      faved = !faved;
      try { localStorage.setItem(favKey, faved ? '1' : '0'); } catch (e) {}
      paintFav();
      toast(faved ? '已收藏这张专辑' : '已取消收藏');
    });
    actions.appendChild(favBtn);
    head.appendChild(actions);
    spacer.appendChild(head);

    var sections = document.createElement('div');
    sections.className = 'mlib-hero-sections';
    if (src.desc) {
      var desc = document.createElement('p');
      desc.className = 'mlib-hero-desc';
      desc.textContent = src.desc;
      sections.appendChild(desc);
      var more = document.createElement('button');
      more.type = 'button'; more.className = 'mlib-hero-more';
      more.textContent = '展开简介';
      more.addEventListener('click', function () {
        var open = desc.classList.toggle('is-open');
        more.textContent = open ? '收起' : '展开简介';
      });
      sections.appendChild(more);
      if (src.descSource) {
        var srcLine = document.createElement('div');
        srcLine.className = 'mlib-hero-desc-src';
        srcLine.textContent = '简介来源：' + src.descSource;
        sections.appendChild(srcLine);
      }
    }
    var listTitle = document.createElement('div');
    listTitle.className = 'mlib-hero-section-title';
    listTitle.textContent = src.isPlaylist ? '歌曲' : '曲目';
    sections.appendChild(listTitle);
    var list = document.createElement('div');
    list.className = 'mlib-hero-tracks';
    fillTracksEl(list, src);
    sections.appendChild(list);

    var footer = document.createElement('div');
    footer.className = 'mlib-hero-footer';
    var bits = [];
    if (src.rebuilt) bits.push('曲目据资料库重建校验');
    if (src.mb && src.mb.mbid) bits.push('MusicBrainz ' + String(src.mb.mbid).slice(0, 8));
    footer.textContent = bits.join('  ·  ');
    if (src.mb && src.mb.mbid) footer.setAttribute('title', 'MBID: ' + src.mb.mbid);
    sections.appendChild(footer);
    scroll.appendChild(sections);
    page.appendChild(scroll);

    var topbar = document.createElement('div');
    topbar.className = 'mlib-flip-topbar';
    var back = document.createElement('button');
    back.type = 'button'; back.className = 'mlib-flip-icon'; back.setAttribute('aria-label', '返回');
    back.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
    back.addEventListener('click', function () { startClosing('user'); });
    topbar.appendChild(back);
    page.appendChild(topbar);

    var playingIdx = -1;
    function markPlaying(idx) {
      playingIdx = idx;
      var rows = list.querySelectorAll('.am-album-track');
      for (var k = 0; k < rows.length; k += 1) {
        var on = Number(rows[k].getAttribute('data-am-track-index')) === idx;
        rows[k].classList.toggle('is-playing', on);
        rows[k].setAttribute('data-playing', String(on));
      }
    }
    list.addEventListener('click', function (event) {
      var row = event.target && event.target.closest ? event.target.closest('[data-am-track-index]') : null;
      if (!row) return;
      var idx = Number(row.getAttribute('data-am-track-index'));
      if (!isFinite(idx) || idx < 0 || idx >= (src.tracks || []).length) return;
      markPlaying(idx);
      if (src.isPlaylist) {
        if (src.provider === 'apple') playPlaylistStart(src, false);
        else playSongsInAppAt(src, idx);
      } else {
        playAlbumTrack(src, idx);
      }
    });

    var focusedRow = null;
    function onKey(e) {
      if (oaPhase !== 'opened') return;
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        startClosing('esc');
        return;
      }
      var rows = list.querySelectorAll('.am-album-track');
      if (!rows.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var cur = Array.prototype.indexOf.call(rows, focusedRow);
        var next = e.key === 'ArrowDown' ? Math.min(rows.length - 1, cur + 1) : Math.max(0, cur - 1);
        if (focusedRow) focusedRow.classList.remove('is-focused');
        focusedRow = rows[next];
        focusedRow.classList.add('is-focused');
        focusedRow.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (e.key === 'Enter' && focusedRow && focusedRow.click) { e.preventDefault(); focusedRow.click(); }
    }
    if (window.__mlibFlipKeyHandler) { try { window.__mlibFlipKeyHandler(true); } catch (e) {} }
    window.addEventListener('keydown', onKey, true);
    window.__mlibFlipKeyHandler = function (off) { if (off) window.removeEventListener('keydown', onKey, true); };

    // ---- 滚动联动：p = clamp(scrollTop / heroH, 0, 1)，只写 --p（不改 blur 半径） ----
    var raf = 0;
    function updateP() {
      var ch = scroll.clientHeight || 0;
      // 首帧 clientHeight 可能为 0：不要把它写进 --hero-h，否则英雄留白塌陷
      if (ch > 120) page.style.setProperty('--hero-h', Math.round(ch * 0.75) + 'px');
      var heroH = parseFloat(window.getComputedStyle(page).getPropertyValue('--hero-h')) || Math.round((ch || window.innerHeight) * 0.75);
      if (!(heroH > 0)) heroH = 1;
      var p = Math.min(1, Math.max(0, scroll.scrollTop / heroH));
      page.style.setProperty('--p', String(Math.round(p * 1000) / 1000));
    }
    scroll.addEventListener('scroll', function () {
      if (raf) return;
      raf = requestAnimationFrame(function () { raf = 0; updateP(); });
    }, { passive: true });
    updateP();
    requestAnimationFrame(function () { requestAnimationFrame(updateP); });
    setTimeout(updateP, 120);
    window.addEventListener('resize', updateP, { passive: true });
    page.__mlibUpdateP = updateP;

    overlay.appendChild(page);
    overlay.classList.add('is-detail', 'is-flip');
    document.body.classList.add('mlib-flip-open');
    try { if (window.mineradio && window.mineradio.mlibFlipState) window.mineradio.mlibFlipState(true); } catch (e) {}
    overlay.style.opacity = '1';
    oaPhase = 'opened';
    oaLog('panel-built', { tracks: src.tracks.length });
    busy = false;
  }

  function showDetail() {
    if (!overlay || !panelSource) { return; }
    renderPanel(panelSource);   // 动画结束即建面板（loading 时画骨架）
    // 数据还没到：等一小会儿（最多 ~4s），到齐或超时都构建
    var waited = 0;
    (function poll() {
      if (!overlay) return;
      if ((panelSource && panelSource.ready) || waited > 80) { buildDetailPanel(); return; }
      waited += 1;
      setTimeout(poll, 50);
    })();
  }
  function closeDetail() {
    cleanup();
  }

  var _oaBuilt = false;
  var _pendingReset = null;
  window.__mlibOaSuspendResets = function () { return oaPhase === 'opening' || oaPhase === 'opened' || oaPhase === 'closing'; };
  window.__mlibOaPendingReset = function (fn) { _pendingReset = fn; };
  function startClosing(reason) {
    if (oaPhase !== 'opening' && oaPhase !== 'opened') return;
    oaPhase = 'closing';
    oaLog('closing', { reason: reason || '' });
    cleanup();
  }
  window.__mlibOaClose = function () { startClosing('user'); };
  window.__mlibOaShowError = function (msg) { var l = overlay && overlay.querySelector('.mlib-oa-tracks'); if (l) { l.innerHTML = '<div class="am-album-status" data-tone="warn">' + msg + '</div>'; } };
  window.__mlibOaApplyData = function (src) {
    oaLog('apply:called', { tracks: (src && src.tracks || []).length, ready: !!(src && src.ready) });
    try { if (window.__mlibOaCancelTimeout) window.__mlibOaCancelTimeout(); } catch (e) {}
    if (!overlay || !src) return;
    if (src !== panelSource) return;
    var side = overlay.querySelector('.mlib-oa-side');
    if (!side) return;   // 面板还没建：等 buildDetailPanel 时用最新 src
    var list = side.querySelector('.mlib-oa-tracks');
    var old = side.querySelector('.am-album-status');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    if (list) fillTracksEl(list, src);
    var factsEl = side.querySelector('.am-album-facts');
    var factsLine = factsText(src);
    if (factsEl) { factsEl.textContent = factsLine; factsEl.hidden = !factsLine; }
    else if (factsLine) {
      var f = document.createElement('div');
      f.className = 'am-album-facts';
      f.textContent = factsLine;
      var title = side.querySelector('.am-album-title');
      if (title && title.nextSibling) side.insertBefore(f, title.nextSibling.nextSibling || null);
      else side.appendChild(f);
    }
  };
  window.__mlibOaRefresh = window.__mlibOaApplyData;
  function cleanup() {
    if (oaPhase !== 'closing' && oaPhase !== 'closed' && oaPhase !== 'timeout-cleanup') { console.error('[oa] cleanup() called outside closing', oaPhase); }
    if (gridRef && gridRef.__mlibOaWatchdog) { clearTimeout(gridRef.__mlibOaWatchdog); gridRef.__mlibOaWatchdog = 0; }
    window.__mlibOaActiveId = 0;
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    _oaBuilt = false;
    try { if (heroCard) { heroCard.style.visibility = ''; } } catch (e) {}
    heroCard = null;
    if (_pendingReset) { var fn0 = _pendingReset; _pendingReset = null; try { fn0(); } catch (e) {} } coverEl = null; chromeEl = null; bgEl = null;
    document.body.classList.remove('mlib-opening');
    for (var i = 0; i < neighborCards.length; i += 1) {
      var card = neighborCards[i];
      if (neighborBase[i]) card.style.transform = neighborBase[i].base;
      card.style.removeProperty('--mlib-light');
      card.style.removeProperty('--mlib-blur');
    }
    neighborCards = []; neighborBase = [];
    busy = false;
  }

  function tailSettle(fromRect) {
    var t0 = performance.now();
    function step(now) {
      var k = clamp01((now - t0) / MLIB_OA_TAIL);
      var e = easeOutCubic(k);
      if (coverEl) {
        var r = {
          left: lerp(fromRect.left, endRect.left, e),
          top: lerp(startRect.top, endRect.top, 1),
          width: lerp(fromRect.width, endRect.width, e),
          height: lerp(fromRect.height, endRect.height, e)
        };
        setRect(coverEl, r);
        coverEl.style.transform = 'perspective(1200px) rotateY(' + (side * 10 * (1 - e)).toFixed(2) + 'deg)';
      }
      if (overlay) overlay.style.opacity = String(1 - k);
      if (k < 1) { rafId = requestAnimationFrame(step); } else { showDetail(); }
    }
    rafId = requestAnimationFrame(step);
  }

  // 详情面板几何：居中面板（与 CSS 保持一致的取法）
  function panelRect() {
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var w = Math.min(1240, Math.round(vw * 0.92));
    var h = Math.min(720, Math.round(vh * 0.84));
    var left = Math.round((vw - w) / 2);
    var top = Math.round((vh - h) / 2);
    // 封面区取正方形（边长 = 面板高），保证封面不被左右裁切
    var heroW = Math.round(Math.min(h, Math.max(320, w - 360)));
    return { left: left, top: top, width: w, height: h, heroW: heroW };
  }

  function waitForCover(cb) {
    var tries = 0;
    (function poll() {
      var r = coverTarget ? coverTarget.getBoundingClientRect() : null;
      if ((r && r.width > 40 && r.height > 40) || tries > 70) { cb(r); return; }
      tries += 1;
      requestAnimationFrame(poll);
    })();
  }

  function currentProvider() {
    try { return (typeof mlibActiveSource === 'string' && mlibActiveSource) ? mlibActiveSource : 'apple'; }
    catch (e) { return 'apple'; }
  }
  function stripSourcePrefix(id) { return String(id || '').replace(/^(ne|kg|qq|qs|sp|am):/i, ''); }
  function providerOfId(id) {
    var m = /^(ne|kg|qq|qs|sp):/i.exec(String(id || ''));
    if (!m) return null;
    return ({ ne: 'netease', kg: 'kugou', qq: 'qq', qs: 'qishui', sp: 'spotify' })[m[1].toLowerCase()] || null;
  }
  // 旧详情页直接把**带前缀的 id**交给接口（服务端各自剥前缀）；这里保持一致
  function albumTracksUrl(provider, id) {
    var enc = encodeURIComponent(id);
    if (provider === 'apple') return '/api/apple/library/album/tracks?id=' + enc + '&limit=100';
    if (provider === 'kugou') return '/api/kugou/library/album/tracks?id=' + enc;
    if (provider === 'qq') return '/api/qq/library/album/tracks?id=' + enc;
    if (provider === 'qishui') return '/api/qishui/library/album/tracks?id=' + enc;
    if (provider === 'spotify') return '/api/spotify/library/album/tracks?id=' + enc;
    return '/api/netease/library/album/tracks?id=' + enc;
  }
  function playlistTracksUrl(provider, id) {
    var k = encodeURIComponent(stripSourcePrefix(id));
    if (provider === 'apple') return '/api/apple/playlist/tracks?id=' + encodeURIComponent(id) + '&all=1';
    if (provider === 'kugou') return '/api/kugou/library/playlist/tracks?id=' + k;
    if (provider === 'qq') return '/api/qq/library/playlist/tracks?id=' + k;
    if (provider === 'qishui') return '/api/qishui/library/playlist/tracks?id=' + k;
    if (provider === 'spotify') return '/api/spotify/library/playlist/tracks?id=' + k;
    return '/api/playlist/tracks?id=' + k;
  }
  // 归一化只用于展示；必须保留原始字段（id / provider / albumId / durationMs…），
  // 否则 playSongsInApp → toPlayableSong 会因缺 id 把整列过滤掉（非 Apple 源静默不播）。
  var __mlibAppleIndex = null;
  var __mlibAppleIndexEmpty = false;
  var __mlibAppleLoggedIn = null;
  // Apple 侧需要 media user token；未登录的国内源用户不应触发任何 Apple 请求
  function appleAccountReady() {
    if (__mlibAppleLoggedIn !== null) return __mlibAppleLoggedIn;
    __mlibAppleLoggedIn = fetch('/api/apple/account/status', { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (j) { return !!(j && j.loggedIn === true); })
      .catch(function () { return false; });
    return __mlibAppleLoggedIn;
  }
  function appleLibraryIndex() {
    if (__mlibAppleIndexEmpty) return Promise.resolve({ albums: [] });
    if (!__mlibAppleIndex) {
      __mlibAppleIndex = fetch('/api/apple/library/index', { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .catch(function () { return { albums: [] }; });
    }
    return __mlibAppleIndex;
  }
  function normAlbumName(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[（(][^）)]*[）)]/g, ' ')
      .replace(/\s*[-–—]\s*(single|ep|album|lp)\b.*$/i, ' ')
      .replace(/[^0-9a-z\u4e00-\u9fa5]+/g, '');
  }
  // 国内源简介的营销词（命中即整段丢弃）
  var DESC_SPAM_BASE = ['购买', '数字专辑', '抽奖', '领取', '客服', '官网', '链接', '限时', '折扣', '优惠', '预售', '签售', '扫码', '立即抢购', '活动详情', '兑换', '试听下载', '元/', '会员'];
  var DESC_SPAM_BY_SOURCE = {
    qq: ['QQ群', 'qq群', '专属编', '数字音乐', '首发', '打榜', '应援', '福利', '抽选', '购买链接', '免费试听', '试听', '权益', '折扣', '优惠', '购买', '单曲购买', '专辑购买', '下载', '联系', '客服', '活动'],
    netease: ['网易云音乐', '云村', '独家', '首发', '歌单', '评论区', '关注', '动态', '推荐位'],
    kugou: ['酷狗', '首发', '独家', '会员专享', '试听'],
    qishui: ['汽水', '抖音', '字节', '独家', '会员'],
    spotify: ['Spotify', 'premium'],
    apple: ['未经许可', '不得转载', '版权所有', 'copyright', '℗', '©']
  };
  function spamWordsFor(provider) {
    return DESC_SPAM_BASE.concat(DESC_SPAM_BY_SOURCE[provider] || []);
  }
  function scoreDescription(text, provider) {
    var t = String(text || '').trim();
    if (!t) return { score: 0, spam: 0, urls: 0 };
    var spam = 0;
    spamWordsFor(provider || 'apple').forEach(function (w) { if (t.indexOf(w) >= 0) spam += 1; });
    var urls = (t.match(/https?:\/\//g) || []).length;
    var digits = (t.match(/\d/g) || []).length;
    var len = t.length;
    var score = 1;
    score -= Math.min(0.6, spam * 0.12);
    score -= Math.min(0.2, urls * 0.1);
    score -= Math.min(0.15, digits / Math.max(80, len) * 0.6);
    if (len < 40) score -= 0.1;
    if (len > 600) score -= 0.08;
    return { score: Math.max(0, Math.min(1, score)), spam: spam, urls: urls };
  }
  // 分段清洗：按句切，丢弃营销句，保留前若干句
  function sanitizeDescription(text, provider) {
    var raw = String(text || '')
      .replace(/【[^】]*】/g, ' ')
      .replace(/[【】]/g, ' ');
    var words = spamWordsFor(provider || 'apple');
    var parts = raw.split(/[。！？\n]+/).map(function (s) { return s.trim(); })
      .filter(function (s) { return s && /[\u4e00-\u9fa5A-Za-z0-9]/.test(s) && s.length > 5; });
    var kept = [];
    parts.forEach(function (p) {
      var hit = words.some(function (w) { return p.indexOf(w) >= 0; });
      if (/https?:\/\//.test(p)) hit = true;
      if (!hit) kept.push(p);
    });
    var text2 = kept.join('。');
    if (text2.length > 260) text2 = text2.slice(0, 258).replace(/[，、；]$/, '') + '…';
    return { text: text2 || '', kept: kept.length, total: parts.length };
  }
  // 用专辑名 + 艺人在 Apple 资料库里找同名专辑，再取编辑简介（质量最高）
  async function appleNotesByMeta(title, artist) {
    try {
      if (!(await appleAccountReady())) return '';   // 没登录 Apple：直接放弃，不产生任何请求
      var idx = await appleLibraryIndex();
      var list = (idx && idx.albums) || [];
      if (!list.length) { __mlibAppleIndexEmpty = true; return ''; }
      var nt = normAlbumName(title);
      if (!nt) return '';
      var na = String(artist || '').toLowerCase().trim();
      var best = null;
      for (var i = 0; i < list.length; i += 1) {
        var a = list[i];
        var n = normAlbumName(a && a.name);
        if (!n) continue;
        var nameOk = n === nt || (n.length > 3 && (n.indexOf(nt) >= 0 || nt.indexOf(n) >= 0));
        if (!nameOk) continue;
        var art = String((a && a.artist) || '').toLowerCase();
        var artistOk = !na || art.indexOf(na) >= 0 || na.indexOf(art) >= 0;
        if (artistOk) { best = a; break; }
        if (!best) best = a;
      }
      if (!best || !best.id) return '';
      var res = await fetch('/api/apple/library/album/notes?id=' + encodeURIComponent(best.id), { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .catch(function () { return {}; });
      var an = res && res.albumNotes;
      var notes = an && an.editorialNotes;
      var text = '';
      if (typeof notes === 'string') text = notes;
      else if (notes && typeof notes === 'object') text = String(notes.standard || notes.short || '');
      if (!text && an && typeof an.description === 'string') text = an.description;
      return cleanDesc(text);
    } catch (e) { return ''; }
  }
  function cleanDesc(raw) {
    return String(raw || '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }
  function normalizeSong(t, i) {
    var dur = Number(t && (t.duration || t.durationMs || t.dt || 0)) || 0;
    if (dur > 10000) dur = Math.round(dur / 1000);   // 毫秒 → 秒
    return Object.assign({}, t, {
      name: String((t && (t.name || t.title)) || '未命名曲目'),
      duration: dur,
      trackNumber: Number(t && (t.trackNumber || t.no)) || (i + 1)
    });
  }

  // 黑胶模式不再打开旧详情弹窗：自己拉数据
  function panelSourceOf(grid, card) {
    var isPlaylist = grid && grid.id === 'mlib-playlists-grid';
    var nameEl = card.querySelector('.mlib-album-name');
    var subEl = card.querySelector('.mlib-album-sub');
    var title = nameEl ? String(nameEl.textContent || '').trim() : '';
    var sub = subEl ? String(subEl.textContent || '').trim() : '';
    return {
      isPlaylist: isPlaylist,
      provider: providerOfId(isPlaylist ? String(card.getAttribute('data-mlib-playlist-id') || '') : String(card.getAttribute('data-album-id') || ''))
        || (grid && grid.dataset && grid.dataset.mlibSource)
        || currentProvider(),
      id: isPlaylist ? String(card.getAttribute('data-mlib-playlist-id') || '') : String(card.getAttribute('data-album-id') || ''),
      title: title,
      sub: sub,
      artist: sub,
      cover: mlibSlabCoverOf ? mlibSlabCoverOf(card) : (card.querySelector('.mlib-art img') || {}).src || '',
      tracks: [],
      total: 0,
      desc: '',
      ready: false
    };
  }

  var detailSeq = 0;
  function renderPanel(src) {
    if (!overlay || !src || src !== panelSource) return;
    ['mlib-hero-page', 'mlib-flip', 'mlib-oa-detail', 'mlib-oa-close', 'mlib-oa-scrim'].forEach(function (cls) {
      var n = overlay.querySelectorAll('.' + cls);
      for (var i = 0; i < n.length; i += 1) n[i].parentNode.removeChild(n[i]);
    });
    buildDetailPanel();
    _oaBuilt = true;
  }
  window.__mlibOaRenderPanel = renderPanel;
  window.__mlibDescClean = sanitizeDescription;
  window.__mlibDescScore = scoreDescription;
  window.__mlibOaRetry = function () { if (panelSource) loadPanelData(panelSource); };

  async function loadPanelData(src) {
    var seq = ++detailSeq;
    src.seq = seq;
    src.status = 'loading';
    src.error = '';
    src.tracks = [];
    src.total = 0;
    renderPanel(src);
    var enc = encodeURIComponent;
    var artist = String(src.sub || '').split('·')[0].trim();
    // 简介解析（旧详情的 stripEditorialHtml 等价最小实现）
    function applyNotes(an) {
      if (!an) return;
      var notes = an.editorialNotes;
      var text = '';
      if (typeof notes === 'string') text = notes;
      else if (notes && typeof notes === 'object') text = String(notes.standard || notes.short || '');
      if (!text && typeof an.description === 'string') text = an.description;
      text = cleanDesc(text);
      if (text && !src.desc) src.desc = text;
    }
    async function fetchJson(url) {
      try {
        var r = await fetch(url, { credentials: 'same-origin' });
        var j = await r.json();
        return j || {};
      } catch (e) { return { error: 'NETWORK' }; }
    }
    function parseList(j) {
      src.error = String((j && (j.error || j.reason)) || '');
      src.tracks = ((j && (j.songs || j.tracks)) || []).map(normalizeSong);
      src.total = Number(j && (j.total || src.tracks.length)) || src.tracks.length;
      // 非 Apple 源：专辑简介随曲目接口一起返回（album.description），旧详情页也是从这里取的
      var alb = (j && j.album) || null;
      if (alb) {
        var d = cleanDesc(alb.description || alb.desc);
        if (d && !src.desc) src.desc = d;
        if (alb.releaseDate) src.releaseDate = String(alb.releaseDate);
        if (!src.sub && alb.artist) src.sub = String(alb.artist);
      }
    }
    async function loadTracksList() {
      var url = src.isPlaylist ? playlistTracksUrl(src.provider, src.id) : albumTracksUrl(src.provider, src.id);
      var j = await fetchJson(url);
      if (seq !== detailSeq) return;
      parseList(j);
    }
    try {
      if (src.provider === 'apple' && !src.isPlaylist && src.id) {
        var rb = await fetchJson('/api/apple/library/album/rebuilt?id=' + enc(src.id)
          + '&name=' + enc(src.title || '') + '&artist=' + enc(artist));
        if (seq !== detailSeq) return src;
        if (rb && rb.ok && Array.isArray(rb.verified) && rb.verified.length) {
          src.tracks = rb.verified.map(normalizeSong);
          src.total = src.tracks.length;
          src.rebuilt = true;
          if (rb.albumNotes) applyNotes(rb.albumNotes);
        } else {
          await loadTracksList();
          if (seq !== detailSeq) return src;
        }
        try {
          var notesRes = await fetchJson('/api/apple/library/album/notes?id=' + enc(src.id));
          if (seq === detailSeq) applyNotes(notesRes && notesRes.albumNotes);
        } catch (e) {}
      } else {
        await loadTracksList();
        if (seq !== detailSeq) return src;
      }
    } catch (e) {
      if (seq === detailSeq) src.error = src.error || 'NETWORK';
    }
    if (seq !== detailSeq) return src;
    // MusicBrainz 骨架：校正专辑曲目总数并提供 MBID（无密钥，服务端 1 req/s 限速）
    try {
      var qa = '?artist=' + encodeURIComponent(artist) + '&album=' + encodeURIComponent(src.title || '');
      var mbr = await fetch('/api/meta/musicbrainz' + qa, { credentials: 'same-origin' }).then(function (r) { return r.json(); }).catch(function () { return {}; });
      if (seq !== detailSeq) return src;
      if (mbr && mbr.ok && mbr.match) {
        src.mb = mbr.match;
        if (mbr.match.trackCount) src.total = mbr.match.trackCount;
      }
    } catch (e) {}
    // 简介择优（第 1–3 步）：非 Apple 先用 Apple 编辑简介；没有就清洗 + 评分
    if (src.provider !== 'apple' && !src.isPlaylist) {
      var q0 = scoreDescription(src.desc, src.provider);
      if (!src.desc || q0.score < 0.72) {
        var better = await appleNotesByMeta(src.title, artist);
        if (seq !== detailSeq) return src;
        // Apple 不可用/未命中：用 TheAudioDB 的编辑简介（免费 key 走服务端代理）
        if (!better) {
          try {
            var tadb = await fetch('/api/meta/audiodb?artist=' + encodeURIComponent(artist) + '&album=' + encodeURIComponent(src.title || '') + '&year=' + encodeURIComponent(String((src.sub || '').split('·')[1] || '').trim()), { credentials: 'same-origin' })
              .then(function (r) { return r.json(); }).catch(function () { return {}; });
            if (seq !== detailSeq) return src;
            if (tadb && tadb.ok && tadb.match && tadb.match.description) {
              var td = cleanDesc(tadb.match.description);
              if (td) {
                better = td;
                src.descSource = 'TheAudioDB（' + (tadb.match.descriptionLang === 'zh' ? '中文' : '英文') + '）';
                src.descLang = tadb.match.descriptionLang === 'zh' ? 'zh' : 'en';
              }
            }
          } catch (e) {}
        }
        if (better) {
          src.desc = better;
          src.descSource = 'Apple Music（编辑简介）';
          src.descLang = 'zh';
          src.descScore = 0.95;
        } else if (src.desc) {
          var san = sanitizeDescription(src.desc, src.provider);
          if (san.text) src.desc = san.text;
          src.descSource = ({ qq: 'QQ 音乐', kugou: '酷狗音乐', netease: '网易云音乐', qishui: '汽水音乐', spotify: 'Spotify' })[src.provider] || '原来源';
          src.descScore = scoreDescription(src.desc, src.provider).score;
        }
      }
      // 未走 Apple 择优也补上来源标注（高分段直接采用原来源文案）
      if (src.desc && !src.descSource) {
        src.descSource = ({ qq: 'QQ 音乐', kugou: '酷狗音乐', netease: '网易云音乐', qishui: '汽水音乐', spotify: 'Spotify' })[src.provider] || '原来源';
        src.descScore = scoreDescription(src.desc, src.provider).score;
      }
    } else if (src.provider === 'apple' && src.desc) {
      src.descSource = 'Apple Music（编辑简介）';
      src.descScore = 0.95;
    }
    src.ready = true;
    src.status = (src.tracks && src.tracks.length) ? 'ready' : (src.error ? 'error' : 'empty');
    oaLog('data:ready', { tracks: src.tracks.length, status: src.status, error: src.error || '' });
    renderPanel(src);
    return src;
  }
  var openSeq = 0;
  var _oaDataTimer = 0;
  function begin(grid, card, freezeP) {
    if (!grid || !card) return;
    // phase 守卫：opening/opened 期间不允许再次 begin（④ 只改这一处行为）
    if (oaPhase === 'opening' || oaPhase === 'opened') return;
    if (busy) return;
    var openId = ++openSeq;
    window.__mlibOaActiveId = openId;
    var ids = modalIdsFor(grid);
    modalEl = document.getElementById(ids.modal);
    coverTarget = document.getElementById(ids.cover);
    if (!modalEl || !coverTarget) return;
    busy = true;
    oaPhase = 'opening';
    oaLog('begin', { src: srcTitleSafe() });
    freezeAt = freezeP == null ? null : freezeP;
    spineColor = card.style.getPropertyValue('--mlib-spine') || '#1b2a2e';
    var img = card.querySelector('.mlib-art img');
    coverSrc = img ? img.src : '';
    spineText = (card.querySelector('.mlib-slab-spine-text') || {}).textContent || '';
    var cardRect = card.getBoundingClientRect();
    var spineEl = card.querySelector('.mlib-slab-spine');
    var spineRect = spineEl ? spineEl.getBoundingClientRect() : cardRect;
    startRect = { left: spineRect.left, top: spineRect.top, width: Math.max(40, spineRect.width), height: spineRect.height };
    heroCard = card;
    if (!freezeP) { try { card.style.visibility = 'hidden'; } catch (e) {} }
    side = (cardRect.left + cardRect.width / 2) < window.innerWidth / 2 ? 1 : -1;
    spacing = (typeof mlibSlabMetrics === 'function' ? mlibSlabMetrics(grid).spacing : 96) || 96;
    var cards = cardsOf(grid);
    var clickedIndex = cards.indexOf(card);
    neighborCards = []; neighborBase = [];
    for (var i = 0; i < cards.length; i += 1) {
      if (i === clickedIndex || cards[i].style.display === 'none') continue;
      neighborCards.push(cards[i]);
      neighborBase.push({ base: cards[i].style.transform || '', dist: Math.abs(i - clickedIndex), dir: i < clickedIndex ? -1 : 1 });
    }
    panelSource = panelSourceOf(grid, card);
    loadPanelData(panelSource);
    (function () {
      var wd = setTimeout(function () {
        if (openId !== window.__mlibOaActiveId) return;
        if (overlay && _oaBuilt) return;          // 覆盖层已建起：动画正常，不干预
        oaLog('watchdog-fire');
        startClosing('动画未能启动');
      }, 1600);
      grid.__mlibOaWatchdog = wd;
    })();
    // 硬兜底：无论数据/面板是否成功，最多 6s 后必须结束（清理并恢复书架）
    // 数据超时：右侧置错误占位，保持展开，绝不 cleanup；数据到达即取消
    var myDataTimer = setTimeout(function () {
      if (openId !== window.__mlibOaActiveId) return;
      if (oaPhase !== 'opening' && oaPhase !== 'opened') return;
      oaLog('data-timeout');
      if (panelSource && panelSource.status === 'loading') {
        panelSource.status = 'error';
        panelSource.error = '加载超时';
        renderPanel(panelSource);
      }
    }, 8000);
    window.__mlibOaCancelTimeout = function () {
      if (window.__mlibOaActiveId !== openId) return;   // 过期回调不取消新请求的计时器
      clearTimeout(myDataTimer);
    };
    
    (function () {
      var pr = panelRect();
      endRect = { left: pr.left, top: pr.top, width: pr.heroW, height: pr.height };
      buildOverlay(card, startRect);
      // 页面级背景固定为中性深色：不再按封面取色铺满整屏（详情页主题只作用于面板本身）
      if (freezeAt != null) { applyP(freezeAt); return; }
      var t0 = performance.now();
      (function step(now) {
        var p = clamp01((now - t0) / MLIB_OA_DURATION);
        applyP(p);
        if (p < 1) { rafId = requestAnimationFrame(step); return; }
        var cur = { left: endRect.left + 50, top: endRect.top, width: endRect.width, height: endRect.height };
        tailSettle(cur);
      })(t0);
    })();
  }
  // 点击拦截：黑胶墙里的专辑/歌单卡片
  document.addEventListener('click', function (event) {
    // 默认关闭：动画尚未完成端到端验收，先保证点击行为与原来一致；
    // 验收时执行 window.__mlibOpenAnimEnable(true) 打开。
    if (!window.__mlibOpenAnimEnabled) return;
    if (!vinylActive() || busy) return;
    var target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('[data-mlib-skip-open-anim]')) return;
    var card = target.closest('.mlib-album-card');
    if (!card || card.classList.contains('mlib-slab-reflection')) return;
    if (target.closest('.mlib-play-btn')) return;
    var grid = card.closest('#mlib-albums-grid, #mlib-playlists-grid');
    if (!grid) return;
    // 黑胶模式由新详情面板接管：阻止应用自己的旧详情处理器
    event.preventDefault();
    event.stopPropagation();
    try { begin(grid, card); } catch (e) { cleanup(); }
  }, true);

  // 切源 / 切视图：收掉动画与面板，并把薄板的 3D 面与反光全部拆掉重建。
  // 只收动画不够 —— 卡片重渲染后旧面片/反光失去 inline transform，会按默认尺寸铺成巨幅封面。
  function teardownWalls() {
    if (typeof teardownMlibSlabGrid !== 'function') return;
    ['mlib-albums-grid', 'mlib-playlists-grid'].forEach(function (id) {
      var g = document.getElementById(id);
      if (!g) return;
      try { teardownMlibSlabGrid(g); } catch (e) {}
    });
  }
  function forceCloseDetail() {
    try {
      oaPhase = 'closed';
      busy = false;
      window.__mlibOaActiveId = 0;
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      overlay = null;
      document.body.classList.remove('mlib-opening');
      if (heroCard) { heroCard.style.visibility = ''; heroCard = null; }
    } catch (e) {}
  }
  function abortAll() {
    forceCloseDetail();
    try { if (typeof sweepMlibSlabParts === 'function') sweepMlibSlabParts(); } catch (e) {}
  }
  // 手动恢复入口（排查用）
  window.__mlibRebuildWall = function () {
    ['mlib-albums-grid', 'mlib-playlists-grid'].forEach(function (id) {
      var g = document.getElementById(id);
      if (g && typeof resetMlibSlabGrid === 'function') resetMlibSlabGrid(g);
    });
  };
  // 从播放器/粒子舞台进入音乐库：沿用「清空重载」方案，避免旧图层残留导致卡死/空白
  function mlibLibraryEnterHook() {
    try {
      forceCloseDetail();
      setTimeout(function () {
        try {
          ['mlib-albums-grid', 'mlib-playlists-grid'].forEach(function (id) {
            var g = document.getElementById(id);
            if (!g) return;
            try { if (typeof teardownMlibSlabGrid === 'function') teardownMlibSlabGrid(g); } catch (e) {}
            try { if (typeof isMlibVinylActive === 'function' && isMlibVinylActive()) resetMlibSlabGrid(g); } catch (e) {}
          });
        } catch (e) {}
      }, 300);
    } catch (e) {}
  }
  document.addEventListener('click', function (event) {
    var t = event.target;
    if (!t || !t.closest) return;
    if (t.closest('#music-library-btn')) mlibLibraryEnterHook();
  }, true);
  (function watchLibraryVisible() {
    var lib = document.getElementById('music-library');
    if (!lib) { setTimeout(watchLibraryVisible, 800); return; }
    var wasVisible = lib.offsetParent !== null;
    try {
      new MutationObserver(function () {
        var vis = lib.offsetParent !== null;
        if (vis && !wasVisible) mlibLibraryEnterHook();
        wasVisible = vis;
      }).observe(lib, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    } catch (e) {}
  })();
  // 源变化兜底（有些切换不经过导航点击）
  var lastSourceSeen = null;
  setInterval(function () {
    var cur = null;
    try { cur = currentProvider(); } catch (e) { return; }
    if (lastSourceSeen === null) { lastSourceSeen = cur; return; }
    if (cur !== lastSourceSeen) { lastSourceSeen = cur; abortAll(); }
  }, 800);
  document.addEventListener('click', function (event) {
    var t = event.target;
    if (!t || !t.closest) return;
    if (t.closest('#mlib-nav-children-source .mlib-nav-item') || t.closest('#mlib-nav-children-views .mlib-nav-item')) abortAll();
  }, true);
  window.addEventListener('mlib:source-changed', abortAll);

  window.__mlibOpenAnimEnable = function (on) { window.__mlibOpenAnimEnabled = on !== false; return window.__mlibOpenAnimEnabled; };

  // 测试/验收钩子：冻结在指定 p 便于截图
  window.__mlibOpenAnimPreview = function (p) {
    if (busy) { applyP(p); return true; }
    var grid = document.getElementById('mlib-albums-grid');
    if (!grid || grid.hidden) grid = document.getElementById('mlib-playlists-grid');
    if (!grid) return false;
    if (!vinylActive()) return false;
    var cards = cardsOf(grid);
    var target = null;
    for (var i = 0; i < cards.length; i += 1) {
      if (cards[i].dataset.mlibSlab === '1' && cards[i].style.display !== 'none') { target = cards[i]; break; }
    }
    if (!target) return false;
    target.dataset.mlibSkipOpenAnim = '1';
    target.click();
    delete target.dataset.mlibSkipOpenAnim;
    begin(grid, target, p);
    return true;
  };
  window.__mlibOpenAnimPlay = function () {
    freezeAt = null;
    var grid = document.getElementById('mlib-albums-grid');
    if (!grid) return false;
    var cards = cardsOf(grid);
    for (var i = 0; i < cards.length; i += 1) {
      if (cards[i].dataset.mlibSlab === '1' && cards[i].style.display !== 'none') { cards[i].click(); begin(grid, cards[i]); return true; }
    }
    return false;
  };
})();