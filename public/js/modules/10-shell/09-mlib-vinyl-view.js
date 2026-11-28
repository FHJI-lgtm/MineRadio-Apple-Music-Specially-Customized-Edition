'use strict';
// ============================================================
// 资料库视图风格：网格（默认）/ 黑胶墙（薄板 · 一点透视）
//
// 与验收原型 public/lab/3d-album-wall 同一空间模型：
//   · 每张专辑 = w(纵深 1000) × h(高 430) × t(厚 34) 的薄板，绕 Y 轴转 90° 站立；
//   · 沿 X 轴排成一排（间距 96），舞台 perspective 正对，消失点在屏幕中央；
//   · 中间只露书脊、两侧露出封面 —— 由投影几何产生；
//   · 书脊底色取封面主色；下方地板倒影；离心越远越模糊越暗。
//
// 接入方式：**不改数据层**。直接把 06-music-library.js 渲染出来的现有卡片
// 就地改造成薄板（正面复用原 .mlib-art 节点，背面/书脊/纸边按需生成），
// 因此点击、播放、详情页等委托逻辑全部保持原样。
// ============================================================

var MLIB_SLAB_W = 1000;
var MLIB_SLAB_H = 430;
var MLIB_SLAB_T = 34;
var MLIB_SLAB_SPACING = 96;
var MLIB_SLAB_FLOOR_Y = 180;   // 地板线（相对舞台中心，向下为正）
var MLIB_SLAB_CENTER_Y = MLIB_SLAB_FLOOR_Y - MLIB_SLAB_H / 2;
var MLIB_SLAB_CENTER_Z = -MLIB_SLAB_W / 2;

function normalizeMlibViewStyle(value) {
  return value === 'vinyl' ? 'vinyl' : 'grid';
}

function mlibVinylLibraryEl() { return document.getElementById('music-library'); }

function mlibVinylActiveView() {
  var active = document.querySelector('#mlib-nav-children-views .mlib-nav-item.is-active');
  return active ? String(active.getAttribute('data-mlib-view') || '') : '';
}

function isMlibVinylActive() {
  var lib = mlibVinylLibraryEl();
  return !!(lib && lib.classList.contains('mlib-vinyl-style'));
}

function mlibVinylGrids() {
  return ['mlib-albums-grid', 'mlib-playlists-grid']
    .map(function (id) { return document.getElementById(id); })
    .filter(Boolean);
}

function mlibSlabStageOf(grid) {
  return grid && grid.closest ? grid.closest('.mlib-view') : null;
}

function clampNum(v, a, b) { return Math.max(a, Math.min(b, v)); }

// 按舞台尺寸自适应取景：薄板尺寸/间距/地板线全部跟随舞台高度，
// 保证整排薄板永远完整落在舞台内（不再出现顶部被裁切）。
function mlibSlabMetrics(grid) {
  var stage = mlibSlabStageOf(grid);
  var stageH = stage ? stage.clientHeight : 0;
  if (!stageH) stageH = 480;
  var h = Math.max(260, Math.min(430, stageH * 0.66));
  var ratio = h / 430;
  var w = 1000 * ratio;
  var t = 34 * ratio;
  var spacing = 96 * ratio;
  var floor = 180 * ratio;
  var centerY = floor - h / 2;
  if (grid) {
    grid.style.setProperty('--mlib-slab-w', w.toFixed(1) + 'px');
    grid.style.setProperty('--mlib-slab-h', h.toFixed(1) + 'px');
    grid.style.setProperty('--mlib-slab-t', t.toFixed(1) + 'px');
  }
  return { h: h, w: w, t: t, spacing: spacing, floor: floor, centerY: centerY, centerZ: -w / 2 };
}

function mlibSlabState(grid) {
  if (!grid.__mlibSlab) {
    grid.__mlibSlab = { pos: 0, velocity: 0, raf: 0, cards: [], reflections: [], dragging: false, bound: false, internalUntil: 0, rendering: false };
  }
  return grid.__mlibSlab;
}

