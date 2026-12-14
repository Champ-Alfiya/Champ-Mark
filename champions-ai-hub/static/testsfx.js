"use strict";
// ---------- Test library: terminal / hacker skin (code rain, typed prompt, counters, glitch) ----------
// Purely visual. Watches #tests-body and decorates whatever app.js draws there.
(function () {
  const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  let rain = null;

  function startRain() {
    const tab = document.getElementById("tab-tests"); if (!tab || rain) return;
    const c = document.createElement("canvas"); c.className = "hx-rain"; c.setAttribute("aria-hidden", "true");
    tab.prepend(c);
    const scan = document.createElement("div"); scan.className = "hx-scan"; scan.setAttribute("aria-hidden", "true"); tab.prepend(scan);
    const ctx = c.getContext("2d"), glyphs = "01アイウエオカキクケコサシスセソ<>/{}[]#$%&*+=;:ABCDEF0123456789".split("");
    let cols = [], w = 0, h = 0, fs = 16;
    const size = () => { w = c.width = innerWidth; h = c.height = innerHeight; cols = Array.from({ length: Math.ceil(w / fs) }, () => Math.random() * -h / fs); };
    size(); addEventListener("resize", size);
    let last = 0;
    const frame = (t) => {
      rain.raf = requestAnimationFrame(frame);
      if (tab.hidden || t - last < 55) return;    // ~18 fps, and nothing while the tab is hidden
      last = t;
      ctx.fillStyle = "rgba(3, 7, 9, 0.16)"; ctx.fillRect(0, 0, w, h);
      ctx.font = `${fs}px ui-monospace, Menlo, monospace`;
      cols.forEach((y, i) => {
        const ch = glyphs[(Math.random() * glyphs.length) | 0];
        ctx.fillStyle = Math.random() > 0.975 ? "#d9fff0" : i % 7 === 0 ? "rgba(34, 211, 238, .55)" : "rgba(57, 255, 136, .45)";
        ctx.fillText(ch, i * fs, y * fs);
        cols[i] = y * fs > h && Math.random() > 0.975 ? 0 : y + 1;
      });
    };
    rain = { raf: 0 };
    if (!reduce()) rain.raf = requestAnimationFrame(frame);
  }

  function typeInto(node, text, speed = 28) {
    if (reduce()) { node.textContent = text; return; }
    node.textContent = ""; let i = 0;
    const tick = () => { node.textContent = text.slice(0, ++i); if (i < text.length) setTimeout(tick, speed + Math.random() * 30); };
    tick();
  }
  function countUp(b) {
    const to = +String(b.textContent).replace(/[^0-9]/g, ""); if (!to || reduce()) return;
    const t0 = performance.now(), dur = 1100;
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - (1 - k) ** 3; b.textContent = Math.round(to * e).toLocaleString("en-US"); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }

  let typedOnce = false;
  function decorate(host) {
    const hero = host.querySelector(".ts-hero");
    if (hero && !hero.dataset.hx) {
      hero.dataset.hx = "1";
      const line = document.createElement("div"); line.className = "hx-prompt";
      line.innerHTML = '<span class="hx-user">root@champions-hub</span><span class="hx-sep">:</span><span class="hx-path">~/tests</span><span class="hx-sep">$</span> <span class="hx-cmd"></span><i class="hx-cur"></i>';
      hero.prepend(line);
      const cmd = line.querySelector(".hx-cmd"), text = "./run-benchmarks --list --verbose";
      if (!typedOnce) { typeInto(cmd, text); typedOnce = true; } else cmd.textContent = text;
      const title = hero.querySelector(".ts-title"); if (title) { title.dataset.text = title.textContent; title.classList.add("hx-glitch"); }
      hero.querySelectorAll(".ts-stats b").forEach(countUp);
      const k = hero.querySelector(".ts-kicker"); if (k) k.textContent = "// test library · live";
    }
    // log-style labels on each model run
    host.querySelectorAll(".ts-run > summary:not([data-hx])").forEach((s) => { s.dataset.hx = "1"; s.insertAdjacentHTML("afterbegin", '<span class="hx-arrow" aria-hidden="true">▸</span>'); });
  }

  function watch() {
    const host = document.getElementById("tests-body"); if (!host) return;
    new MutationObserver(() => decorate(host)).observe(host, { childList: true, subtree: true });
    decorate(host);
    startRain();
  }
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", watch) : watch();
})();
