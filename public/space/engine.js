// The shell owns the one-screen stage and still fallback. Blood owns rendering,
// hit testing, release reactions and details. This bridge handles input and focus.
import { loadWasmInstance, mountIsland } from "./blood-core.js";
import "./blood-gpu.js";

const IDS = ["blooddrop", "clawdeck", "aidnd-blood", "clawos", "tidebroker", "quorum", "specit", "openclaw"];
// fit rule (shell contract): design frame W x H and the covered area around it (l, r, t, b)
const VARIANT = [
  { name: "wide", W: 1600, H: 1000, l: 400, r: 400, t: 400, b: 0 },
  { name: "tall", W: 780, H: 1688, l: 300, r: 300, t: 200, b: 0 },
];
// Same indices as orbitdata.ARRIVAL, wide then tall.
const ARRIVAL = [[0,7,1,4,5,2,3,6], [0,1,7,4,6,5,3,2]];
const SEEN_KEY = "colin.place.space.seen.v1";
const PART_NAME = "engine-scene";
const LOAD_TIMEOUT_MS = 15000;
const LOST_GRACE_MS = 3000;

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

export function classify(dx, dy, maxDistance) {
  if (Math.abs(dx) >= 36 && Math.abs(dx) > 1.35 * Math.abs(dy)) return dx < 0 ? "next" : "prev";
  return maxDistance <= 8 ? "tap" : "cancel";
}

function readSeen() {
  try {
    const raw = window.localStorage.getItem(SEEN_KEY);
    if (!raw) return {};
    const o = JSON.parse(raw);
    return o && typeof o === "object" ? o : {};
  } catch (e) { return {}; }
}
function writeSeen(map) {
  try { window.localStorage.setItem(SEEN_KEY, JSON.stringify(map)); } catch (e) {}
}

