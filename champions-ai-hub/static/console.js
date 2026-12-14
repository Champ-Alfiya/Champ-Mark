/* My account (everyone) and Admin console (admins only).
   Routes: #account/<section> and #admin/<section>. Uses helpers from app.js (el, fill, $, $$, api, post, AUTH). */
(() => {
  const ICON = {
    profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0",
    security: "M12 3 4 6v6c0 4.4 3.4 8.3 8 9 4.6-.7 8-4.6 8-9V6l-8-3Zm-3 9 2 2 4-4",
    keys: "M14 7a4 4 0 1 1-3.5 5.9L4 19l-1-1 1.5-1.5L3 15l1-1 1.5 1.5L8 13a4 4 0 0 1 6-6Zm1 2h.01",
    prefs: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4",
    activity: "M3 12h4l3 8 4-16 3 8h4",
    dashboard: "M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z",
    inbox: "M3 13h5l1 3h6l1-3h5M5 5h14l2 8v6H3v-6l2-8Z",
    people: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-6 9a6 6 0 0 1 12 0M17 11a3 3 0 1 0 0-6M21 20a5 5 0 0 0-4-4.9",
    usage: "M4 20V10M10 20V4M16 20v-7M22 20H2",
    allkeys: "M7 14a3 3 0 1 1 0-6 3 3 0 0 1 0 6Zm3-3h10l-2 2 2 2-2 2M17 11v3",
    openrouter: "M4 12h4l2-6 4 12 2-6h4",
    mail: "M3 6h18v12H3zM3 7l9 6 9-6",
    policy: "M6 10V7a6 6 0 1 1 12 0v3M5 10h14v11H5zM12 14v3",
    audit: "M8 4h8l4 4v12H4V4h4Zm0 8h8M8 16h5",
    arrow: "M5 12h14M13 6l6 6-6 6",
    mcp: "M7 8 3 12l4 4M17 8l4 4-4 4M14 4l-4 16",
    plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v4",
    shield: "M12 3 4 6v6c0 4.4 3.4 8.3 8 9 4.6-.7 8-4.6 8-9V6l-8-3Z",
  };
  const icon = (k) => { const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
    s.innerHTML = `<path d="${ICON[k] || ICON.arrow}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`; return s; };
  const initials = (n) => String(n || "?").split(/\s+/).map((x) => x[0]).join("").slice(0, 2).toUpperCase();
  const avatar = (u, size = 40) => u?.avatar ? el("img", { class: "cx-av", src: u.avatar, alt: "", width: size, height: size, style: `width:${size}px;height:${size}px` })
    : el("span", { class: "cx-av cx-av-i", style: `width:${size}px;height:${size}px;font-size:${Math.round(size * .38)}px`, "aria-hidden": "true" }, initials(u?.name));
  const when = (iso) => iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
  const ago2 = (iso) => { if (!iso) return "never"; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} day${Math.round(m / 1440) === 1 ? "" : "s"} ago`; };
  const dur = (ms) => !ms ? "—" : ms < 60000 ? "<1 min" : ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${(ms / 3600000).toFixed(1)} h`;

  // ---------- toasts
  function toast(text, ok = true) {
    let box = $("#cx-toasts"); if (!box) { box = el("div", { id: "cx-toasts", class: "cx-toasts", role: "status", "aria-live": "polite" }); document.body.append(box); }
    const t = el("div", { class: "cx-toast " + (ok ? "ok" : "bad") }, el("i", { "aria-hidden": "true" }), text);
    box.append(t); setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 400); }, 3600);
  }
  window.cxToast = toast;
  const run = async (fn, okText) => { try { const r = await fn(); if (okText) toast(okText); return r; } catch (e) { toast(e.message || "Something went wrong.", false); return null; } };
  const confirmBox = (title, body, yes = "Confirm", danger = false) => new Promise((res) => {
    const d = el("dialog", { class: "cx-dlg" }, el("h3", {}, title), el("p", {}, body),
      el("div", { class: "cx-row end" }, el("button", { class: "cx-btn ghost", type: "button", onclick: () => { d.close(); res(false); } }, "Cancel"),
        el("button", { class: "cx-btn " + (danger ? "danger" : "primary"), type: "button", onclick: () => { d.close(); res(true); } }, yes)));
    d.addEventListener("close", () => d.remove()); document.body.append(d); d.showModal();
  });
  const card = (title, sub, ...body) => el("section", { class: "cx-card" }, title ? el("header", {}, el("h3", {}, title), sub ? el("p", {}, sub) : null) : null, ...body);
  const field = (label, input, hint) => el("label", { class: "cx-field" }, el("span", {}, label), input, hint ? el("small", {}, hint) : null);
  const inp = (attrs) => el("input", { class: "cx-in", ...attrs });
  const skel = (n = 3) => el("div", { class: "cx-skel" }, Array.from({ length: n }, () => el("i")));

  // ---------- areas and sections
  const ACCOUNT = [["profile", "Profile", "profile", "Your photo, name and work details."], ["security", "Security", "security", "Password and the devices you're signed in on."],
    ["keys", "API keys", "keys", "Connect the keys you already have: OpenRouter, Typesafe (Jev) or Google Gemini."],
    ["mcp", "MCP connector", "mcp", "Use the hub from Claude, Cursor, VS Code or any MCP app: ask which model to use, what it costs and how it did in our tests."],
    ["preferences", "Preferences", "prefs", "Where the hub opens and what it emails you about."], ["activity", "My activity", "activity", "Your own sign-ins, changes and recent use."]];
  const ADMIN = [["dashboard", "Dashboard", "dashboard", "The hub's people, access and usage at a glance."], ["requests", "Access requests", "inbox", "People asking to use the hub."],
    ["people", "People", "people", "Everyone with an account: roles, access and usage."], ["usage", "Usage", "usage", "How the hub is used across the team."],
    ["security", "Security checks", "shield", "Automatic checks on accounts, keys and settings, with an access review and a report you can download."],
    ["integrations", "Integrations", "plug", "Who uses the hub through API keys and AI apps (MCP), how much, and which tools they may use."],
    ["allkeys", "All API keys", "allkeys", "Every key in the hub, whoever added it: connected AI keys and connector keys. Updates by itself."], ["openrouter", "Model keys", "openrouter", "The company keys that pay for model calls: OpenRouter, and Typesafe for Jev. Add a key you already have, check it, or remove it."],
    ["email", "Email", "mail", "Where requests are sent and the mailbox the hub sends from."], ["policy", "Access policy", "policy", "Who can ask for access, auto-approved domains and how long sign-ins last."],
    ["audit", "Audit log", "audit", "Every sign-in and change, searchable and exportable."]];

  async function drawConsole(area, sec) {
    const host = $("#settings-body"); if (!host) return;
    if (!AUTH.state) await loadAuth();
    const me = AUTH.state?.user;
    if (!me) return fill(host, el("p", { class: "muted" }, "Sign in to see your account."));
    const isAdmin = me.role === "admin";
    if (area === "admin" && !isAdmin) { location.replace("#account/profile"); return; }
    const list = area === "admin" ? ADMIN : ACCOUNT, cur = list.find((x) => x[0] === sec) ?? list[0];
    const nav = el("nav", { class: "cx-nav", "aria-label": area === "admin" ? "Admin console" : "My account" },
      el("div", { class: "cx-me" }, avatar(me, 44), el("div", {}, el("b", {}, me.name), el("small", {}, me.email), el("span", { class: "cx-role " + me.role }, isAdmin ? "Admin" : "Member"))),
      el("div", { class: "cx-switch", role: "tablist" },
        el("a", { href: "#account/profile", class: area === "account" ? "on" : "", role: "tab", "aria-selected": String(area === "account") }, "My account"),
        isAdmin ? el("a", { href: "#admin/dashboard", class: area === "admin" ? "on" : "", role: "tab", "aria-selected": String(area === "admin") }, "Admin console") : null),
      el("ul", {}, list.map(([id, label, ic]) => el("li", {}, el("a", { href: `#${area}/${id}`, class: id === cur[0] ? "on" : "", "aria-current": id === cur[0] ? "page" : null, "data-sec": id },
        icon(ic), el("span", {}, label), id === "requests" ? el("em", { class: "cx-badge", id: "cx-req-badge" }) : null)))));
    const main = el("main", { class: "cx-main", "aria-labelledby": "cx-title" },
      el("header", { class: "cx-head" }, el("span", { class: "cx-eyebrow" }, area === "admin" ? "Admin console" : "My account"), el("h1", { id: "cx-title" }, cur[1]), el("p", {}, cur[3])),
      el("div", { class: "cx-body" }, skel(4)));
    fill(host, el("div", { class: "cx" }, nav, main));
    const hh = $(".top")?.getBoundingClientRect().height || 66; host.querySelector(".cx").style.setProperty("--hdr", hh + "px");
    if (scrollY > 0) scrollTo({ top: 0 });
    if (isAdmin) api("/api/admin/requests").then((rs) => { const n = rs.filter((r) => r.status === "pending").length; const b = $("#cx-req-badge"); if (b) b.textContent = n ? String(n) : ""; }).catch(() => {});
    const body = main.querySelector(".cx-body");
    const out = await (SECTIONS[`${area}/${cur[0]}`] ?? (() => el("p", {}, "Coming soon.")))(me);
    fill(body, out); body.classList.remove("in"); void body.offsetWidth; body.classList.add("in");
  }
  window.drawConsole = drawConsole;

  // ---------- section renderers
  const SECTIONS = {
    "account/profile": async (me) => {
      const pic = el("div", { class: "cx-pic" }, avatar(me, 96));
      const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp", hidden: true, onchange: async (e) => {
        const f = e.target.files?.[0]; if (!f) return;
        if (f.size > 8 * 1024 * 1024) return toast("Choose a picture under 8 MB.", false);
        e.target.value = "";                      // so choosing the same file again still opens the editor
        const data = await photoEditor(f).catch((err) => { toast(err.message, false); return null; });
        if (!data) return;
        const r = await run(() => post("/api/me/avatar", { data }), "Photo updated.");
        if (r) { AUTH.state.user = r.user; drawConsole("account", "profile"); drawAccountButton(); }
      } });
      const f = el("form", { class: "cx-grid2", onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
        const r = await run(() => post("/api/me/profile", { ...d, prefs: me.prefs }), "Profile saved."); if (r) { AUTH.state.user = r.user; drawAccountButton(); } } },
        field("Full name", inp({ name: "name", value: me.name, required: true, maxlength: 80, autocomplete: "name" })),
        field("Work email", inp({ value: me.email, disabled: true }), "Your sign-in. Ask an admin to change it."),
        field("Job title", inp({ name: "title", value: me.title, maxlength: 80, placeholder: "e.g. Data Analyst" })),
        field("Department", inp({ name: "department", value: me.department, maxlength: 80, placeholder: "e.g. Data team" })),
        field("Phone", inp({ name: "phone", value: me.phone, maxlength: 40, type: "tel", autocomplete: "tel" })),
        field("Time zone", el("select", { class: "cx-in", name: "timezone" }, ["", ...((Intl.supportedValuesOf && Intl.supportedValuesOf("timeZone")) || ["Asia/Kolkata", "Europe/London", "America/New_York"])].map((z) => el("option", { value: z, selected: z === me.timezone }, z || "Use my browser's")))),
        el("div", { class: "cx-row span2" }, el("button", { class: "cx-btn primary", type: "submit" }, "Save changes")));
      return [card("Photo", "Shown in the header and to admins. PNG, JPEG or WebP.",
          el("div", { class: "cx-row" }, pic, el("div", { class: "cx-col" },
            el("div", { class: "cx-row" }, el("button", { class: "cx-btn", type: "button", onclick: () => file.click() }, me.avatar ? "Change photo" : "Upload photo"),
              me.avatar ? el("button", { class: "cx-btn ghost", type: "button", onclick: async () => { const r = await run(() => post("/api/me/avatar/remove", {}), "Photo removed."); if (r) { AUTH.state.user = r.user; drawConsole("account", "profile"); drawAccountButton(); } } }, "Remove") : null),
            el("small", { class: "cx-muted" }, "It's cropped to a square automatically.")), file)),
        card("Details", null, f),
        card("Account", null, el("dl", { class: "cx-dl" }, el("dt", {}, "Role"), el("dd", {}, me.role === "admin" ? "Admin" : "Member"), el("dt", {}, "Member since"), el("dd", {}, when(me.created_at)), el("dt", {}, "Added by"), el("dd", {}, me.created_by || "—")))];
    },

    "account/security": async () => {
      const sess = await api("/api/me/sessions");
      const pw = el("form", { class: "cx-grid2", onsubmit: async (e) => { e.preventDefault(); const d = new FormData(e.target);
        if (d.get("new") !== d.get("new2")) return toast("The new passwords don't match.", false);
        const r = await run(() => post("/api/auth/password", { current: d.get("current"), new: d.get("new") }), "Password changed. Your other devices were signed out."); if (r) e.target.reset(); } },
        field("Current password", inp({ name: "current", type: "password", required: true, autocomplete: "current-password" })), el("span"),
        field("New password", inp({ name: "new", type: "password", required: true, minlength: 10, autocomplete: "new-password" }), "At least 10 characters."),
        field("New password again", inp({ name: "new2", type: "password", required: true, minlength: 10, autocomplete: "new-password" })),
        el("div", { class: "cx-row span2" }, el("button", { class: "cx-btn primary", type: "submit" }, "Change password")));
      const others = sess.filter((s) => !s.current).length;
      return [card("Password", "Changing it signs you out everywhere else.", pw),
        card("Where you're signed in", `${sess.length} device${sess.length === 1 ? "" : "s"}. Sign out any you don't recognise.`,
          el("div", { class: "cx-list" }, sess.map((s) => el("div", { class: "cx-item" },
            el("div", { class: "cx-dev" }, el("b", {}, s.device, s.current ? el("span", { class: "cx-chip ok" }, "This device") : null), el("small", {}, `Signed in ${when(s.created_at)} · last active ${ago2(s.last_seen)}${s.ip ? ` · ${s.ip}` : ""}`)),
            s.current ? null : el("button", { class: "cx-btn ghost sm", type: "button", onclick: async () => { if (await run(() => post("/api/me/sessions/revoke", { id: s.id }), "Signed out of that device.")) drawConsole("account", "security"); } }, "Sign out")))),
          others ? el("div", { class: "cx-row" }, el("button", { class: "cx-btn", type: "button", onclick: async () => { if (await confirmBox("Sign out other devices?", `You'll stay signed in here; ${others} other device${others === 1 ? "" : "s"} will need to sign in again.`, "Sign them out")) { await run(() => post("/api/me/sessions/revoke", { all_others: true }), "Other devices signed out."); drawConsole("account", "security"); } } }, "Sign out all other devices")) : null)];
    },

    "account/keys": async (me) => keysSection(me, false),
    "account/mcp": async () => mcpSection(),
    "admin/allkeys": async (me) => {
      // live: redraws itself every 15 s while this page is open and the tab is visible
      clearInterval(window.__akTimer);
      const box = el("div", { class: "cx-akbox" }), stamp = el("span", {}, "Live");
      const PROV_ICON = { openrouter: "OR", typesafe: "J", gemini: "G" };
      const aiKeys = async () => {
        const rows = await api("/api/admin/provider-keys").catch(() => []);
        const list = el("div", { class: "cx-list" }, rows.length ? rows.map((r) => el("div", { class: "cx-item key" },
          el("div", { class: "cx-dev cx-akrow" }, el("span", { class: "cx-provlogo sm " + r.provider, "aria-hidden": "true" }, PROV_ICON[r.provider] || "?"),
            el("div", {}, el("b", {}, r.name, el("span", { class: "cx-chip " + (r.ok === false ? "bad" : "ok") }, r.ok === false ? "Not working" : "Connected")),
              el("small", {}, `${r.masked} · ${r.owner.name}${r.model ? ` · uses ${r.model}` : ""} · added ${when(r.added)} · ${r.used ? "last used " + ago2(r.used) : "never used"}`))),
          el("div", { class: "cx-row" }, el("button", { class: "cx-btn ghost sm danger", type: "button", onclick: async () => {
            if (!(await confirmBox(`Remove ${r.owner.name}'s ${r.name} key?`, "Their requests go back to the shared testing key. They can connect it again.", "Remove", true))) return;
            if (await run(() => post("/api/admin/provider-keys/remove", { user_id: r.user_id, provider: r.provider }), "Key removed.")) draw(); } }, "Remove"))))
          : el("p", { class: "cx-muted" }, "Nobody has connected their own AI key yet. People do it in My account → API keys."));
        return card(`Connected AI keys (${rows.length})`, "OpenRouter, Typesafe (Jev) and Gemini keys people connected for their own requests. Never shown in full.", list);
      };
      const draw = async () => {
        if (document.querySelector("dialog[open], .cx-confirm")) return;   // don't redraw under an open dialog
        const parts = [await aiKeys(), ...(await keysSection(me, true))];
        fill(box, parts.filter(Boolean));
        stamp.textContent = "Live · updated " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      };
      await draw();
      window.__akTimer = setInterval(() => { if (location.hash !== "#admin/allkeys") return clearInterval(window.__akTimer); if (!document.hidden) draw(); }, 15000);
      return [el("div", { class: "cx-live" }, el("i", { "aria-hidden": "true" }), stamp,
        el("button", { class: "cx-btn ghost sm", type: "button", onclick: draw }, "Refresh now")), box];
    },

    "account/preferences": async (me) => {
      const p = me.prefs || {};
      const f = el("form", { class: "cx-col", onsubmit: async (e) => { e.preventDefault(); const d = new FormData(e.target);
        const prefs = { landing: d.get("landing"), email_on_requests: d.get("email_on_requests") === "on", email_on_new_models: d.get("email_on_new_models") === "on" };
        const r = await run(() => post("/api/me/profile", { name: me.name, title: me.title, department: me.department, phone: me.phone, timezone: me.timezone, prefs }), "Preferences saved."); if (r) AUTH.state.user = r.user; } },
        field("Open the hub on", el("select", { class: "cx-in", name: "landing" }, [["overview", "Overview"], ["models", "Models"], ["choose", "Help me choose"], ["jev", "Decision models"], ["tests", "Tests"], ["cost", "Cost calculator"], ["notes", "Team notes"]]
          .map(([v, l]) => el("option", { value: v, selected: (p.landing || "overview") === v }, l)))),
        el("label", { class: "cx-toggle" }, el("input", { type: "checkbox", name: "email_on_new_models", checked: !!p.email_on_new_models }), el("i", { "aria-hidden": "true" }), el("span", {}, el("b", {}, "New models worth testing"), el("small", {}, "An email when a new model rises in the world rankings."))),
        me.role === "admin" ? el("label", { class: "cx-toggle" }, el("input", { type: "checkbox", name: "email_on_requests", checked: p.email_on_requests !== false }), el("i", { "aria-hidden": "true" }), el("span", {}, el("b", {}, "Access requests"), el("small", {}, "An email when someone asks to use the hub."))) : null,
        el("div", { class: "cx-row" }, el("button", { class: "cx-btn primary", type: "submit" }, "Save preferences")));
      return [card(null, null, f)];
    },

    "account/activity": async () => {
      const rows = await api("/api/me/activity");
      return [card("Recent", "Only you and admins can see this.", rows.length ? el("ol", { class: "cx-timeline" }, rows.map((r) => el("li", { class: r.kind },
        el("time", {}, when(r.at)), el("span", {}, r.kind === "view" ? "Opened " : r.kind === "action" ? "Clicked " : "", r.kind === "account" ? r.what.replace(/[._]/g, " ") : r.what))))
        : el("p", { class: "cx-muted" }, "Nothing yet."))];
    },

    "admin/dashboard": async () => {
      const [o, b] = await Promise.all([api("/api/admin/overview"), api("/api/testbudget").catch(() => ({}))]);
      const max = Math.max(1, ...o.per_day.map((d) => d.people)), pmax = Math.max(1, ...o.top_pages.map((p) => p.n));
      const stat = (n, label, href, tone) => el("a", { class: "cx-stat " + (tone || ""), href }, el("b", {}, String(n)), el("span", {}, label));
      return [el("div", { class: "cx-stats" },
          stat(o.people, "people with access", "#admin/people"), stat(o.pending_requests, "waiting for approval", "#admin/requests", o.pending_requests ? "warn" : ""),
          stat(o.active_week, "active this week", "#admin/usage"), stat(o.keys_active, "API keys in use", "#admin/allkeys"),
          stat(b.known ? (b.blocked ? "Used up" : `$${(b.left ?? 0).toFixed(0)}`) : "—", "test budget this week", "#admin/openrouter", b.blocked ? "bad" : "")),
        el("div", { class: "cx-split" },
          card("Active people per day", "Last 14 days.", el("div", { class: "cx-bars" }, o.per_day.map((d, i) => el("div", { class: "cx-bar", style: `--h:${(100 * d.people) / max}%;--i:${i}`, title: `${d.date}: ${d.people} ${d.people === 1 ? "person" : "people"}` },
            el("i"), el("small", {}, d.date.slice(8)))))),
          card("Most used pages", "This week.", o.top_pages.length ? el("div", { class: "cx-hbars" }, o.top_pages.map((p, i) => el("div", { class: "cx-hbar", style: `--w:${(100 * p.n) / pmax}%;--i:${i}` }, el("span", {}, p.page), el("i"), el("b", {}, String(p.n)))))
            : el("p", { class: "cx-muted" }, "No visits recorded yet."))),
        card("Accounts", null, el("dl", { class: "cx-dl" }, el("dt", {}, "Admins"), el("dd", {}, String(o.admins)), el("dt", {}, "Disabled"), el("dd", {}, String(o.disabled)), el("dt", {}, "API keys ever created"), el("dd", {}, String(o.keys_total))))];
    },

    "admin/requests": async () => {
      const rs = await api("/api/admin/requests"), focus = sessionStorage.getItem("hub.focusReq"); sessionStorage.removeItem("hub.focusReq");
      const pend = rs.filter((r) => r.status === "pending"), done = rs.filter((r) => r.status !== "pending");
      const row = (r) => el("div", { class: "cx-item req " + r.status + (r.id === focus ? " focus" : ""), id: "rq-" + r.id },
        el("div", { class: "cx-dev" }, el("b", {}, r.name), el("small", {}, `${r.email} · ${when(r.created_at)}`), r.reason ? el("q", {}, r.reason) : null,
          r.status === "pending" ? el("small", { class: r.notify_error ? "bad" : "" }, r.notify_error ? `Email not sent: ${r.notify_error}` : r.notified ? "Admins were emailed" : "Emailing admins…")
            : el("small", {}, `${r.status === "approved" ? "Approved" : "Denied"} by ${r.decided_by} · ${when(r.decided_at)}${r.role ? ` · ${r.role}` : ""}`)),
        r.status === "pending" ? el("div", { class: "cx-row" },
          el("select", { class: "cx-in sm", "aria-label": `Approve ${r.name} as` }, el("option", { value: "member" }, "as Member"), el("option", { value: "admin" }, "as Admin")),
          el("button", { class: "cx-btn primary sm", type: "button", onclick: async (e) => { const role = e.target.parentElement.querySelector("select").value;
            if (await run(() => post("/api/admin/requests/decide", { id: r.id, decision: "approve", role }), `${r.name} approved. If they're waiting, they're in.`)) drawConsole("admin", "requests"); } }, "Approve"),
          el("button", { class: "cx-btn ghost sm danger", type: "button", onclick: async () => { if (!(await confirmBox(`Deny ${r.name}?`, "They'll be told by email.", "Deny", true))) return;
            if (await run(() => post("/api/admin/requests/decide", { id: r.id, decision: "deny" }), "Request denied.")) drawConsole("admin", "requests"); } }, "Deny"))
          : el("span", { class: "cx-chip " + (r.status === "approved" ? "ok" : "bad") }, r.status));
      setTimeout(() => focus && document.getElementById("rq-" + focus)?.scrollIntoView({ block: "center", behavior: "smooth" }), 300);
      return [card(`Waiting (${pend.length})`, "Approving creates their account with the password they chose and signs them in straight away.", pend.length ? el("div", { class: "cx-list" }, pend.map(row)) : el("p", { class: "cx-muted" }, "Nobody is waiting. People ask from the sign-in screen.")),
        done.length ? card("Decided", null, el("div", { class: "cx-list" }, done.slice(0, 40).map(row))) : null];
    },

    "admin/people": async (me) => {
      const [us, usage] = await Promise.all([api("/api/admin/users"), api("/api/admin/people")]);
      const by = new Map(usage.map((x) => [x.id, x]));
      const q = inp({ type: "search", placeholder: "Search people", "aria-label": "Search people" }), roleF = el("select", { class: "cx-in sm", "aria-label": "Filter by role" }, el("option", { value: "" }, "All roles"), el("option", { value: "admin" }, "Admins"), el("option", { value: "member" }, "Members"), el("option", { value: "disabled" }, "Disabled"));
      const table = el("div", { class: "cx-table" }), detail = el("div");
      const draw = () => {
        const s = q.value.toLowerCase(), rf = roleF.value;
        const rows = us.filter((u) => (!s || `${u.name} ${u.email} ${u.department}`.toLowerCase().includes(s)) && (!rf || (rf === "disabled" ? u.disabled : u.role === rf && !u.disabled)));
        fill(table, el("div", { class: "cx-tr cx-th" }, ["Person", "Role", "Last active", "Time this week", "Actions"].map((h) => el("span", {}, h))),
          rows.map((u) => { const x = by.get(u.id) || {};
            return el("div", { class: "cx-tr" + (u.disabled ? " off" : "") },
              el("button", { class: "cx-person", type: "button", onclick: () => personDetail(u, detail) }, avatar(u, 34), el("span", {}, el("b", {}, u.name), el("small", {}, u.email))),
              u.id === me.id ? el("span", { class: "cx-chip" }, "You · admin") : el("select", { class: "cx-in sm", "aria-label": `Role of ${u.name}`, onchange: async (e) => {
                if (!(await run(() => post("/api/admin/users/update", { id: u.id, role: e.target.value }), `${u.name} is now ${e.target.value === "admin" ? "an admin" : "a member"}.`))) e.target.value = u.role; else u.role = e.target.value; } },
                el("option", { value: "member", selected: u.role === "member" }, "Member"), el("option", { value: "admin", selected: u.role === "admin" }, "Admin")),
              el("span", {}, u.disabled ? el("span", { class: "cx-chip bad" }, "Access disabled") : ago2(x.last_active)),
              el("span", {}, dur(x.active_ms_week)),
              u.id === me.id ? el("span") : el("div", { class: "cx-row" },
                el("button", { class: "cx-btn ghost sm", type: "button", onclick: async () => { await run(() => post("/api/admin/users/update", { id: u.id, signout: true }), `${u.name} was signed out everywhere.`); } }, "Sign out"),
                el("button", { class: "cx-btn ghost sm", type: "button", onclick: async () => { if (await run(() => post("/api/admin/users/update", { id: u.id, disabled: !u.disabled }), u.disabled ? `${u.name} can sign in again.` : `${u.name}'s access is disabled.`)) { u.disabled = !u.disabled; draw(); } } }, u.disabled ? "Enable" : "Disable"),
                el("button", { class: "cx-btn ghost sm danger", type: "button", onclick: async () => { if (!(await confirmBox(`Remove ${u.name}?`, "Their account and API keys stop working immediately. Their past activity stays in the audit log.", "Remove", true))) return;
                  if (await run(() => post("/api/admin/users/delete", { id: u.id }), `${u.name} was removed.`)) drawConsole("admin", "people"); } }, "Remove")));
          }), rows.length ? null : el("p", { class: "cx-muted" }, "No one matches."));
      };
      q.addEventListener("input", draw); roleF.addEventListener("change", draw); draw();
      const add = el("form", { class: "cx-grid2", onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
        if (await run(() => post("/api/admin/users", d), "Account created. Share the starting password privately.")) drawConsole("admin", "people"); } },
        field("Name", inp({ name: "name", required: true, maxlength: 80 })), field("Work email", inp({ name: "email", type: "email", required: true })),
        field("Starting password", inp({ name: "password", required: true, minlength: 10, autocomplete: "off" }), "They can change it in My account."),
        field("Role", el("select", { class: "cx-in", name: "role" }, el("option", { value: "member" }, "Member"), el("option", { value: "admin" }, "Admin"))),
        el("div", { class: "cx-row span2" }, el("button", { class: "cx-btn primary", type: "submit" }, "Add person")));
      return [card(null, null, el("div", { class: "cx-row" }, q, roleF), table, detail), card("Add someone directly", "Or let them use Request access on the sign-in screen.", add)];
    },

    "admin/usage": async () => {
      const ps = await api("/api/admin/people"), detail = el("div");
      const max = Math.max(1, ...ps.map((p) => p.active_ms_week));
      return [card("Time in the hub this week", "Active time counts only while the page is open and in use.", el("div", { class: "cx-hbars" }, ps.sort((a, b) => b.active_ms_week - a.active_ms_week).map((p, i) =>
          el("button", { class: "cx-hbar btn", type: "button", style: `--w:${(100 * p.active_ms_week) / max}%;--i:${i}`, onclick: () => personDetail(p, detail) }, el("span", {}, p.name), el("i"), el("b", {}, dur(p.active_ms_week)))))),
        card("Per person", "Click a name for their timeline.", el("div", { class: "cx-table" }, el("div", { class: "cx-tr cx-th u" }, ["Person", "Last active", "Pages", "Actions", "Most used"].map((h) => el("span", {}, h))),
          ps.map((p) => el("div", { class: "cx-tr u" }, el("button", { class: "cx-person", type: "button", onclick: () => personDetail(p, detail) }, avatar(p, 30), el("span", {}, el("b", {}, p.name), el("small", {}, p.email))),
            el("span", {}, ago2(p.last_active)), el("span", {}, String(p.views_week)), el("span", {}, String(p.actions_week)), el("span", {}, p.top_pages.map((t) => t.page).join(", ") || "—")))), detail)];
    },

    "admin/openrouter": async () => {
      const o = await api("/api/admin/openrouter");
      return [el("div", { class: "cx-row" }, el("button", { class: "cx-btn primary", type: "button", onclick: () => window.connectProvider() }, "+ Connect a provider"),
        el("span", { class: "cx-muted" }, "Pick a provider and paste a key you already have.")), ...["management", "testing", "typesafe"].map((which) => { const k = o[which], info = el("div", { class: "cx-muted" }), ts = which === "typesafe";
        const input = inp({ type: "password", placeholder: ts ? "Paste your Typesafe API key" : "Paste a key (sk-or-…)", autocomplete: "off", "aria-label": `New ${k.label}` });
        return card(k.label, k.use, el("dl", { class: "cx-dl" }, el("dt", {}, "Current"), el("dd", {}, k.set ? k.masked : "Not set"), el("dt", {}, "Saved"), el("dd", {}, k.source === "environment" ? "Set by the server's environment" : when(k.updated_at))),
          ts ? el("p", { class: "cx-muted" }, "Have a Typesafe key already? Paste it here. Don't have one? Create it at ", el("a", { href: "https://console.typesafe.ai/keys", target: "_blank", rel: "noopener" }, "console.typesafe.ai/keys ↗"), ".") : null,
          k.source === "environment" ? null : el("div", { class: "cx-row" }, input, el("button", { class: "cx-btn primary", type: "button", onclick: async () => { if (await run(() => post("/api/admin/openrouter", { which, key: input.value }), "Key saved.")) { input.value = ""; drawConsole("admin", "openrouter"); window.loadBudget?.(); } } }, k.set ? "Replace" : "Add key"),
            k.set ? el("button", { class: "cx-btn ghost danger", type: "button", onclick: async () => { if (!(await confirmBox(`Remove the ${k.label}?`, ts ? "Jev goes back to using the OpenRouter test budget." : "Anything that uses it stops working until a new key is added.", "Remove", true))) return;
              if (await run(() => post("/api/admin/openrouter/remove", { which }), "Key removed.")) drawConsole("admin", "openrouter"); } }, "Remove") : null),
          el("div", { class: "cx-row" }, el("button", { class: "cx-btn ghost", type: "button", disabled: !k.set, onclick: async () => { info.textContent = "Checking…";
            const r = await post("/api/admin/openrouter/check", { which }).catch((e) => ({ ok: false, error: e.message }));
            info.textContent = !r.ok ? `Problem: ${r.error}` : ts ? `Works · Typesafe models: ${(r.models || []).join(", ") || "available"}` : `Works · ${r.label || "key"} · ${r.limit != null ? `limit $${r.limit}${r.reset ? " " + r.reset : ""}, $${(r.left ?? 0).toFixed(2)} left` : "no spending limit"} · used this week $${(r.used_week ?? 0).toFixed(2)}`; } }, "Check key"), info));
      })];
    },

    "admin/email": async (me) => {
      const e = await api("/api/admin/email");
      const P = {
        gmail: { label: "Gmail / Google Workspace", host: "smtp.gmail.com", port: 465, help: "https://myaccount.google.com/apppasswords",
          steps: ["Turn on 2-Step Verification for the Google account (needed once).", "Open Google's app passwords page, name it “AI Hub” and press Create.", "Copy the 16-letter password it shows and paste it below."] },
        outlook: { label: "Outlook / Microsoft 365", host: "smtp.office365.com", port: 587, help: "https://account.live.com/proofs/AppPassword",
          steps: ["Turn on two-step verification for the Microsoft account.", "Create an app password (work accounts: ask IT to allow “SMTP AUTH” for this mailbox).", "Paste it below."] },
        zoho: { label: "Zoho Mail", host: "smtp.zoho.in", port: 465, help: "https://accounts.zoho.in/home#security/app_password",
          steps: ["In Zoho Accounts → Security, create an app password.", "Paste it below. (Zoho accounts outside India: change the server to smtp.zoho.com under More settings.)"] },
        other: { label: "Other", host: "", port: 587, help: "", steps: ["Ask whoever runs your email for the SMTP server, port and a password for sending."] },
      };
      const guess = Object.keys(P).find((k) => k !== "other" && P[k].host === e.host) || (e.host ? "other" : "gmail");
      let prov = guess;
      const email = inp({ type: "email", value: e.user, placeholder: "the address emails are sent from", autocomplete: "off", required: true });
      const pass = inp({ type: "password", placeholder: e.pass_set ? "Saved. Paste a new one only to change it" : "paste the app password", autocomplete: "new-password" });
      const to = inp({ value: e.notify_to || me.email, placeholder: "who approves requests" });
      const host = inp({ value: e.host }), port = inp({ type: "number", value: e.port, min: 1, max: 65535 }), from = inp({ value: e.from, placeholder: "AI Model Hub <sending address>" }), pub = inp({ value: e.public_url || location.origin });
      const stepsBox = el("div"), status = el("div", { class: "cx-mailstatus" });
      const pickers = el("div", { class: "cx-providers", role: "radiogroup", "aria-label": "Email provider" });
      const drawProv = () => { const x = P[prov];
        [...pickers.children].forEach((b) => { const on = b.dataset.k === prov; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
        if (prov !== "other" || !host.value) { host.value = x.host; port.value = x.port; }
        fill(stepsBox, el("ol", { class: "cx-steps" }, x.steps.map((t) => el("li", {}, t))), x.help ? el("a", { class: "cx-btn sm", href: x.help, target: "_blank", rel: "noopener" }, "Open the app password page ↗") : null);
        adv.open = prov === "other" || adv.open; };
      Object.entries(P).forEach(([k, x]) => pickers.append(el("button", { type: "button", role: "radio", "data-k": k, onclick: () => { prov = k; drawProv(); } }, x.label)));
      const adv = el("details", { class: "cx-adv" }, el("summary", {}, "More settings"),
        el("div", { class: "cx-grid2" }, field("Mail server (SMTP)", host), field("Port", port, "465 or 587, as your provider says."),
          field("Sender name shown", from, "Optional."), field("Hub address in email buttons", pub, "Where “Review and approve” opens.")));
      const show = (ok, text) => fill(status, el("div", { class: "cx-once " + (ok ? "" : "bad") }, el("b", {}, ok ? "Email is working" : "Not working yet"), el("span", {}, text)));
      const go = el("button", { class: "cx-btn primary", type: "submit" }, "Save and send a test email");
      const f = el("form", { class: "cx-col", onsubmit: async (ev) => { ev.preventDefault();
        if (!e.pass_set && !pass.value.trim()) return toast("Paste the app password first.", false);
        const pw = pass.value.replace(/\s+/g, "");
        if (prov === "gmail" && pw && !/^[a-z]{16}$/.test(pw)) return show(false, "That isn't a Google app password. App passwords are exactly 16 lowercase letters (Google shows them as four groups of four). Your normal Gmail password won't work. Press “Open the app password page” in step 2, create one named AI Hub, and paste it here.");
        go.disabled = true; go.textContent = "Sending…";
        try {
          const addr = email.value.trim();
          await post("/api/admin/email", { host: host.value.trim(), port: Number(port.value) || 587, user: addr, pass: pass.value, notify_to: to.value.trim(),
            from: from.value.trim() || `AI Model Hub <${addr}>`, public_url: pub.value.trim() || location.origin });
          e.pass_set = e.pass_set || !!pass.value.trim(); pass.value = "";
          const r = await post("/api/admin/email/test", {});
          show(true, `A test email went to ${r.to.join(", ")}. If it isn't in the inbox within a minute, check Spam. From now on, access requests are emailed there.`);
        } catch (err) { show(false, err.message); }
        go.disabled = false; go.textContent = "Save and send a test email"; } },
        el("div", { class: "cx-step" }, el("span", { class: "cx-num" }, "1"), el("div", { class: "cx-col" }, el("b", {}, "Which email do you use?"), pickers)),
        el("div", { class: "cx-step" }, el("span", { class: "cx-num" }, "2"), el("div", { class: "cx-col" }, el("b", {}, "Get an app password"),
          el("small", { class: "cx-muted" }, "Email providers don't let apps use your normal password. An app password is a separate one just for the hub, and you can cancel it any time."), stepsBox)),
        el("div", { class: "cx-step" }, el("span", { class: "cx-num" }, "3"), el("div", { class: "cx-col" }, el("b", {}, "Enter the details"),
          el("div", { class: "cx-grid2" }, field("Send from this email", email), field("App password", pass),
            field("Send approval requests to", to, "Your email. Add more with commas."), el("span")), adv, el("div", { class: "cx-row" }, go))),
        status);
      drawProv();
      if (e.ready) show(true, `Set up with ${e.user}. Approval emails go to ${e.notify_to || "every admin"}. Send another test any time.`);
      return [card(null, null, f)];
    },

    "admin/security": async () => {
      const r = await api("/api/admin/security");
      const icon2 = { pass: "✓", warn: "!", fail: "✕" }, word = { pass: "Passing", warn: "Needs attention", fail: "Failing" };
      const n = (st) => r.checks.filter((x) => x.status === st).length;
      const ring = el("div", { class: "cx-score", style: `--p:${r.score}` }, el("b", {}, `${r.score}%`), el("small", {}, "checks passing"));
      const fixItem = (c, it) => el("div", { class: "cx-fixrow" }, el("span", {}, it.label),
        el("button", { class: "cx-btn ghost sm danger", type: "button", onclick: async (e) => {
          const ok = it.kind === "key" ? await run(() => post("/api/keys/revoke", { id: it.id }), "Key revoked.") : await run(() => post("/api/admin/users/update", { id: it.id, disabled: true }), "Access disabled.");
          if (ok) { e.target.closest(".cx-fixrow").classList.add("done"); e.target.replaceWith(el("span", { class: "cx-chip ok" }, "Done")); } } }, it.kind === "key" ? "Revoke" : "Disable access"));
      const areas = [...new Set(r.checks.map((c) => c.area))];
      const report = () => { const blob = new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }), a = el("a", { href: URL.createObjectURL(blob), download: `hub-security-report-${r.checked_at.slice(0, 10)}.json` }); a.click(); };
      return [
        card(null, null, el("div", { class: "cx-secsum" }, ring, el("div", { class: "cx-col" },
          el("div", { class: "cx-row" }, el("span", { class: "cx-chip ok" }, `${n("pass")} passing`), n("warn") ? el("span", { class: "cx-chip warn" }, `${n("warn")} need attention`) : null, n("fail") ? el("span", { class: "cx-chip bad" }, `${n("fail")} failing`) : null),
          el("p", { class: "cx-muted" }, `Checked ${when(r.checked_at)}. These run every time you open this page, so problems show up as soon as they appear.`),
          el("div", { class: "cx-row" }, el("button", { class: "cx-btn", type: "button", onclick: () => drawConsole("admin", "security") }, "Check again"),
            el("button", { class: "cx-btn ghost", type: "button", onclick: report }, "Download report"),
            el("a", { class: "cx-btn ghost", href: "/api/admin/activity.csv", download: "" }, "Download audit log"))))),
        ...areas.map((a) => card(a, null, el("div", { class: "cx-checks" }, r.checks.filter((c) => c.area === a).map((c, i) => el("div", { class: "cx-check " + c.status, style: `--i:${i}` },
          el("span", { class: "cx-check-i", "aria-label": word[c.status] }, icon2[c.status]),
          el("div", { class: "cx-col" }, el("div", { class: "cx-row" }, el("b", {}, c.title), c.status !== "pass" && c.fix ? el("a", { class: "cx-link", href: c.fix }, "Fix it →") : null),
            el("small", { class: "cx-muted" }, c.detail), c.items?.length && c.status !== "pass" ? el("div", { class: "cx-fixlist" }, c.items.map((it) => fixItem(c, it))) : null))))))];
    },

    "admin/integrations": async () => {
      const r = await api("/api/admin/integrations");
      const max = Math.max(1, ...r.per_day.map((d) => d.api + d.mcp));
      const PL = { list_use_cases: "Which jobs we test", rank_models: "Rank models for a job", cheapest_model: "Cheapest model for a job", get_model: "One model's details",
        our_ai_spend: "Company AI spend", world_rankings: "World rankings", data_team_pick: "Data-team file picks",
        compare_models: "Compare models", find_models: "Find models", estimate_cost: "Cost estimate", recommend_for_task: "Model for a task", frontend_results: "Frontend results", decision_model_results: "Decision results", whats_new: "What's new", ask_jev: "Ask Jev (costs a little)" };
      const stat = (v, l, tone) => el("div", { class: "cx-stat " + (tone || "") }, el("b", {}, String(v)), el("span", {}, l));
      const toolSel = {};
      const settings = el("form", { class: "cx-col", onsubmit: async (e) => { e.preventDefault();
        const tools = Object.fromEntries(Object.entries(toolSel).map(([k, s]) => [k, s.value]));
        await run(() => post("/api/admin/integrations", { rate_per_min: Number(e.target.rate.value), tools }), "Integration settings saved."); } },
        el("div", { class: "cx-tooltable" }, r.tools.map((t) => { const sel = el("select", { class: "cx-in sm", "aria-label": `Who may use ${t.tool}` },
          [["all", "Everyone"], ["admins", "Admins only"], ["off", "Off"]].map(([v, l]) => el("option", { value: v, selected: r.settings.tools[t.tool] === v }, l))); toolSel[t.tool] = sel;
          return el("div", { class: "cx-tr2" }, el("span", {}, el("b", {}, PL[t.tool] || t.tool), el("code", {}, t.tool)), el("span", { class: "cx-muted" }, `${t.calls_week} this week`), sel); })),
        field("Speed limit per key (calls per minute)", inp({ name: "rate", type: "number", min: 5, max: 6000, value: r.settings.rate_per_min, style: "max-width:160px" }), "Stops a runaway script or AI loop from overloading the hub. Extra calls get “try again in a few seconds”."),
        el("div", { class: "cx-row" }, el("button", { class: "cx-btn primary", type: "submit" }, "Save")));
      return [
        el("div", { class: "cx-stats" }, stat(r.totals.calls_week, "calls this week"), stat(r.totals.mcp_week, "questions from AI apps"), stat(r.totals.errors_week, "errors", r.totals.errors_week ? "warn" : ""), stat(r.totals.limited_week, "slowed by the speed limit")),
        card("Calls per day", "Last 14 days. Orange: AI apps (MCP). Purple: programs (API).", el("div", { class: "cx-bars" }, r.per_day.map((d, i) => el("div", { class: "cx-bar stack", style: `--i:${i}`, title: `${d.date}: ${d.mcp} from AI apps, ${d.api} from programs` },
          el("div", { class: "cx-stackcol" }, el("i", { class: "api", style: `--h:${(100 * d.api) / max}%` }), el("i", { style: `--h:${(100 * d.mcp) / max}%` })), el("small", {}, d.date.slice(8)))))),
        card("By key", "Which key called, who owns it and what it asked.", r.keys.length ? el("div", { class: "cx-table" }, el("div", { class: "cx-tr cx-th k" }, ["Key", "Calls (7 days)", "Errors", "Last used", "Most asked"].map((h) => el("span", {}, h))),
          r.keys.map((k) => el("div", { class: "cx-tr k" + (k.active ? "" : " off") }, el("span", {}, el("b", {}, k.name), el("small", { class: "cx-muted", style: "display:block" }, k.owner + (k.active ? "" : " · not active"))),
            el("span", {}, String(k.calls_week)), el("span", {}, String(k.errors_week)), el("span", {}, ago2(k.last_used_at)), el("span", {}, k.top_tools.map((x) => `${PL[x.tool] || x.tool} (${x.n})`).join(", ") || "—"))))
          : el("p", { class: "cx-muted" }, "No API keys yet.")),
        card("Which MCP tools are available", "Like a company allowlist: turn a tool off, or keep it for admins only (for example, company spend). AI apps only see the tools the person may use.", settings),
        card("Latest calls", null, r.recent.length ? el("div", { class: "cx-log" }, r.recent.map((x) => el("div", { class: "cx-log-r" + (x.status >= 400 ? " bad" : "") }, el("time", {}, when(x.at)), el("b", {}, x.user),
          el("span", {}, `${x.kind === "mcp" ? "AI app asked: " + (PL[x.what] || x.what) : x.what} · ${x.status === 200 ? "ok" : x.status === 429 ? "slowed" : "error " + x.status}${x.ms != null ? ` · ${x.ms} ms` : ""}`), el("small", {}, x.via === "key" ? "with an API key" : "from the hub page")))) : el("p", { class: "cx-muted" }, "No calls yet.")),
      ];
    },

    "admin/policy": async () => {
      const p = await api("/api/admin/policy");
      const f = el("form", { class: "cx-col", onsubmit: async (ev) => { ev.preventDefault(); const d = new FormData(ev.target);
        await run(() => post("/api/admin/policy", { session_days: Number(d.get("session_days")), allow_requests: d.get("allow_requests") === "on", auto_approve_domains: d.get("auto_approve_domains") }), "Access policy saved."); } },
        el("label", { class: "cx-toggle" }, el("input", { type: "checkbox", name: "allow_requests", checked: p.allow_requests }), el("i", { "aria-hidden": "true" }), el("span", {}, el("b", {}, "Let people request access"), el("small", {}, "Shows Request access on the sign-in screen. Turn off to add people only by hand."))),
        field("Approve these company domains automatically", inp({ name: "auto_approve_domains", value: p.auto_approve_domains.join(", "), placeholder: "e.g. lakeb2b.com, championsgroup.com" }),
          "People with these email domains get in as members straight away; admins are still told. Leave empty to approve everyone by hand."),
        field("Keep people signed in for (days)", inp({ name: "session_days", type: "number", min: 1, max: 90, value: p.session_days, style: "max-width:140px" }), "Applies to new sign-ins."),
        el("div", { class: "cx-row" }, el("button", { class: "cx-btn primary", type: "submit" }, "Save policy")));
      return [card(null, null, f)];
    },

    "admin/audit": async () => {
      const rows = await api("/api/admin/activity");
      const q = inp({ type: "search", placeholder: "Search people, actions, IPs", "aria-label": "Search the audit log" }), list = el("div", { class: "cx-log" });
      const draw = () => { const s = q.value.toLowerCase(); const r = rows.filter((x) => !s || JSON.stringify(x).toLowerCase().includes(s));
        fill(list, r.slice(0, 300).map((x) => el("div", { class: "cx-log-r" + (/failed|denied|revoke|remove|disable/.test(x.action) ? " bad" : "") },
          el("time", {}, when(x.at)), el("b", {}, x.actor), el("span", {}, x.action.replace(/[._]/g, " ")), el("small", {}, [x.email, x.name, x.which, x.masked, x.role, x.ip].filter(Boolean).join(" · ")))),
          r.length ? null : el("p", { class: "cx-muted" }, "Nothing matches.")); };
      q.addEventListener("input", draw); draw();
      return [card(null, null, el("div", { class: "cx-row" }, q, el("a", { class: "cx-btn", href: "/api/admin/activity.csv", download: "" }, "Export CSV")), list)];
    },
  };

  async function keysSection(me, all) {
    const ks = (await api("/api/keys")).filter((k) => all || !k.owner || k.owner.id === me.id);
    const reveal = el("div");
    const status = (k) => k.revoked_at ? ["bad", "Revoked"] : k.expired ? ["bad", "Expired"] : k.expires_at ? ["", `Expires ${new Date(k.expires_at).toLocaleDateString()}`] : ["ok", "Active"];
    const list = el("div", { class: "cx-list" }, ks.length ? ks.map((k) => { const [tone, st] = status(k);
      return el("div", { class: "cx-item key" + (k.revoked_at || k.expired ? " off" : "") },
        el("div", { class: "cx-dev" }, el("b", {}, k.name, el("span", { class: "cx-chip " + tone }, st), el("span", { class: "cx-chip" }, k.scopes === "read write" ? "Read & write" : "Read only")),
          el("small", {}, `${k.display}${all && k.owner ? ` · ${k.owner.name}` : ""} · created ${when(k.created_at)} · ${k.last_used_at ? "last used " + ago2(k.last_used_at) : "never used"}`)),
        el("div", { class: "cx-row" },
          el("button", { class: "cx-btn ghost sm", type: "button", onclick: async () => { const name = prompt("New name for this key", k.name); if (!name) return; if (await run(() => post("/api/keys/rename", { id: k.id, name }), "Key renamed.")) drawConsole(all ? "admin" : "account", all ? "allkeys" : "keys"); } }, "Rename"),
          k.revoked_at || k.expired ? null : el("button", { class: "cx-btn ghost sm", type: "button", onclick: async () => { if (!(await confirmBox(`Revoke “${k.name}”?`, "Anything using it stops working immediately. You can delete it afterwards.", "Revoke", true))) return;
            if (await run(() => post("/api/keys/revoke", { id: k.id }), "Key revoked.")) drawConsole(all ? "admin" : "account", all ? "allkeys" : "keys"); } }, "Revoke"),
          el("button", { class: "cx-btn ghost sm danger", type: "button", onclick: async () => { if (!(await confirmBox(`Delete “${k.name}”?`, "It's removed for good and stops working immediately.", "Delete", true))) return;
            if (await run(() => post("/api/keys/delete", { id: k.id }), "Key deleted.")) drawConsole(all ? "admin" : "account", all ? "allkeys" : "keys"); } }, "Delete")));
    }) : el("p", { class: "cx-muted" }, all ? "No API keys in the hub yet." : "You have no API keys yet."));
    const create = el("form", { class: "cx-grid3", onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      const k = await run(() => post("/api/keys", { name: d.name, scopes: d.scopes, expires_days: Number(d.expires) || null }));
      if (!k) return;
      e.target.reset();
      fill(reveal, el("div", { class: "cx-once" }, el("b", {}, "Copy your new key now. It won't be shown again."), el("code", {}, k.key),
        el("div", { class: "cx-row" }, el("button", { class: "cx-btn primary sm", type: "button", onclick: async (ev) => { try { await navigator.clipboard.writeText(k.key); ev.target.textContent = "Copied"; } catch { ev.target.textContent = "Select and copy it"; } } }, "Copy"),
          el("button", { class: "cx-btn ghost sm", type: "button", onclick: () => drawConsole(all ? "admin" : "account", all ? "allkeys" : "keys") }, "Done"))));
      reveal.scrollIntoView({ block: "center", behavior: "smooth" }); } },
      field("Name", inp({ name: "name", required: true, maxlength: 80, placeholder: "e.g. Claude connector" })),
      field("Permission", el("select", { class: "cx-in", name: "scopes" }, el("option", { value: "read" }, "Read only"), el("option", { value: "read write" }, "Read & write"))),
      field("Expires", el("select", { class: "cx-in", name: "expires" }, el("option", { value: "30" }, "In 30 days"), el("option", { value: "90", selected: true }, "In 90 days"), el("option", { value: "365" }, "In 1 year"), el("option", { value: "" }, "Never"))),
      el("div", { class: "cx-row span3" }, el("button", { class: "cx-btn primary", type: "submit" }, "Create key")));
    // unused duplicates: offer a one-click clean-up
    const unused = all ? [] : ks.filter((k) => !k.revoked_at && !k.expired && !k.last_used_at);
    const tidy = unused.length >= 2 ? el("div", { class: "cx-tidy" }, el("span", {}, `${unused.length} of your keys have never been used.`),
      el("button", { class: "cx-btn ghost sm", type: "button", onclick: async () => {
        if (!(await confirmBox(`Revoke ${unused.length} unused keys?`, "Keys that have never been used are revoked. Keys in use are kept.", "Revoke unused", true))) return;
        for (const k of unused) await post("/api/keys/revoke", { id: k.id }).catch(() => null);
        toast(`${unused.length} unused keys revoked.`); drawConsole("account", "keys"); } }, `Revoke ${unused.length} unused`)) : null;
    return [all ? null : await connectCard(),
      all ? card(`Connector keys (${ks.length})`, "Hub keys made on the MCP connector page, for Claude, Codex and scripts. Revoke or delete any of them.", list)
        : ks.length ? el("details", { class: "cx-hubkey" },
          el("summary", {}, el("b", {}, `Connector keys you made earlier · ${ks.length}`), el("small", {}, "Made by the MCP connector page. Revoke the ones you don't use.")),
          el("div", {}, tidy, list)) : null];
  }

  // ---------- personal provider keys: "Connect a key you already have"
  async function connectCard() {
    const LINKS = { openrouter: ["https://openrouter.ai/settings/keys", "", "sk-or-v1-…"], typesafe: ["https://console.typesafe.ai", "", "Typesafe key"], gemini: ["https://aistudio.google.com/apikey", "", "AIza…"] };
    const ABOUT = { openrouter: "Champ, Help me choose and Ask AI run on your key and your OpenRouter credit.", typesafe: "Jev runs on your key in Help me choose and the Jev playground.", gemini: "No OpenRouter key? Champ, Ask AI and Help me choose run on Gemini with your Google key (free tier works)." };
    const box = el("div", { class: "cx-conn" });
    const draw = (v) => fill(box, v.providers.map((p) => {
      const form = el("form", { class: "cx-connf", hidden: true, onsubmit: async (e) => {
        e.preventDefault(); const key = e.target.key.value.trim(); if (!key) return;
        const b = e.target.querySelector("button[type=submit]"); b.disabled = true; b.textContent = "Checking…";
        const r = await run(() => post("/api/me/provider-keys", { provider: p.id, key }));
        b.disabled = false; b.textContent = "Connect";
        if (r) { toast(r.note || "Connected."); draw(r); } } },
        el("input", { class: "cx-in", name: "key", type: "password", autocomplete: "off", spellcheck: "false", placeholder: LINKS[p.id][2], "aria-label": `${p.name} key` }),
        el("button", { class: "cx-btn primary sm", type: "submit" }, "Connect"));
      return el("div", { class: "cx-prov" + (p.connected ? " on" : "") },
        el("div", { class: "cx-provh" },
          el("span", { class: "cx-provlogo " + p.id, "aria-hidden": "true" }, ({ openrouter: "OR", typesafe: "J", gemini: "G" })[p.id]),
          el("div", {}, el("b", {}, p.name), el("small", {}, ABOUT[p.id])),
          p.connected ? el("span", { class: "cx-chip " + (p.ok === false ? "bad" : "ok") }, p.ok === false ? "Not working" : "Connected") : null),
        p.connected ? el("div", { class: "cx-row" }, el("code", {}, p.masked), el("small", { class: "cx-muted" }, `added ${when(p.added)}${p.model ? ` · uses ${p.model}` : ""}`),
          el("button", { class: "cx-btn ghost sm", type: "button", onclick: async (e) => { e.target.textContent = "Checking…"; const r = await run(() => post("/api/me/provider-keys/check", { provider: p.id })); if (r) { toast(r.note, r.ok); draw(r); } } }, "Check"),
          el("button", { class: "cx-btn ghost sm danger", type: "button", onclick: async () => { if (!(await confirmBox(`Remove your ${p.name} key?`, "Your requests go back to using the shared testing key.", "Remove", true))) return; const r = await run(() => post("/api/me/provider-keys/remove", { provider: p.id }), "Key removed."); if (r) draw(r); } }, "Remove"))
          : el("div", { class: "cx-row cx-provact" },
              el("a", { class: "cx-btn sm cx-mk " + p.id, href: LINKS[p.id][0], target: "_blank", rel: "noopener noreferrer", onclick: () => { form.hidden = false; } }, `Create a key on ${({ openrouter: "OpenRouter", typesafe: "Typesafe", gemini: "Google AI Studio" })[p.id]} ↗`),
              el("button", { class: "cx-btn ghost sm", type: "button", onclick: (e) => { form.hidden = false; e.target.hidden = true; form.key.focus(); } }, "I already have one: paste it")),
        form);
    }));
    draw(await api("/api/me/provider-keys").catch(() => ({ providers: [] })));
    return card("Your AI keys", "Keys are made on the provider's own site. Press “Create a key”, copy it there, come back and paste it. Your AI requests then use your key, so you're never stuck on the shared budget. Checked before saving, stored on the server only, never shown again in full.", box);
  }

  // ---------- MCP connector
  const mcpCall = (method, params) => fetch("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
  async function mcpSection() {
    const url = location.origin + "/mcp";
    let key = "hub_YOUR_KEY";
    const copyBtn = (get) => el("button", { class: "cx-btn ghost sm", type: "button", onclick: async (e) => { try { await navigator.clipboard.writeText(get()); e.target.textContent = "Copied"; setTimeout(() => (e.target.textContent = "Copy"), 1500); } catch { toast("Select the text and copy it.", false); } } }, "Copy");
    const APPS = [
      ["Claude Code", "Run this in a terminal:", () => `claude mcp add --transport http champions-hub ${url} \\\n  --header "Authorization: Bearer ${key}"`],
      ["Claude Desktop", "Settings → Developer → Edit Config, add this to claude_desktop_config.json, then restart Claude:", () => JSON.stringify({ mcpServers: { "champions-hub": { command: "npx", args: ["-y", "mcp-remote", url, "--header", `Authorization: Bearer ${key}`] } } }, null, 2)],
      ["Codex (ChatGPT)", "Add these lines to ~/.codex/config.toml, then run the export line in your terminal (or add it to ~/.zshrc) and start codex:",
        () => `[mcp_servers.champions-hub]\nurl = "${url}"\nbearer_token_env_var = "CHAMPIONS_HUB_KEY"\n\n# in the terminal:\nexport CHAMPIONS_HUB_KEY=${key}`],
      ["Cursor", "Settings → MCP → Add new server, or put this in ~/.cursor/mcp.json:", () => JSON.stringify({ mcpServers: { "champions-hub": { url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2)],
      ["VS Code", "Put this in .vscode/mcp.json (Copilot agent mode):", () => JSON.stringify({ servers: { "champions-hub": { type: "http", url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2)],
      ["Claude API", "For developers building on Claude: the Messages API connects to the hub by itself (needs the hub on a public https:// address):", () => `curl https://api.anthropic.com/v1/messages \\\n  -H "x-api-key: $ANTHROPIC_API_KEY" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -H "anthropic-beta: mcp-client-2025-11-20" \\\n  -H "content-type: application/json" \\\n  -d '${JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 1000, messages: [{ role: "user", content: "Which model is cheapest for AI SDR?" }], mcp_servers: [{ type: "url", url: url.replace(/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/, "https://YOUR-HUB-ADDRESS"), name: "champions-hub", authorization_token: key }], tools: [{ type: "mcp_toolset", mcp_server_name: "champions-hub" }] }, null, 2)}'`],
      ["Any app / API", "Any MCP client that supports Streamable HTTP with a header. Quick check from a terminal:", () => `curl -s ${url} \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`],
    ];
    let cur = 0;
    const tabs = el("div", { class: "cx-tabs", role: "tablist" }), code = el("pre", { class: "cx-code" }), hint = el("p", { class: "cx-muted" });
    const drawApp = () => { [...tabs.children].forEach((b, i) => { b.classList.toggle("on", i === cur); b.setAttribute("aria-selected", String(i === cur)); });
      hint.textContent = APPS[cur][1]; code.textContent = APPS[cur][2](); code.classList.remove("in"); void code.offsetWidth; code.classList.add("in"); };
    APPS.forEach((a, i) => tabs.append(el("button", { type: "button", role: "tab", onclick: () => { cur = i; drawApp(); } }, a[0])));
    drawApp();
    const keyBox = el("div", { class: "cx-row" },
      el("button", { class: "cx-btn primary", type: "button", onclick: async () => {
        const k = await run(() => post("/api/keys", { name: "MCP connector", scopes: "read", expires_days: 90 }), "Read-only key created for your connector. It's filled in below.");
        if (!k) return; key = k.key; drawApp();
        fill(keyBox, el("div", { class: "cx-once" }, el("b", {}, "Your connector key is in the setup below. Copy it now; it won't be shown again."), el("code", {}, k.key))); } }, "Create a connector key"),
      el("span", { class: "cx-muted" }, "Read-only, expires in 90 days."));
    const have = inp({ type: "password", placeholder: "hub_…", autocomplete: "off", "aria-label": "Your existing hub key", style: "max-width:360px" });
    const haveBox = el("div", { class: "cx-row" }, el("span", { class: "cx-muted" }, "Already have a hub key? Paste it to fill in the setup below:"), have,
      el("button", { class: "cx-btn sm", type: "button", onclick: () => { const v = have.value.trim();
        if (!/^hub_[A-Za-z0-9]{20,}$/.test(v)) return toast("Hub keys start with hub_. Find yours in your notes, or create a new one.", false);
        key = v; drawApp(); have.value = ""; toast("Key filled in below. It stays in this page only."); } }, "Use this key"));
    // ---- try it: run any tool here and see exactly what an AI app receives
    const PLAIN = { list_use_cases: "Which jobs do we test models on?", rank_models: "Rank the models for a job", cheapest_model: "Cheapest model that passes a job",
      get_model: "Everything about one model", our_ai_spend: "What are we spending on AI?", world_rankings: "What is the world using most?", data_team_pick: "Best model for data-team files",
      compare_models: "Compare models side by side", find_models: "Find models by price or features", estimate_cost: "What would this job cost per month?", recommend_for_task: "Which model for my task?",
      frontend_results: "Best models for building web pages", decision_model_results: "How decision models did", whats_new: "What's new?", ask_jev: "Ask Jev a question about any text" };
    const DEFAULTS = { models: "gpt-4o-mini, gemma-4-31b-it", model: "gpt-4o-mini", tasks_per_month: 10000, task: "Write follow-up emails to prospects who downloaded our healthcare data sample",
      text: "Hi, thanks for the sample. Looks useful, but we're mid budget cycle. Can you ping me again in March?", question: "Is this prospect interested?", options: "", input_type: "image" };
    const tools = el("div", { class: "cx-tools" }, skel(2)), out = el("div", { class: "cx-try-out" });
    let useCases = [];
    const runTool = async (t, args, btn) => {
      const sent = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: t.name, arguments: args } };
      btn.disabled = true; fill(out, el("div", { class: "cx-try-box" }, skel(2)));
      const t0 = performance.now();
      try {
        const r = await mcpCall("tools/call", { name: t.name, arguments: args }), ms = Math.round(performance.now() - t0);
        const ok = r.result && !r.result.isError, text = r.result?.content?.[0]?.text || r.error?.message || "No answer.";
        fill(out, el("div", { class: "cx-try-box" },
          el("div", { class: "cx-try-head" }, el("span", { class: "cx-chip " + (ok ? "ok" : "bad") }, ok ? "Worked" : "Problem"), el("b", {}, PLAIN[t.name] || t.name), el("small", { class: "cx-muted" }, `answered in ${ms} ms`)),
          el("div", { class: "cx-try-q" }, el("small", {}, "The AI app asked"), el("span", {}, `${t.name}`, Object.keys(args).length ? ` with ${Object.entries(args).map(([k, v]) => `${k.replace(/_/g, " ")} = “${v}”`).join(", ")}` : " (no details needed)")),
          el("div", { class: "cx-try-a" }, el("small", {}, "The hub answered (this is what the AI reads and explains to you)"), el("pre", {}, text)),
          el("details", { class: "cx-adv" }, el("summary", {}, "Technical view: the exact request and reply"),
            el("div", { class: "cx-grid2" }, el("div", {}, el("small", { class: "cx-muted" }, "Sent to /mcp"), el("pre", { class: "cx-code" }, JSON.stringify(sent, null, 2))),
              el("div", {}, el("small", { class: "cx-muted" }, "Reply"), el("pre", { class: "cx-code" }, JSON.stringify(r, null, 2).slice(0, 6000)))))));
      } catch (e) { fill(out, el("div", { class: "cx-try-box" }, el("span", { class: "cx-chip bad" }, "Problem"), " ", e.message)); }
      btn.disabled = false; out.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    const toolRow = (t, i) => {
      const props = t.inputSchema?.properties || {}, inputs = {};
      const fields = Object.entries(props).map(([k, sch]) => {
        let input;
        if (sch.enum) input = el("select", { class: "cx-in sm" }, sch.enum.map((x) => el("option", { value: x }, x.replace(/_/g, " "))));
        else if (k === "text") input = el("textarea", { class: "cx-in sm", rows: 3, style: "width:320px" }, DEFAULTS.text);
        else if (k === "use_case" || k === "passes_use_case") input = el("select", { class: "cx-in sm" }, k === "use_case" && !(t.inputSchema.required || []).includes(k) || k === "passes_use_case" ? el("option", { value: "" }, "any") : null, useCases.map((u) => el("option", { value: u }, u)));
        else if (k === "kind") input = el("select", { class: "cx-in sm" }, el("option", { value: "" }, "all kinds"), ["docs", "screens", "pdf", "audio", "video", "photos", "sheets"].map((x) => el("option", { value: x }, x)));
        else if (sch.type === "integer" || sch.type === "number") input = inp({ type: "number", class: "cx-in sm", min: sch.minimum ?? 0, max: sch.maximum ?? "", step: sch.type === "integer" ? 1 : "any", value: DEFAULTS[k] ?? sch.default ?? "", placeholder: "optional", style: "width:110px" });
        else input = inp({ class: "cx-in sm", placeholder: sch.description ? sch.description.slice(0, 40) : k.replace(/_/g, " "), value: DEFAULTS[k] ?? "", style: k === "models" || k === "task" || k === "question" ? "width:280px" : "width:180px" });
        inputs[k] = [input, sch];
        return el("label", { class: "cx-try-f" }, el("small", {}, k.replace(/_/g, " ").replace("max usd per 1k tasks", "max $ per 1,000 tasks")), input);
      });
      const btn = el("button", { class: "cx-btn sm primary", type: "button", onclick: () => {
        const args = {}; for (const [k, [inpEl, sch]] of Object.entries(inputs)) { const v = inpEl.value.trim(); if (v === "") continue; args[k] = sch.type === "integer" || sch.type === "number" ? Number(v) : v; }
        runTool(t, args, btn); } }, "Try it");
      return el("div", { class: "cx-tool", style: `--i:${i}` }, el("div", { class: "cx-tool-t" }, el("b", {}, PLAIN[t.name] || t.name), el("code", {}, t.name), el("span", {}, t.description)),
        el("div", { class: "cx-tool-run" }, ...fields, btn));
    };
    Promise.all([mcpCall("tools/list"), mcpCall("tools/call", { name: "list_use_cases", arguments: {} })]).then(([r, u]) => {
      useCases = (u.result?.structuredContent?.use_cases || []).map((x) => x.use_case);
      fill(tools, (r.result?.tools || []).map(toolRow));
    }).catch(() => fill(tools, el("p", { class: "cx-muted" }, "Couldn't load the tools.")));
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    return [
      card("1. Server address", null, el("div", { class: "cx-row" }, el("code", { class: "cx-url" }, url), copyBtn(() => url)),
        local ? el("p", { class: "cx-warn" }, "This address only works on this computer. For other people to connect, the hub needs a shared address (company network or a public domain); the same setup then works with that address.") : null),
      card("2. A key", "The connector acts as you, so it needs one of your hub API keys (not an OpenRouter or ChatGPT key). Read-only is enough: every hub tool only reads.", keyBox, haveBox),
      card("3. Add it to your app", null, tabs, hint, el("div", { class: "cx-codewrap" }, code, copyBtn(() => code.textContent))),
      card("Try it: see what an AI app gets", "Press Try it on any question. You'll see what was asked, the hub's answer, and (if you want) the exact technical request and reply. Everything is free except “Ask Jev”, which costs a fraction of a cent from the test budget.", tools, out),
    ];
  }

  // ---------- Connect a provider (like a coding tool's /connect): pick a provider, paste a key you already have
  const PROVIDERS = [
    { id: "testing", group: "Used by the hub", name: "OpenRouter", tag: "testing key", about: "Runs benchmarks, Help me choose, Champ and Jev. Its weekly limit is the test budget.", get: "https://openrouter.ai/settings/keys", hint: "sk-or-…" },
    { id: "management", group: "Used by the hub", name: "OpenRouter", tag: "management key", about: "Reads the company's usage and spend. It can't call models.", get: "https://openrouter.ai/settings/management-keys", hint: "sk-or-…" },
    { id: "typesafe", group: "Used by the hub", name: "Typesafe", tag: "Jev", about: "Runs Jev (playground and Ask Jev) on Typesafe's own billing instead of the OpenRouter test budget.", get: "https://console.typesafe.ai/keys", hint: "your Typesafe API key" },
    { id: "openai", group: "Reached through OpenRouter today", name: "OpenAI", tag: "GPT, Codex", soon: true },
    { id: "anthropic", group: "Reached through OpenRouter today", name: "Anthropic", tag: "Claude", soon: true },
    { id: "google", group: "Reached through OpenRouter today", name: "Google", tag: "Gemini", soon: true },
    { id: "deepseek", group: "Reached through OpenRouter today", name: "DeepSeek", soon: true },
  ];
  window.connectProvider = async (preselect, done) => {
    const st = await api("/api/admin/openrouter").catch(() => ({}));
    const body = el("div", { class: "cp-body" });
    const d = el("dialog", { class: "cp", "aria-label": "Connect a provider" }, body);
    const close = () => d.close();
    d.addEventListener("close", () => d.remove());
    const head = (title) => el("div", { class: "cp-head" }, el("b", {}, title), el("button", { class: "cp-esc", type: "button", onclick: close, "aria-label": "Close" }, "esc"));
    const pick = () => {
      const q = el("input", { class: "cp-search", placeholder: "Search", "aria-label": "Search providers" }), list = el("div", { class: "cp-list", role: "listbox" });
      let sel = 0, items = [];
      const draw = () => { const f = q.value.toLowerCase(); items = PROVIDERS.filter((x) => `${x.name} ${x.tag || ""} ${x.group}`.toLowerCase().includes(f)); sel = Math.min(sel, Math.max(0, items.length - 1));
        const groups = [...new Set(items.map((x) => x.group))];
        fill(list, groups.map((g) => [el("div", { class: "cp-group" }, g), ...items.filter((x) => x.group === g).map((x) => { const i = items.indexOf(x), on = st[x.id]?.set;
          return el("button", { type: "button", role: "option", class: "cp-item" + (i === sel ? " sel" : "") + (x.soon ? " soon" : ""), "aria-selected": String(i === sel), onmouseenter: () => { sel = i; draw(); }, onclick: () => choose(x) },
            el("span", { class: "cp-check" }, on ? "✓" : ""), el("span", {}, x.name), x.tag ? el("small", {}, ` (${x.tag})`) : null, x.soon ? el("em", {}, "not needed yet") : on ? el("em", { class: "ok" }, "connected") : null); })]).flat(),
          items.length ? null : el("p", { class: "cp-none" }, "No provider matches.")); };
      q.addEventListener("input", () => { sel = 0; draw(); });
      q.addEventListener("keydown", (e) => { if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); } else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); } else if (e.key === "Enter" && items[sel]) choose(items[sel]); });
      fill(body, head("Connect a provider"), q, list); draw(); setTimeout(() => q.focus(), 30);
    };
    const choose = (x) => {
      if (x.soon) { fill(body, head(x.name), el("p", { class: "cp-p" }, `The hub reaches ${x.name} models through OpenRouter, so no separate ${x.name} key is needed. Connect the OpenRouter testing key instead.`),
        el("div", { class: "cp-foot" }, el("button", { class: "cp-link", type: "button", onclick: pick }, "← back"))); return; }
      const cur = st[x.id] || {}, keyIn = el("input", { class: "cp-key", type: "password", placeholder: "API key", autocomplete: "off", "aria-label": `${x.name} API key` }), msg = el("p", { class: "cp-msg" });
      const submit = async () => { const v = keyIn.value.trim(); if (!v) return;
        msg.textContent = "Saving…";
        try { await post("/api/admin/openrouter", { which: x.id, key: v }); keyIn.value = ""; msg.textContent = "Checking it works…";
          const r = await post("/api/admin/openrouter/check", { which: x.id }).catch((e) => ({ ok: false, error: e.message }));
          msg.className = "cp-msg " + (r.ok ? "ok" : "bad"); msg.textContent = r.ok ? `Connected. ${x.id === "typesafe" ? "Jev now runs on this key." : r.limit != null ? `Limit $${r.limit}${r.reset ? " " + r.reset : ""}, $${(+(r.left ?? 0)).toFixed(2)} left.` : "No spending limit set."}` : `Saved, but the check failed: ${r.error}`;
          toast(`${x.name} ${x.tag || ""} key connected.`.replace(/\s+/g, " ")); window.loadBudget?.(); done?.(); if (location.hash === "#admin/openrouter") drawConsole("admin", "openrouter");
        } catch (e) { msg.className = "cp-msg bad"; msg.textContent = e.message; } };
      keyIn.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
      fill(body, head(`${x.name}${x.tag ? " · " + x.tag : ""}`), el("p", { class: "cp-p" }, x.about),
        cur.set ? el("p", { class: "cp-p" }, "Connected now: ", el("code", {}, cur.masked), cur.source === "environment" ? " (set by the server; change it there)" : ". Paste a new key to replace it.") : null,
        el("p", { class: "cp-p strong" }, "Go to ", el("a", { href: x.get, target: "_blank", rel: "noopener" }, x.get.replace("https://", "")), " to get a key, or paste one you already have."),
        keyIn, msg, el("div", { class: "cp-foot" }, el("span", {}, el("b", {}, "enter"), " submit"), el("button", { class: "cp-link", type: "button", onclick: pick }, "← all providers")));
      setTimeout(() => keyIn.focus(), 30);
    };
    document.body.append(d); d.showModal();
    const pre = PROVIDERS.find((x) => x.id === preselect); pre ? choose(pre) : pick();
  };

  async function personDetail(u, box) {
    const ev = await api(`/api/admin/people/events?id=${encodeURIComponent(u.id)}`);
    fill(box, card(`${u.name}: recent activity`, u.email, ev.length ? el("ol", { class: "cx-timeline" }, ev.map((e) => el("li", { class: e.type }, el("time", {}, when(e.at)), el("span", {}, e.type === "view" ? `Opened ${e.page}` : `Clicked “${e.label}” on ${e.page}`))))
      : el("p", { class: "cx-muted" }, "No activity recorded yet.")));
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  /** Photo editor: drag to position, zoom (slider, wheel, pinch, keys), rotate; returns a 512px square JPEG, or null if cancelled. */
  function photoEditor(file) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file isn't a picture we can read.")); };
      img.onload = () => {
        const V = 300, OUT = 512, dpr = Math.min(2, devicePixelRatio || 1);
        const cv = el("canvas", { width: V * dpr, height: V * dpr, class: "pe-canvas", tabindex: "0", "aria-label": "Photo position. Drag, or use arrow keys to move and + or - to zoom." });
        const ctx = cv.getContext("2d");
        const prevs = [96, 40].map((n) => el("canvas", { width: n * dpr, height: n * dpr, style: `width:${n}px;height:${n}px`, class: "pe-prev" }));
        let rot = 0, zoom = 1, x = 0, y = 0;            // x,y: image centre offset from the frame centre, in view pixels
        const dims = () => (rot % 180 ? [img.height, img.width] : [img.width, img.height]);
        const base = () => { const [w, h] = dims(); return V / Math.min(w, h); };   // scale where the picture just covers the circle
        const clamp = () => { const [w, h] = dims(), s = base() * zoom, mx = Math.max(0, (w * s - V) / 2), my = Math.max(0, (h * s - V) / 2);
          x = Math.min(mx, Math.max(-mx, x)); y = Math.min(my, Math.max(-my, y)); };
        const paint = (c, size) => { const g = c.getContext("2d"), k = size / V, s = base() * zoom * k;
          g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = "#111"; g.fillRect(0, 0, c.width, c.height);
          g.translate(c.width / 2 + x * k * (c.width / size), c.height / 2 + y * k * (c.height / size)); g.rotate((rot * Math.PI) / 180);
          const f = c.width / size; g.scale(s * f, s * f); g.imageSmoothingQuality = "high"; g.drawImage(img, -img.width / 2, -img.height / 2); };
        const draw = () => { clamp(); paint(cv, V); prevs.forEach((p) => paint(p, parseInt(p.style.width))); slider.value = String(zoom); };
        const slider = el("input", { type: "range", min: "1", max: "4", step: "0.01", value: "1", class: "pe-zoom", "aria-label": "Zoom", oninput: (e) => { zoom = +e.target.value; draw(); } });
        const setZoom = (z, cx = 0, cy = 0) => { const nz = Math.min(4, Math.max(1, z)), r = nz / zoom; x = cx + (x - cx) * r; y = cy + (y - cy) * r; zoom = nz; draw(); };
        // drag + pinch
        const pts = new Map(); let pinch0 = 0, zoom0 = 1;
        cv.addEventListener("pointerdown", (e) => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]); zoom0 = zoom; } });
        cv.addEventListener("pointermove", (e) => { const prev = pts.get(e.pointerId); if (!prev) return; pts.set(e.pointerId, [e.clientX, e.clientY]);
          if (pts.size === 2) { const [a, b] = [...pts.values()]; setZoom(zoom0 * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch0); }
          else { const k = V / cv.getBoundingClientRect().width; x += (e.clientX - prev[0]) * k; y += (e.clientY - prev[1]) * k; draw(); } });
        const up = (e) => pts.delete(e.pointerId); cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
        cv.addEventListener("wheel", (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(), k = V / r.width;
          setZoom(zoom * Math.exp(-e.deltaY * 0.0015), (e.clientX - r.left) * k - V / 2, (e.clientY - r.top) * k - V / 2); }, { passive: false });
        cv.addEventListener("keydown", (e) => { const m = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key];
          if (m) { e.preventDefault(); x += m[0]; y += m[1]; draw(); } else if (e.key === "+" || e.key === "=") setZoom(zoom + .1); else if (e.key === "-") setZoom(zoom - .1); });
        const close = (val) => { d.close(); URL.revokeObjectURL(url); resolve(val); };
        const d = el("dialog", { class: "cx-dlg pe" },
          el("h3", {}, "Adjust your photo"), el("p", {}, "Drag to position. Zoom with the slider, mouse wheel or pinch."),
          el("div", { class: "pe-stage" }, cv, el("div", { class: "pe-ring", "aria-hidden": "true" })),
          el("div", { class: "pe-ctrl" }, el("span", { "aria-hidden": "true" }, "−"), slider, el("span", { "aria-hidden": "true" }, "+")),
          el("div", { class: "pe-row" },
            el("button", { class: "cx-btn ghost sm", type: "button", onclick: () => { rot = (rot + 90) % 360; draw(); } }, "Rotate"),
            el("button", { class: "cx-btn ghost sm", type: "button", onclick: () => { rot = 0; zoom = 1; x = y = 0; draw(); } }, "Reset"),
            el("span", { class: "pe-prevs" }, el("small", {}, "Preview"), ...prevs)),
          el("div", { class: "cx-row end" }, el("button", { class: "cx-btn ghost", type: "button", onclick: () => close(null) }, "Cancel"),
            el("button", { class: "cx-btn primary", type: "button", autofocus: true, onclick: () => { const out = document.createElement("canvas"); out.width = out.height = OUT;
              paint(out, OUT); close(out.toDataURL("image/jpeg", .9)); } }, "Save photo")));
        d.addEventListener("cancel", (e) => { e.preventDefault(); close(null); });
        d.addEventListener("close", () => d.remove());
        document.body.append(d); d.showModal(); draw();
      };
      img.src = url;
    });
  }

  /** Crop the middle square of an image and shrink it, so uploads are small and avatars look right. */
  function squareJpeg(file, size) {
    return new Promise((res, rej) => { const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => { const s = Math.min(img.width, img.height), c = document.createElement("canvas"); c.width = c.height = size;
        c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size); URL.revokeObjectURL(url); res(c.toDataURL("image/jpeg", .9)); };
      img.onerror = () => rej(new Error("That file isn't a picture we can read.")); img.src = url; });
  }
})();

// Safety net: opened straight at #account/… or #admin/… (e.g. a reload) and nothing was drawn yet, draw it.
addEventListener("load", () => setTimeout(() => {
  const [t0, sec] = (location.hash || "").slice(1).split("/");
  const area = document.getElementById("tab-settings");
  if ((t0 === "account" || t0 === "admin") && area && !area.hidden && area.innerText.trim().length < 20) window.drawConsole?.(t0, sec);
}, 1200));