// 自己写 DOM 后立刻取走 observer 记录，避免重置触发自己造成的死循环
function drainMlibSlabRecords(grid) {
  var obs = grid && grid.__mlibSlabObs;
  if (obs) { try { obs.takeRecords(); } catch (e) {} }
}
// 全局清理上一轮残留：反光整块移除；面片若已不在活着的卡片里也移除
function sweepMlibSlabParts() {
  var parts = document.querySelectorAll('[data-mlib-slab-part="1"]');
  for (var i = 0; i < parts.length; i += 1) {
    var el = parts[i];
    if (el.classList && el.classList.contains('mlib-slab-reflection')) {
      if (el.parentNode) el.parentNode.removeChild(el);
      continue;
    }
    var card = el.closest ? el.closest('.mlib-album-card') : null;
    if (!card || !card.isConnected) { if (el.parentNode) el.parentNode.removeChild(el); }
  }
}

function mlibSlabCards(grid) {
  var list = [];
  var kids = grid.children;
  for (var i = 0; i < kids.length; i += 1) {
    if (kids[i].classList && kids[i].classList.contains('mlib-album-card')) list.push(kids[i]);
  }
  return list;
}

function mlibSlabCoverOf(card) {
  var img = card.querySelector('.mlib-art img');
  return img ? String(img.getAttribute('src') || '') : '';
}

// 把现有卡片补成 6 面薄板（按需，只在进入视野时调用）
function ensureMlibSlabFaces(card) {
  if (!card || card.dataset.mlibSlab === '1') return;
  card.dataset.mlibSlab = '1';
  var cover = mlibSlabCoverOf(card);
  card.__mlibCover = cover;
  var nameEl = card.querySelector('.mlib-album-name');
  var subEl = card.querySelector('.mlib-album-sub');
  var name = nameEl ? String(nameEl.textContent || '').trim() : '';
  var sub = subEl ? String(subEl.textContent || '').trim() : '';
  card.__mlibTitle = name;
  card.__mlibSub = sub;

  var back = document.createElement('div');
  back.className = 'mlib-slab-back';
  if (cover) {
    var inner = document.createElement('div');
    inner.className = 'mlib-slab-back-inner';
    inner.style.backgroundImage = 'url("' + cover.replace(/"/g, '%22') + '")';
    back.appendChild(inner);
  }

  var spine = document.createElement('div');
  spine.className = 'mlib-slab-spine';
  var spineText = document.createElement('span');
  spineText.className = 'mlib-slab-spine-text';
  spineText.textContent = sub ? name + ' · ' + sub : name;
  spine.appendChild(spineText);

  // 只保留可见度最高的两面：封底 + 书脊（远边/上下纸边几乎看不到，去掉省 3 个图层/卡）

  [back, spine].forEach(function (el) {
    el.setAttribute('data-mlib-slab-part', '1');
    el.setAttribute('data-mlib-slab-ready', '1');
  });
  card.appendChild(back);
  card.appendChild(spine);
  drainMlibSlabRecords(card.closest ? card.closest('.mlib-albums-shelf, #mlib-albums-grid, #mlib-playlists-grid') : null);
}

// 轻量镜像盒：只做反射里看得见的两张面
function ensureMlibSlabReflection(grid, state, index) {
  var existing = state.reflections[index];
  if (existing && existing.isConnected) return existing;
  var card = state.cards[index];
  if (!card) return null;
  var cover = card.__mlibCover || mlibSlabCoverOf(card);
  var refl = document.createElement('div');
  refl.className = 'mlib-slab-reflection';
  refl.setAttribute('aria-hidden', 'true');
  var front = document.createElement('div');
  front.className = 'mlib-slab-refl-front';
  if (cover) front.style.backgroundImage = 'url("' + cover.replace(/"/g, '%22') + '")';
  var spine = document.createElement('div');
  spine.className = 'mlib-slab-refl-spine';
  refl.setAttribute('data-mlib-slab-part', '1');
  front.setAttribute('data-mlib-slab-part', '1');
  spine.setAttribute('data-mlib-slab-part', '1');
  refl.appendChild(front);
  refl.appendChild(spine);
  grid.appendChild(refl);
  state.reflections[index] = refl;
  drainMlibSlabRecords(grid);
  return refl;
}