export async function mount(root, options) {
  const opts = options || {};
  const section = opts.section || null;
  const stage = opts.stage || root;
  const onReady = typeof opts.onReady === "function" ? opts.onReady : null;
  const onFail = typeof opts.onFail === "function" ? opts.onFail : null;

  root.classList.add("space-scene");
  const host = document.createElement("div");
  host.className = "space-mount";
  root.appendChild(host);
  // The scene answers a tap when the finger lifts. Stop the click the browser sends after it: that
  // click would land on the panel that has just opened, take its focus or even follow a link.
  host.addEventListener("touchend", (e) => {
    if (e.cancelable && e.target === S.canvas) e.preventDefault();
  }, { passive: false });

  const S = {
    destroyed: false, ready: false, failed: false, raf: 0,
    handle: null, rt: null, bus: null, eng: null, canvas: null,
    variant: -1, w: 0, h: 0, dpr: 1, u: 1, lastHeader: "", lastMotionAttr: "",
    lastSel: "", lastSeenAttr: "", lastHidden: null, lastHeroKey: "",
    lostSince: 0, startAt: performance.now(), visibleMs: 0, lastFrameAt: 0, resolved: false,
    canvasLeft: 0, canvasTop: 0, shortTagHide: false,
    seen: readSeen(), dataJson: "",
    onResize: null,
  };

  function fail(reason) {
    if (S.destroyed || S.failed) return;
    S.failed = true;
    cleanup();
    if (onFail) { try { onFail(reason); } catch (e) {} }
  }

  function cleanup() {
    controller.abort();
    controls.remove();
    window.removeEventListener("popstate", onPop);
    if (S.raf) { window.cancelAnimationFrame(S.raf); S.raf = 0; }
    if (S.onResize) { window.removeEventListener("resize", S.onResize); S.onResize = null; }
    try { if (S.canvas) { const gl = S.canvas.getContext("webgl2"); const e = gl && gl.getExtension("WEBGL_lose_context"); if (e) e.loseContext(); } } catch (e) {}
    try { if (S.handle && S.handle.unmount) S.handle.unmount(); } catch (e) {}
    try { host.innerHTML = ""; if (host.parentNode) host.parentNode.removeChild(host); } catch (e) {}
    root.classList.remove("space-scene");
    S.handle = null;
    S.bus = null;
    S.eng = null;
    S.canvas = null;
  }

  function pickVariant() {
    return window.innerWidth >= window.innerHeight ? 0 : 1;
  }

  function computeFit() {
    const v = pickVariant();
    if (S.variant !== -1 && v !== S.variant) {
      const project = ARRIVAL[S.variant][wrap(stop)];
      cancel();
      tween = null;
      position = stop = ARRIVAL[v].indexOf(project);
    }
    const F = VARIANT[v];
    const sr = stage.getBoundingClientRect();
    const vw = Math.max(1, Math.round(sr.width));
    const svh = Math.max(1, Math.round(sr.height));
    const u = Math.max(Math.min(vw / F.W, svh / F.H), vw / (F.W + F.l + F.r), svh / (F.H + F.t + F.b));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    S.variant = v; S.w = vw; S.h = svh; S.u = u; S.dpr = dpr;
    root.style.setProperty("--u", String(Math.round(u * 10000) / 10000));
  }

  // Keep a continuous coordinate across the 7 → 0 seam. Only the Blood
  // sampler needs a number in [0,8), so wrapping never rewinds the orbit.
  const wrap = n => (n % 8 + 8) % 8;
  let keyboardOrigin = null;
  let stop = 0, position = 0, tween, drag, lastWheel = -Infinity;
  const controls = document.createElement("div");
  controls.className = "orbit";
  controls.innerHTML = '<button aria-label="Previous project">‹</button><output aria-live="polite"></output><button aria-label="Next project">›</button>';
  root.append(controls);
  const counter = controls.querySelector("output");
  const controller = new AbortController();
  const listen = (type, fn, passive = true) =>
    stage.addEventListener(type, fn, {capture:true, passive, signal:controller.signal});

  function settle(step) {
    stop += step;
    tween = { from:position, start:performance.now() };
  }
  function progress() {
    if (tween) {
      const t = clamp((performance.now() - tween.start) / 350, 0, 1);
      position = tween.from + (stop - tween.from) * t * t * (3 - 2 * t);
      if (t === 1) tween = null;
    }
    const index = wrap(Math.round(position)) + 1;
    const value = index + " / 8";
    if (counter.value !== value) {
      counter.value = value;
      const name = opts.data?.projects[ARRIVAL[S.variant][index - 1]]?.name;
      counter.setAttribute("aria-label", name ? name + ", " + value : value);
    }
    return wrap(position) / 8;
  }
  controls.firstElementChild.onclick = () => settle(-1);
  controls.lastElementChild.onclick = () => settle(1);
  listen("keydown", e => {
    if (e.key === "Tab") keyboardOrigin = null;
    if (e.altKey || e.metaKey || e.ctrlKey || S.lastSel || !e.target.closest(".lbl,.orbit")) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      if (!e.repeat) {
        keyboardOrigin = e.target.closest(".lbl");
        settle(e.key === "ArrowLeft" ? -1 : 1);
      }
    }
  }, false);
  let wheel = 0, stepped = false;
  listen("wheel", e => {
    if (e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY)*1.35 || S.lastSel) return;
    e.preventDefault();
    if (e.timeStamp - lastWheel > 180) { stepped = false; wheel = 0; }
    lastWheel = e.timeStamp;
    wheel += e.deltaX;
    if (!stepped && Math.abs(wheel) >= 36) { settle(Math.sign(wheel)); stepped = true; }
  }, false);

  function cancel() {
    if (!drag) return;
    drag = null;
    S.canvas?.dispatchEvent(new PointerEvent("pointercancel", { bubbles:true }));
    settle(0);
  }
  listen("pointerdown", e => {
    keyboardOrigin = null;
    if (!e.isPrimary || drag) { cancel(); e.stopPropagation(); return; }
    if (e.button !== 0 || S.lastSel || !e.target.closest(".space-canvas,.lbl")) return;
    drag = {id:e.pointerId, x:e.clientX, y:e.clientY, max:0, axis:null, scroll:window.scrollY};
    e.target.setPointerCapture(e.pointerId);
  });
  listen("pointermove", e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.max = Math.max(drag.max, Math.hypot(dx, dy));
    if (!drag.axis && drag.max > 8) drag.axis = Math.abs(dx) > 1.35*Math.abs(dy) ? "x" : "y";
    if (drag.axis === "x") {
      tween = null;
      position = stop - Math.sign(dx) * Math.min(.96, Math.sqrt(Math.abs(dx)/220));
    }
    e.stopPropagation();
  });
  let blockClickUntil = 0;
  listen("pointerup", e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const action = drag.axis === "y" || Math.abs(window.scrollY-drag.scroll)>2
      ? "cancel" : classify(dx, dy, Math.max(drag.max, Math.hypot(dx,dy)));
    if (action === "tap") { drag = null; return; }
    blockClickUntil = performance.now()+400;
    e.stopPropagation();
    cancel();
    if (action !== "cancel") settle(action === "next" ? 1 : -1);
  });
  listen("pointercancel", cancel);
  listen("lostpointercapture", cancel);
  listen("click", e => {
    if (e.detail && performance.now()<blockClickUntil && e.target.closest(".lbl")) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, false);
  function inView() {
    if (!section) return true;
    const r = section.getBoundingClientRect();
    const vh = window.innerHeight || 1;
    return r.bottom > -vh * 0.5 && r.top < vh * 1.5;
  }

  function header() {
    const pm = Math.round(progress() * 8000);
    const m = document.hidden ? 0 : (inView() ? 1 : 0);
    const seen = IDS.map(function (id) { const x = S.seen[id]; return x ? String(x) : "0"; }).join(",");
    const year = new Date().getUTCFullYear();
    const k = (typeof window !== "undefined" && window.__spacePollTicks) || 20000;   // dev hook only
    let ox = 0, oy = 0;
    try { if (S.canvas) { const cr = S.canvas.getBoundingClientRect(); ox = Math.round(S.canvasLeft = cr.left); oy = Math.round(S.canvasTop = cr.top); } } catch (e) {}
    return "v" + S.variant + ";p" + pm + ";m" + m + ";w" + S.w + ";h" + S.h + ";d" + Math.round(S.dpr * 100) + ";u" + Math.round(S.u * 10000) + ";y" + year + ";k" + k + ";s" + seen + ";x" + ox + ";z" + oy;
  }

  function send(force) {
    if (!S.bus || S.destroyed) return;
    const h = header();
    if (!force && h === S.lastHeader) return;
    S.lastHeader = h;
    let val = h;
    if (S.dataJson) { val = h + "\n" + S.dataJson; S.dataJson = ""; }
    S.bus.value = val;
    S.bus.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // BloodDrop's panel shows its release clip once. The poster is the clip's first and last frame, so
  // a missing or blocked video leaves the poster, and a missing poster leaves the panel as it was.
  function showClip(selId) {
    if (S.clip) { S.clip.pause(); S.clip.removeAttribute("src"); S.clip.load(); S.clip = null; }
    const old = host.querySelector(".pnl__clip");
    if (old) old.remove();
    const panel = selId === "blooddrop" && host.querySelector(".pnl");
    if (!panel) return;
    const box = document.createElement("div"), poster = new Image(720, 540), video = document.createElement("video");
    box.className = "pnl__clip";
    box.setAttribute("aria-hidden", "true");
    poster.alt = "";
    poster.onerror = () => box.remove();
    poster.src = "/space/clip-blooddrop.webp";
    video.muted = true; video.playsInline = true; video.tabIndex = -1; video.disablePictureInPicture = true;
    video.onplaying = () => video.setAttribute("data-on", "");
    video.onerror = () => { video.remove(); if (S.clip === video) S.clip = null; };
    box.append(poster, video);
    panel.append(box);
    if (!box.offsetHeight) return; // hidden in very low windows: do not load the film
    S.clip = video;
    video.src = "/space/clip-blooddrop.mp4";
    const started = video.play();
    if (started) started.catch(() => {});
  }

  function onSelection(selId) {
    if (selId === S.lastSel) return;
    const prev = S.lastSel;
    S.lastSel = selId;
    showClip(selId);
    // focus moves into the details panel and returns to the name that opened it
    if (selId) {
      keyboardOrigin = null;
      const selected = ARRIVAL[S.variant].indexOf(IDS.indexOf(selId));
      if (selected >= 0 && selected !== wrap(stop)) {
        tween = null;
        position = stop = selected;
      }
      const c = host.querySelector(".pnl__close");
      if (c) { try { c.focus({ preventScroll: true }); } catch (e) {} }
      // history: keep Next.js's state merged, same URL; one entry per open panel
      try {
        const st = Object.assign({}, window.history.state, { spacePanel: selId });
        if (prev) window.history.replaceState(st, "");
        else window.history.pushState(st, "");
      } catch (e) {}
    } else if (prev) {
      const b = host.querySelector(".lbl--hero");
      if (b) { try { b.focus({ preventScroll: true }); } catch (e) {} }
      // Escape / Close leave no extra entry: step back out of ours, so the next Back leaves the page
      try { if (window.history.state && window.history.state.spacePanel) window.history.back(); } catch (e) {}
    }
  }

  function syncSeen() {
    if (!S.eng) return;
    const a = S.eng.getAttribute("data-seen") || "";
    if (a === S.lastSeenAttr) return;
    S.lastSeenAttr = a;
    const parts = a.split(",");
    if (parts.length !== IDS.length) return;
    let any = false;
    const map = Object.assign({}, S.seen);
    for (let i = 0; i < IDS.length; i++) {
      const v = parseInt(parts[i], 10) || 0;
      if (v > 0) { any = true; }
      if (v > 0 && (!map[IDS[i]] || v > map[IDS[i]])) map[IDS[i]] = v;
    }
    if (any) { S.seen = map; writeSeen(map); }
  }

  // hero text block: shrink --hf until it fits heroTextRectPx (or the short-window area)
  // hero text block: hangs from its last line; the tagline wraps at the rect width (max 210 px) and
  // is narrowed further when the hero silhouette would cross it; short windows may hide the tagline
  // when it cannot fit under the hero at the minimum font sizes.
  function fitHero() {
    const el = host.querySelector(".lbl--hero");
    if (!el || !S.eng) return;
    const engEl = S.eng;
    const short = engEl.getAttribute("data-short") === "1";
    const hb = (engEl.getAttribute("data-hbox") || "0,0,0,0").split(",").map(Number);       // left, bottom, block cap, tagline width
    const hbx = (engEl.getAttribute("data-herorest") || "0,0,0,0").split(",").map(Number);   // hero silhouette at its own stop (no drift, no tilt)
    const hdr = Number(engEl.getAttribute("data-herodrift") || "0");                        // largest drift each side (CSS px)
    hbx[0] -= hdr; hbx[1] -= hdr; hbx[2] += hdr; hbx[3] += hdr;
    const sr = stage.getBoundingClientRect();
    if (!short) S.shortTagHide = false;
    root.classList.remove("space-taghide");
    if (short && S.shortTagHide) {
      // sticky for this layout: once the tagline cannot fit under the hero at a short window it stays hidden
      root.classList.add("space-taghide");
      S.lastHeroKey = heroKey();
      return;
    }
    for (let pass = 0; pass < 2; pass++) {
      root.style.setProperty("--hf", "1");
      root.style.setProperty("--tw", hb[3] + "px");
      let hf = 1, tw = hb[3];
      const maxW = hb[2] + 1;
      let clean = false;
      for (let k = 0; k < 32; k++) {
        const b = el.getBoundingClientRect();
        const kids = el.children;
        let wide = b.width > maxW + 0.5;
        let hit = false;
        for (let j = 0; j < kids.length; j++) {
          const kr = kids[j].getBoundingClientRect();
          if (kr.right > b.left + maxW + 0.5) wide = true;
          if (!kids[j].classList.contains("lbl__rel") && kr.right > hbx[0] - 2 && kr.left < hbx[2] + 2 && kr.bottom > hbx[1] - 2 && kr.top < hbx[3] + 2) hit = true;
        }
        const maxH = b.bottom - sr.top - 8;
        const tall = b.height > maxH + 0.5;
        if (!wide && !hit && !tall) { clean = true; break; }
        if (hit && !wide && !tall && hbx[0] > b.left + b.width * 0.5 && tw > 110) {
          tw = Math.max(110, tw * 0.94);
          root.style.setProperty("--tw", String(Math.round(tw * 100) / 100) + "px");
        } else {
          hf *= 0.93;
          root.style.setProperty("--hf", String(Math.round(hf * 1000) / 1000));
          if (hf < 0.4) break;
        }
      }
      if (clean || !short) break;
      S.shortTagHide = true;                  // short window: drop the tagline and refit (name + release)
      root.classList.add("space-taghide");
    }
    S.lastHeroKey = heroKey();
  }
  function heroKey() {
    return S.eng.getAttribute("data-hero") + "|" + S.eng.getAttribute("data-hbox") + "|" + S.eng.getAttribute("data-short") + "|" + S.w + "x" + S.h;
  }

  function frame(now) {
    if (S.destroyed) return;
    S.raf = window.requestAnimationFrame(frame);
    // only frames while the page is visible count toward the load timeout (rAF pauses when hidden)
    if (typeof now === "number") {
      if (S.lastFrameAt && !document.hidden && !S.ready) S.visibleMs += Math.min(500, now - S.lastFrameAt);
      S.lastFrameAt = now;
    }
    if (!S.eng || !host.contains(S.eng)) {
      S.eng = host.querySelector(".eng");
      S.bus = host.querySelector("[data-bw-bus]");
      S.canvas = host.querySelector(".space-canvas");
      if (!S.eng || !S.bus || !S.canvas) return;
    }
    // first real frame?
    if (!S.ready) {
      const stageAttr = S.eng.getAttribute("data-stage");
      const frames = parseInt(S.eng.getAttribute("data-frames") || "0", 10);
      const gpu = window.__bw_caps && window.__bw_caps.gpu;
      const imgPending = gpu && typeof gpu.pending === "function" ? gpu.pending() : 0;
      const port = (S.eng.getAttribute("data-port") || "").split(",");
      const portOk = port[0] === "4" && port[1] === "3";   // portrait mesh + texture in
      if (stageAttr === "3" && frames >= 1 && imgPending === 0 && portOk) {
        S.ready = true;
        if (onReady) { try { onReady(); } catch (e) {} }
      }
    }
    // failure detection
    const dfail = S.eng.getAttribute("data-fail") || "";
    if (dfail) { fail(dfail); return; }
    if (S.canvas.getAttribute("data-bw-gpu") === "none") { fail("no-webgl"); return; }
    if (S.canvas.classList.contains("bw-gpu-lost")) {
      if (!S.lostSince) S.lostSince = performance.now();
      if (performance.now() - S.lostSince > LOST_GRACE_MS) { fail("context-lost"); return; }
    } else { S.lostSince = 0; }
    if (!S.ready && S.visibleMs > LOAD_TIMEOUT_MS) { fail("load-failed"); return; }
    if (heroKey() !== S.lastHeroKey) fitHero();
    // Blood changes labels on its own tick. The old button can disappear
    // before focus transfers on portrait layouts. Never reclaim a Tab exit.
    if (keyboardOrigin && S.eng.dataset.hero === IDS[ARRIVAL[S.variant][wrap(stop)]]) {
      if (document.activeElement === keyboardOrigin || document.activeElement === document.body) {
        host.querySelector(".lbl--hero")?.focus({preventScroll:true});
      }
      keyboardOrigin = null;
    }
    // visibility toggles pause/resume (force a fresh bus message so the island hears it)
    if (document.hidden !== S.lastHidden) { S.lastHidden = document.hidden; send(true); }
    // selection → focus + history
    onSelection(S.eng.getAttribute("data-sel") || "");
    syncSeen();
    // resize (fit rule switches variant without reload)
    const wantV = pickVariant();
    const sr = stage.getBoundingClientRect();
    const vw = Math.max(1, Math.round(sr.width));
    const svh = Math.max(1, Math.round(sr.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (wantV !== S.variant || vw !== S.w || svh !== S.h || dpr !== S.dpr) computeFit();
    send(false);
  }

  function onPop() {
    const b = host.querySelector("[data-bw-close]");
    if (b) b.click();
  }

  try {
    const wasmUrl = new URL("./scene.wasm", import.meta.url).href;
    S.rt = await loadWasmInstance(wasmUrl);
    if (S.destroyed) { cleanup(); return { destroy: cleanup }; }
    computeFit();
    if (opts.data) { try { S.dataJson = JSON.stringify(opts.data); } catch (e) { S.dataJson = ""; } }
    S.handle = mountIsland(host, S.rt, 1, PART_NAME, new Uint8Array(0));
    S.eng = host.querySelector(".eng");
    S.bus = host.querySelector("[data-bw-bus]");
    S.canvas = host.querySelector(".space-canvas");
    window.addEventListener("popstate", onPop);
    S.onResize = function () { computeFit(); };
    window.addEventListener("resize", S.onResize, { passive: true });
    // hand the island its first bus message (variant, fit, progress, visibility, seen, data)
    send(true);
    S.raf = window.requestAnimationFrame(frame);
  } catch (e) {
    fail("load-failed");
    return { destroy: cleanup };
  }

  // resolve after the first real frame is drawn (or immediately on failure)
  await new Promise(function (resolve) {
    (function check() {
      if (S.ready || S.failed || S.destroyed) { resolve(); return; }
      if (S.visibleMs > LOAD_TIMEOUT_MS + 1000) { fail("load-failed"); resolve(); return; }
      window.setTimeout(check, 60);
    })();
  });

  return {
    destroy: function () {
      if (S.destroyed) return;
      S.destroyed = true;
      window.removeEventListener("popstate", onPop);
      cleanup();
    },
  };
}
