"use strict";
// Overview: animate the data-team headline once when it scrolls into view (words rise in, key phrase shimmers).
(function () {
  function go() {
    const h = document.getElementById("vis-title"); if (!h || h.dataset.fx) return;
    h.dataset.fx = "1";
    const text = h.textContent, key = "each kind of data";
    const i = text.indexOf(key);
    const words = (s) => s.split(/(\s+)/).filter(Boolean);
    const parts = i < 0 ? words(text).map((w) => [w, false]) : [...words(text.slice(0, i)).map((w) => [w, false]), [key, true], ...words(text.slice(i + key.length)).map((w) => [w, false])];
    h.setAttribute("aria-label", text);
    h.replaceChildren(...parts.map(([w, isKey], n) => {
      if (/^\s+$/.test(w)) return document.createTextNode(w);
      const s = document.createElement("span"); s.className = "hf-w" + (isKey ? " hf-key" : ""); s.style.setProperty("--i", n); s.setAttribute("aria-hidden", "true"); s.textContent = w; return s;
    }));
    h.classList.add("hf");
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { h.classList.add("hf-in"); io.disconnect(); } }, { threshold: 0.4 });
    io.observe(h);
  }
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", go) : go();
})();