function mlibSlabShade(x, spacing) {
  var span = Math.max(1, spacing || 96);
  var d = Math.abs(x) / span;
  var light = 1 - Math.min(1, d / 14) * 0.42;
  var blur = 0;   // 不再做逐卡模糊（GPU 负载主要来源），远近平滑靠亮度/透明度
  return { light: light.toFixed(3), blur: blur.toFixed(2) + 'px' };
}

function mlibSlabRender(grid) {
  if (!grid) return;
  var state = mlibSlabState(grid);
  if (state.rendering) return;
  if (!state.cards.length) state.cards = mlibSlabCards(grid);
  if (!state.cards.length) return;
  state.rendering = true;
  state.internalUntil = performance.now() + 400;
  var stage = mlibSlabStageOf(grid);
  var M = mlibSlabMetrics(grid);
  // 可见窗口收紧：最多渲染 16 张/侧（原来可能 20+ 张），减少合成层数量
  var half = Math.min(16, Math.ceil(((stage ? stage.clientWidth : 1280) / 2 + M.w) / M.spacing) + 1);
  for (var i = 0; i < state.cards.length; i += 1) {
    var rel = i - state.pos;
    var card = state.cards[i];
    if (Math.abs(rel) > half) {
      if (card.style.display !== 'none') card.style.display = 'none';
      var hiddenRefl = state.reflections[i];
      if (hiddenRefl && hiddenRefl.style.display !== 'none') hiddenRefl.style.display = 'none';
      continue;
    }
    if (card.style.display === 'none') card.style.display = '';
    ensureMlibSlabFaces(card);
    // 反光只做中心附近，且资料库很大时整体关闭（每张反光 = 额外两个背景图层）
    var refl = (Math.abs(rel) <= 10 && state.cards.length <= 300)
      ? ensureMlibSlabReflection(grid, state, i)
      : null;
    var x = rel * M.spacing;
    var shade = mlibSlabShade(x, M.spacing);
    card.style.transform =
      'translate3d(' + x.toFixed(2) + 'px, ' + M.centerY.toFixed(1) + 'px, ' + M.centerZ.toFixed(1) + 'px)' +
      ' rotateY(90deg)';
    card.style.setProperty('--mlib-light', shade.light);
    card.style.setProperty('--mlib-blur', shade.blur);
    if (refl) {
      refl.style.display = '';
      refl.style.transform =
        'translate3d(' + x.toFixed(2) + 'px, ' + (2 * M.floor - M.centerY).toFixed(1) + 'px, ' + M.centerZ.toFixed(1) + 'px)' +
        ' rotateY(90deg) scaleY(-1)';
      refl.style.setProperty('--mlib-light', shade.light);
      if (card.style.getPropertyValue('--mlib-spine')) refl.style.setProperty('--mlib-spine', card.style.getPropertyValue('--mlib-spine'));
    }
    mlibSlabQueueSpineColor(card, refl);
  }
  state.internalUntil = performance.now() + 400;
  state.rendering = false;
  drainMlibSlabRecords(grid);
}

// ---- 书脊主色：/api/cover 代理 + canvas 采样 ----
var mlibSpineColorCache = {};
var mlibSpineColorQueue = [];
var mlibSpineColorBusy = 0;
var mlibSpineCanvas = document.createElement('canvas');
mlibSpineCanvas.width = 6; mlibSpineCanvas.height = 6;
var mlibSpineCtx = mlibSpineCanvas.getContext('2d', { willReadFrequently: true });

