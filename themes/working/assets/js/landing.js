(function () {
  // Theme controller: runs on every page so the header toggle works site-wide.
  (function () {
    var root = document.documentElement;
    var schemeMq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    var toggle = document.getElementById('theme-toggle');
    var themeMeta = document.getElementById('theme-color-meta');
    var MODE_LABELS = { system: 'System', light: 'Light', dark: 'Dark' };
    var mode = root.dataset.themeMode || 'system';

    function resolveTheme(m) {
      if (m === 'system') return schemeMq ? (schemeMq.matches ? 'dark' : 'light') : 'light';
      return m === 'dark' ? 'dark' : 'light';
    }

    function nextMode(m) { return m === 'system' ? 'light' : m === 'light' ? 'dark' : 'system'; }

    function syncThemeUI() {
      var isDark = root.dataset.theme === 'dark';
      if (toggle) {
        var nm = nextMode(mode);
        toggle.setAttribute('aria-label', 'Theme: ' + MODE_LABELS[mode] + '. Switch to ' + MODE_LABELS[nm].toLowerCase() + ' mode.');
        toggle.setAttribute('title', 'Theme: ' + MODE_LABELS[mode]);
      }
      if (themeMeta) themeMeta.setAttribute('content', isDark ? '#0C1A1F' : '#F6FAF8');
    }

    function notify() {
      try { root.dispatchEvent(new CustomEvent('jt-theme-change')); } catch (e) {}
    }

    function setMode(m) {
      mode = m === 'light' || m === 'dark' || m === 'system' ? m : 'system';
      root.dataset.themeMode = mode;
      root.dataset.theme = resolveTheme(mode);
      try { localStorage.setItem('jt-theme', mode); } catch (e) {}
      syncThemeUI();
      notify();
    }

    function onSchemeChange() {
      if (mode !== 'system') return;
      root.dataset.theme = resolveTheme('system');
      syncThemeUI();
      notify();
    }

    if (toggle) {
      toggle.addEventListener('click', function () { setMode(nextMode(mode)); });
    }
    if (schemeMq) {
      if (schemeMq.addEventListener) schemeMq.addEventListener('change', onSchemeChange);
      else if (schemeMq.addListener) schemeMq.addListener(onSchemeChange);
    }
    syncThemeUI();
  })();

  // Ambient canvas field: home page only.
  (function () {
    var canvas = document.getElementById('binary-field');
    if (!canvas) return;
    var ctx = canvas.getContext('2d');

    var mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    var reduced = mq ? mq.matches : false;

    var W = 0, H = 0, dpr = 1;
    var cellW = 14, cellH = 14;
    var cols = 0, rows = 0, N = 0;
    var bits = null;
    var alphas = null;
    var hotUntil = null;
    var hotSet = new Set();
    var ambientPalette = [];
    var hotPalette = [];
    var clockOffset = (Math.random() * 255) | 0;

    var theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    var dark = theme === 'dark';

    var AMBIENT_BASE = 34;
    var AMBIENT_BOOST = 420;
    var RING_RATE = 170;
    var HOT_MS = 600;
    var ambientAcc = 0;
    var ringAcc = 0;
    var sweepAcc = 0;
    var sweepProgress = 0;
    var sweepDuration = 1.1;

    var px = null, py = null, pt = 0;
    var pointerX = 0, pointerY = 0;
    var vx = 0, vy = 0;
    var energy = 0;
    var lastMove = -1e9;
    var started = false;
    var rafId = 0;
    var lastFrame = 0;
    var resizeTimer = 0;

    function makePalette(rgb) {
      var arr = [];
      for (var p = 0; p < 256; p++) {
        arr.push('rgba(' + rgb.join(',') + ',' + (p / 255).toFixed(3) + ')');
      }
      return arr;
    }

    function buildPalettes() {
      dark = theme === 'dark';
      // Dark mode: ambient glyphs are quiet dark slate; mint is reserved for hover/hot cells and meta.
      ambientPalette = makePalette(dark ? [63, 90, 94] : [61, 164, 164]);
      hotPalette = makePalette(dark ? [166, 231, 221] : [61, 164, 164]);
    }

    function hotAlpha() { return dark ? 0.13 : 0.085; }

    function computeAlpha(x, y) {
      var mobile = W < 700;
      var padX = mobile ? 22 : 104;
      var padY = mobile ? 48 : 84;
      var base = mobile ? (dark ? 0.10 : 0.05) : (dark ? 0.10 : 0.065);
      var edge = mobile ? (dark ? 0.48 : 0.44) : (dark ? 0.55 : 0.42);
      var dx = Math.max(padX - x, x - (W - padX), 0);
      var dy = Math.max(padY - y, y - (H - padY), 0);
      // Normalise each axis by its own margin so the accent lands on all four edges.
      var d = Math.sqrt((dx / padX) * (dx / padX) + (dy / padY) * (dy / padY));
      var t = Math.min(1, d);
      var a = base + (edge - base) * Math.pow(t, 1.25);
      return Math.round(a * 255);
    }

    function build() {
      W = window.innerWidth;
      H = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cellW = W < 700 ? 12 : 14;
      cellH = cellW;
      cols = Math.ceil(W / cellW);
      rows = Math.ceil(H / cellH);
      N = cols * rows;

      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = W + 'px';
      canvas.style.height = H + 'px';

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.font = (cellW * 0.74) + 'px "Roboto Mono", monospace';

      bits = new Uint8Array(N);
      alphas = new Uint8Array(N);
      hotUntil = new Float64Array(N);
      hotSet.clear();

      var seed = (Date.now() + clockOffset) & 255;
      var i = 0;
      for (var r = 0; r < rows; r++) {
        for (var c = 0; c < cols; c++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          bits[i] = (seed >>> 8) & 1;
          alphas[i] = computeAlpha(c * cellW + cellW / 2, r * cellH + cellH / 2);
          i++;
        }
      }
      fullDraw();
    }

    function drawCell(i, alpha, palette) {
      var c = i % cols;
      var r = (i - c) / cols;
      var x = c * cellW;
      var y = r * cellH;
      ctx.clearRect(x - 1, y - 1, cellW + 2, cellH + 2);
      ctx.fillStyle = palette[alpha];
      ctx.fillText(bits[i] ? '1' : '0', x + 1, y + cellH * 0.12);
    }

    function fullDraw() {
      ctx.clearRect(0, 0, W, H);
      ctx.font = (cellW * 0.74) + 'px "Roboto Mono", monospace';
      for (var i = 0; i < N; i++) {
        var c = i % cols;
        var r = (i - c) / cols;
        ctx.fillStyle = ambientPalette[alphas[i]];
        ctx.fillText(bits[i] ? '1' : '0', c * cellW + 1, r * cellH + cellH * 0.12);
      }
    }

    var maxAlpha = 108;
    function flip(i, now, makeHot) {
      bits[i] ^= 1;
      var hotA = Math.round(hotAlpha() * 255);
      if (makeHot && alphas[i] < hotA) {
        if (!hotSet.has(i)) hotSet.add(i);
        hotUntil[i] = now + HOT_MS;
        drawCell(i, Math.max(alphas[i], hotA), hotPalette);
      } else if (hotSet.has(i) && now <= hotUntil[i]) {
        drawCell(i, Math.max(alphas[i], hotA), hotPalette);
      } else {
        if (hotSet.has(i)) hotSet.delete(i);
        drawCell(i, alphas[i], ambientPalette);
      }
    }

    function ambientFlips(count, now) {
      var done = 0, guard = 0, limit = count * 14;
      while (done < count && guard < limit) {
        guard++;
        var i = (Math.random() * N) | 0;
        if (Math.random() < alphas[i] / maxAlpha) {
          flip(i, now, false);
          done++;
        }
      }
    }

    function sweepFlips(count, now) {
      var bx = sweepProgress * W;
      var done = 0, guard = 0;
      while (done < count && guard < count * 18) {
        guard++;
        var x = bx + (Math.random() - 0.5) * 96;
        if (x < 0 || x >= W) continue;
        var y = Math.random() * H;
        var c = (x / cellW) | 0;
        var r = (y / cellH) | 0;
        var i = r * cols + c;
        if (i < 0 || i >= N || alphas[i] < 30) continue;
        flip(i, now, false);
        done++;
      }
    }

    function ringFlips(count, now) {
      var cx = pointerX + vx * 0.09;
      var cy = pointerY + vy * 0.09;
      cx = Math.max(0, Math.min(W, cx));
      cy = Math.max(0, Math.min(H, cy));
      for (var n = 0; n < count; n++) {
        var ang = Math.random() * Math.PI * 2;
        var rad = 16 + Math.random() * 32;
        var x = cx + Math.cos(ang) * rad;
        var y = cy + Math.sin(ang) * rad;
        if (x < 0 || x >= W || y < 0 || y >= H) continue;
        var c = (x / cellW) | 0;
        var r = (y / cellH) | 0;
        var i = r * cols + c;
        if (i < 0 || i >= N) continue;
        flip(i, now, true);
      }
    }

    function expireHot(now) {
      if (hotSet.size === 0) return;
      hotSet.forEach(function (i) {
        if (now > hotUntil[i]) {
          hotSet.delete(i);
          drawCell(i, alphas[i], ambientPalette);
        }
      });
    }

    function frame(now) {
      if (!started) return;
      var dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
      lastFrame = now;

      expireHot(now);
      energy *= Math.exp(-dt * 2.1);

      if (sweepProgress < 1) {
        sweepProgress = Math.min(1, sweepProgress + dt / sweepDuration);
        sweepAcc += 85 * dt;
        var ns = Math.floor(sweepAcc);
        if (ns > 0) {
          sweepAcc -= ns;
          sweepFlips(Math.min(ns, 15), now);
        }
      }

      var ambientPerSec = AMBIENT_BASE + energy * AMBIENT_BOOST;
      ambientAcc += ambientPerSec * dt;
      var na = Math.floor(ambientAcc);
      if (na > 0) {
        ambientAcc -= na;
        ambientFlips(Math.min(na, 28), now);
      }

      if (energy > 0.02 && now - lastMove < 500) {
        ringAcc += energy * RING_RATE * dt;
        var nr = Math.floor(ringAcc);
        if (nr > 0) {
          ringAcc -= nr;
          ringFlips(Math.min(nr, 22), now);
        }
      }

      rafId = window.requestAnimationFrame(frame);
    }

    function startLoop() {
      if (started || reduced) return;
      started = true;
      lastFrame = performance.now();
      rafId = requestAnimationFrame(frame);
    }

    function stopLoop() {
      started = false;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
    }

    function onPointerMove(e) {
      if (e.pointerType === 'touch') return;
      var now = performance.now();
      if (px !== null) {
        var dx = e.clientX - px;
        var dy = e.clientY - py;
        var dt = Math.max(4, now - pt);
        vx = dx / dt * 1000;
        vy = dy / dt * 1000;
        var speed = Math.sqrt(vx * vx + vy * vy);
        var eTarget = Math.min(1, speed / 1300);
        if (eTarget > energy) energy = eTarget;
      }
      px = e.clientX;
      py = e.clientY;
      pt = now;
      pointerX = e.clientX;
      pointerY = e.clientY;
      lastMove = now;
    }

    function scheduleResize() {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () { build(); }, 140);
    }

    function onVisibility() {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    }

    function applyMotionPreference() {
      reduced = mq ? mq.matches : false;
      if (reduced) stopLoop();
      else startLoop();
    }

    function applyTheme() {
      var next = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      if (next === theme) return;
      theme = next;
      buildPalettes();
      energy = 0;
      build();
    }

    window.addEventListener('jt-theme-change', applyTheme);

    function init() {
      buildPalettes();
      build();

      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('resize', scheduleResize, { passive: true });
      document.addEventListener('visibilitychange', onVisibility);
      if (mq) {
        if (mq.addEventListener) mq.addEventListener('change', applyMotionPreference);
        else if (mq.addListener) mq.addListener(applyMotionPreference);
      }

      startLoop();
    }

    function start() { init(); }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(start).catch(start);
    } else {
      if (document.readyState === 'complete') start();
      else window.addEventListener('load', start);
    }
  })();
})();