function mlibSlabQueueSpineColor(card, refl) {
  if (!card || !card.__mlibCover || card.__mlibSpineDone) return;
  card.__mlibSpineDone = true;
  var cover = card.__mlibCover;
  if (mlibSpineColorCache[cover]) {
    card.style.setProperty('--mlib-spine', mlibSpineColorCache[cover]);
    if (refl) refl.style.setProperty('--mlib-spine', mlibSpineColorCache[cover]);
    return;
  }
  mlibSpineColorQueue.push({ card: card, cover: cover });
  mlibSpineColorPump();
}

function mlibSpineColorPump() {
  while (mlibSpineColorBusy < 4 && mlibSpineColorQueue.length) {
    var job = mlibSpineColorQueue.shift();
    mlibSpineColorBusy += 1;
    mlibSpineColorSample(job.cover).then(function (color) {
      if (color) {
        mlibSpineColorCache[job.cover] = color;
        job.card.style.setProperty('--mlib-spine', color);
      }
    }).catch(function () {}).then(function () {
      mlibSpineColorBusy -= 1;
      mlibSpineColorPump();
    });
  }
}

function mlibSpineColorSample(cover) {
  return new Promise(function (resolve) {
    if (!cover) { resolve(null); return; }
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = function () {
      try {
        mlibSpineCtx.clearRect(0, 0, 6, 6);
        mlibSpineCtx.drawImage(img, 0, 0, 6, 6);
        var data = mlibSpineCtx.getImageData(0, 0, 6, 6).data;
        var r = 0, g = 0, b = 0, n = 0;
        for (var i = 0; i < data.length; i += 4) {
          var rr = data[i], gg = data[i + 1], bb = data[i + 2];
          var lum = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
          if (lum < 18 || lum > 244) continue;
          r += rr; g += gg; b += bb; n += 1;
        }
        if (!n) { resolve(null); return; }
        resolve('rgb(' + Math.round(r / n) + ',' + Math.round(g / n) + ',' + Math.round(b / n) + ')');
      } catch (e) { resolve(null); }
    };
    img.onerror = function () { resolve(null); };
    img.src = '/api/cover?url=' + encodeURIComponent(cover);
  });
}

// ---- 交互：拖拽 + 惯性 + 吸附 ----
function mlibSlabKick(grid) {
  var state = mlibSlabState(grid);
  if (state.raf) return;
  var last = 0;
  function tick(now) {
    state.raf = 0;
    var dt = Math.min(48, now - (last || now));
    last = now;
    if (state.dragging) { state.raf = requestAnimationFrame(tick); return; }
    if (Math.abs(state.velocity) > 0.00035) {
      state.pos = clampNum(state.pos + state.velocity * dt, 0, state.cards.length - 1);
      state.velocity *= Math.pow(0.935, dt / 16.7);
      mlibSlabRender(grid);
      state.raf = requestAnimationFrame(tick);
      return;
    }
    state.velocity = 0;
    var snap = Math.round(state.pos);
    var diff = snap - state.pos;
    if (Math.abs(diff) < 0.002) { state.pos = snap; mlibSlabRender(grid); return; }
    state.pos += diff * Math.min(1, 0.26 * (dt / 16.7));
    mlibSlabRender(grid);
    state.raf = requestAnimationFrame(tick);
  }
  state.raf = requestAnimationFrame(tick);
}

function bindMlibSlabInput(grid) {
  var state = mlibSlabState(grid);
  if (state.bound) return;
  var stage = mlibSlabStageOf(grid);
  if (!stage) return;
  state.bound = true;
  var down = false, lastX = 0, lastT = 0, moved = false;
  stage.addEventListener('pointerdown', function (e) {
    if (!isMlibVinylActive() || grid.hidden) return;
    if (e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button,a,input')) return;
    state.cards = mlibSlabCards(grid);
    down = true; moved = false; lastX = e.clientX; lastT = performance.now();
    state.dragging = true; state.velocity = 0;
    stage.classList.add('is-dragging');
    // 不调用 setPointerCapture：它会把后续 click 的目标重定向到舞台，
    // 导致卡片上的委托点击（播放/打开详情）收不到事件。
  });
  stage.addEventListener('pointermove', function (e) {
    if (!down) return;
    var dx = e.clientX - lastX;
    if (!moved && Math.abs(dx) < 3) return;
    moved = true;
    var now = performance.now();
    var dtm = Math.max(8, Math.min(120, now - lastT));
    lastT = now; lastX = e.clientX;
    var delta = -dx / mlibSlabMetrics(grid).spacing;
    state.pos = clampNum(state.pos + delta, 0, state.cards.length - 1);
    state.velocity = delta / dtm;
    mlibSlabRender(grid);
  });
  function end() {
    if (!down) return;
    down = false; state.dragging = false;
    stage.classList.remove('is-dragging');
    mlibSlabKick(grid);
  }
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('wheel', function (e) {
    if (!isMlibVinylActive() || grid.hidden) return;
    e.preventDefault();
    state.cards = mlibSlabCards(grid);
    state.pos = clampNum(state.pos + ((e.deltaY || 0) + (e.deltaX || 0)) / (mlibSlabMetrics(grid).spacing * 2.7), 0, state.cards.length - 1);
    mlibSlabRender(grid);
    mlibSlabKick(grid);
  }, { passive: false });
  stage.addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    state.cards = mlibSlabCards(grid);
    state.pos = clampNum(Math.round(state.pos) + (e.key === 'ArrowRight' ? 1 : -1), 0, state.cards.length - 1);
    mlibSlabKick(grid);
  });
  stage.addEventListener('click', function (e) {
    if (!moved) return;
    moved = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

// 切回网格：把就地改造过的卡片恢复原样（清内联 transform / 拆掉六个面 / 移除倒影）
function teardownMlibSlabGrid(grid) {
  var state = mlibSlabState(grid);
  state.internalUntil = performance.now() + 400;
  var cards = state.cards.length ? state.cards : mlibSlabCards(grid);
  cards.forEach(function (card) {
    card.style.transform = '';
    card.style.display = '';
    card.style.removeProperty('--mlib-light');
    card.style.removeProperty('--mlib-blur');
    card.style.removeProperty('--mlib-spine');
    card.dataset.mlibSlab = '';
    card.__mlibCover = '';
    card.__mlibSpineDone = false;
    ['mlib-slab-back', 'mlib-slab-spine', 'mlib-slab-far', 'mlib-slab-top', 'mlib-slab-bottom'].forEach(function (cls) {
      var nodes = card.querySelectorAll('.' + cls);
      for (var i = 0; i < nodes.length; i += 1) nodes[i].parentNode.removeChild(nodes[i]);
    });
  });
  state.reflections.forEach(function (r) { if (r && r.parentNode) r.parentNode.removeChild(r); });
  state.reflections = [];
  var leftovers = grid.querySelectorAll('.mlib-slab-reflection');
  for (var k = 0; k < leftovers.length; k += 1) leftovers[k].parentNode.removeChild(leftovers[k]);
  state.cards = [];
  state.pos = 0;
  state.velocity = 0;
  state.internalUntil = performance.now() + 400;
}

function resetMlibSlabGrid(grid) {
  if (!grid) return;
  // 展开期间挂起书架重建（置 pendingReset，收起后补跑一次）
  try {
    if (window.__mlibOaSuspendResets && window.__mlibOaSuspendResets()) {
      if (window.__mlibOaPendingReset) window.__mlibOaPendingReset(function () { resetMlibSlabGrid(grid); });
      return;
    }
  } catch (e) {}
  try { if (window.__mlibOaOpening && window.__mlibOaOpening()) console.trace('[oa] resetMlibSlabGrid during opening'); } catch (e) {}
  var state = mlibSlabState(grid);
  sweepMlibSlabParts();
  state.cards = mlibSlabCards(grid);
  state.reflections.forEach(function (r) { if (r && r.parentNode) r.parentNode.removeChild(r); });
  state.reflections = [];
  var fresh = state.cards.filter(function (c) { return c.dataset.mlibSlab !== '1'; });
  var changedSet = fresh.length > 0 || state.lastCount !== state.cards.length;
  state.lastCount = state.cards.length;
  if (changedSet) {
    // 从第一张专辑开始：把第 0 张放到画面左侧（而不是居中），整排向右侧延伸
    var stage0 = mlibSlabStageOf(grid);
    var viewW = stage0 ? stage0.clientWidth : window.innerWidth;
    var sp0 = mlibSlabMetrics(grid).spacing || 96;
    var startPos = Math.max(0, Math.round((viewW * 0.42) / sp0));
    state.pos = Math.min(startPos, Math.max(0, state.cards.length - 1));
    state.velocity = 0;
  }
  if (state.cards.length) mlibSlabRender(grid);
  drainMlibSlabRecords(grid);
  mlibSwSnapshot(grid, 'reset-done', { fresh: fresh.length, changedSet: changedSet });
  return fresh.length;
}
// ---- 胶囊（专辑 / 歌单） ----
function ensureMlibVinylPill() {
  var existing = document.getElementById('mlib-vinyl-view-switch');
  if (existing) return existing;
  var scroll = document.getElementById('music-library-scroll');
  if (!scroll) return null;
  var pill = document.createElement('div');
  pill.id = 'mlib-vinyl-view-switch';
  pill.className = 'mlib-vinyl-view-switch';
  pill.setAttribute('role', 'group');
  pill.setAttribute('aria-label', '资料库视图：专辑 / 歌单');
  pill.hidden = true;
  pill.innerHTML = '<button type="button" data-mlibview="albums">专辑</button>'
    + '<button type="button" data-mlibview="playlists">歌单</button>';
  pill.addEventListener('click', function (event) {
    var btn = event.target && event.target.closest ? event.target.closest('[data-mlibview]') : null;
    if (!btn) return;
    var nav = document.getElementById('mlib-nav-item-' + btn.getAttribute('data-mlibview'));
    if (nav) nav.click();
  });
  var navSection = document.getElementById('mlib-nav-section');
  if (navSection && navSection.parentElement === scroll) navSection.insertAdjacentElement('afterend', pill);
  else scroll.insertBefore(pill, scroll.firstChild);
  return pill;
}

function syncMlibVinylPill() {
  var pill = ensureMlibVinylPill();
  if (!pill) return;
  var view = mlibVinylActiveView();
  pill.hidden = !isMlibVinylActive();
  Array.prototype.forEach.call(pill.querySelectorAll('[data-mlibview]'), function (btn) {
    var on = btn.getAttribute('data-mlibview') === view;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function applyMlibViewStyle(value, opts) {
  opts = opts || {};
  var style = normalizeMlibViewStyle(value == null ? (typeof fx === 'object' && fx ? fx.mlibViewStyle : 'grid') : value);
  if (typeof fx === 'object' && fx) fx.mlibViewStyle = style;
  var lib = mlibVinylLibraryEl();
  if (lib) lib.classList.toggle('mlib-vinyl-style', style === 'vinyl');
  if (style === 'vinyl' && mlibVinylActiveView() === 'artists') {
    var albumsNav = document.getElementById('mlib-nav-item-albums');
    if (albumsNav) albumsNav.click();
  }
  var seg = document.getElementById('mlib-view-style-seg');
  if (seg) {
    Array.prototype.forEach.call(seg.querySelectorAll('[data-mlib-style]'), function (btn) {
      var on = btn.getAttribute('data-mlib-style') === style;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  syncMlibVinylPill();
  if (style === 'vinyl') {
    mlibVinylGrids().forEach(function (grid) {
      bindMlibSlabInput(grid);
      if (!grid.hidden) resetMlibSlabGrid(grid);
    });
    // 二次校准：切换到黑胶时舞台尺寸/布局可能首帧还没稳定（打包版更明显），
    // 再补渲染两次，避免卡片按错误尺寸摆放导致「一片空白」。
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        mlibVinylGrids().forEach(function (grid) { if (!grid.hidden) resetMlibSlabGrid(grid); });
      });
    });
    setTimeout(function () {
      mlibVinylGrids().forEach(function (grid) { if (!grid.hidden) resetMlibSlabGrid(grid); });
    }, 400);
  } else {
    mlibVinylGrids().forEach(function (grid) { teardownMlibSlabGrid(grid); });
  }
  if (opts.persist === true && typeof saveLyricLayout === 'function') {
    saveLyricLayout({ user: true, reason: 'mlibViewStyle' });
  }
  return style;
}
window.setMlibViewStyle = applyMlibViewStyle;

function disableMlibNativeDrag() {
  var lib = mlibVinylLibraryEl();
  if (!lib || lib.dataset.mlibNoDrag === '1') return;
  lib.dataset.mlibNoDrag = '1';
  lib.addEventListener('dragstart', function (event) {
    if (event.target && event.target.closest && event.target.closest('img,a[href],input')) event.preventDefault();
  });
}

function bindMlibViewStyleSeg() {
  var seg = document.getElementById('mlib-view-style-seg');
  if (!seg || seg.dataset.mlibStyleBound === '1') return;
  seg.dataset.mlibStyleBound = '1';
  seg.addEventListener('click', function (event) {
    var btn = event.target && event.target.closest ? event.target.closest('[data-mlib-style]') : null;
    if (!btn) return;
    var style = applyMlibViewStyle(btn.getAttribute('data-mlib-style'), { persist: true });
    if (typeof showToast === 'function') showToast('资料库视图: ' + (style === 'vinyl' ? '黑胶墙' : '网格'));
  });
}

function mlibSwLog() {}
function mlibSwSnapshot() {}

function mlibLibraryIsOpen() {
  var lib = document.getElementById('music-library');
  if (!lib || !lib.getClientRects || !lib.getClientRects().length) return false;
  var cs = window.getComputedStyle(lib);
  if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
  var r = lib.getBoundingClientRect();
  if (r.width < 80 || r.height < 80) return false;
  // 资料库 DOM 在首页仍可能有尺寸：用中心点命中测试判断它是否真的在最上层
  try {
    var x = Math.min(window.innerWidth - 4, Math.max(4, r.left + r.width / 2));
    var y = Math.min(window.innerHeight - 4, Math.max(4, r.top + r.height / 2));
    var hit = document.elementFromPoint(x, y);
    if (!hit) return false;
    return hit === lib || lib.contains(hit);
  } catch (e) { return true; }
}
function applyMlibQueuePanel() {
  var on = !!(typeof fx === 'object' && fx && fx.mlibHideQueuePanel);
  var libOpen = mlibLibraryIsOpen();
  window.__mlibLibOpenCache = libOpen;
  document.body.classList.toggle('mlib-hide-queue', on && libOpen);
  var seg = document.getElementById('mlib-queue-seg');
  if (seg) {
    Array.prototype.forEach.call(seg.querySelectorAll('[data-mlib-queue]'), function (btn) {
      var isHide = btn.getAttribute('data-mlib-queue') === 'hide';
      var active = isHide ? on : !on;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }
}
window.setMlibHideQueuePanel = function (hide, opts) {
  opts = opts || {};
  if (typeof fx === 'object' && fx) fx.mlibHideQueuePanel = !!hide;
  applyMlibQueuePanel();
  if (opts.persist === true && typeof saveLyricLayout === 'function') {
    try { saveLyricLayout({ user: true, reason: 'mlibHideQueuePanel' }); } catch (e) {}
  }
  return !!hide;
};
function bindMlibQueueSeg() {
  var seg = document.getElementById('mlib-queue-seg');
  if (!seg || seg.dataset.mlibQueueBound === '1') return;
  seg.dataset.mlibQueueBound = '1';
  seg.addEventListener('click', function (event) {
    var btn = event.target && event.target.closest ? event.target.closest('[data-mlib-queue]') : null;
    if (!btn) return;
    var hide = btn.getAttribute('data-mlib-queue') === 'hide';
    window.setMlibHideQueuePanel(hide, { persist: true });
    if (typeof showToast === 'function') showToast(hide ? '资料库内已隐藏左侧歌单栏' : '已恢复左侧歌单栏');
  });
}
function watchLibraryVisibility() {
  var lib = document.getElementById('music-library');
  if (!lib) { setTimeout(watchLibraryVisibility, 800); return; }
  var was = lib.offsetParent !== null;
  try {
    new MutationObserver(function () {
      var vis = lib.offsetParent !== null;
      if (vis !== was) { was = vis; applyMlibQueuePanel(); }
    }).observe(lib, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  } catch (e) {}
}

function initMlibVinylView() {
  disableMlibNativeDrag();
  bindMlibViewStyleSeg();
  bindMlibQueueSeg();
  applyMlibQueuePanel();
  watchLibraryVisibility();
  // 离开资料库时隐藏的是上层容器，可能不改 #music-library 的属性；500ms 轮询兜底
  setInterval(function () {
    var open = mlibLibraryIsOpen();
    if (open !== window.__mlibLibOpenCache) applyMlibQueuePanel();
  }, 500);
  ensureMlibVinylPill();
  mlibVinylGrids().forEach(function (grid) {
    bindMlibSlabInput(grid);
    if (grid.dataset.mlibSlabObserved === '1') return;
    grid.dataset.mlibSlabObserved = '1';
    if (typeof MutationObserver === 'function') {
      var obs = new MutationObserver(function (records) {
        // 只由我们自己的面片/反光引起的变更 -> 忽略（这些写入已 takeRecords 过，这里是兜底）
        var onlyOwn = records.length > 0;
        for (var r = 0; r < records.length && onlyOwn; r += 1) {
          var rec = records[r];
          var nodes = [].concat(Array.prototype.slice.call(rec.addedNodes), Array.prototype.slice.call(rec.removedNodes));
          for (var n = 0; n < nodes.length; n += 1) {
            var node = nodes[n];
            if (node.nodeType === 1 && node.getAttribute && node.getAttribute('data-mlib-slab-part') === '1') continue;
            onlyOwn = false; break;
          }
        }
        mlibSwSnapshot(grid, onlyOwn ? 'observer-own' : 'observer-external');
        if (onlyOwn) return;
        if (!isMlibVinylActive() || grid.hidden) return;
        // 一帧内多次触发合并成一次
        if (grid.__mlibSlabRaf) return;
        grid.__mlibSlabRaf = requestAnimationFrame(function () {
          grid.__mlibSlabRaf = 0;
          resetMlibSlabGrid(grid);
        });
      });
      grid.__mlibSlabObs = obs;
      obs.observe(grid, { childList: true });
    }
  });
  var viewsNav = document.getElementById('mlib-nav-children-views');
  if (viewsNav && viewsNav.dataset.mlibSlabObserved !== '1') {
    viewsNav.dataset.mlibSlabObserved = '1';
    if (typeof MutationObserver === 'function') {
      new MutationObserver(function () {
        syncMlibVinylPill();
        mlibVinylGrids().forEach(function (grid) {
          if (isMlibVinylActive() && !grid.hidden) resetMlibSlabGrid(grid);
        });
      }).observe(viewsNav, { attributes: true, subtree: true, attributeFilter: ['class'] });
    }
  }
  window.addEventListener('resize', function () {
    if (!isMlibVinylActive()) return;
    mlibVinylGrids().forEach(function (grid) { if (!grid.hidden) mlibSlabRender(grid); });
  }, { passive: true });
  applyMlibViewStyle((typeof fx === 'object' && fx) ? fx.mlibViewStyle : 'grid', { persist: false });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initMlibVinylView, { once: true });
} else {
  initMlibVinylView();
}