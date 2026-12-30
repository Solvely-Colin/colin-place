#!/usr/bin/env python3
"""engine-fix-3 probes on the dev shell (items 6, 7, 8, 9, 10, 11, 12, 13):

  6  name buttons centre their text vertically (justify-content: center)
  7  name positions are in px with 2 decimals: no 1.4 px quantised hops while scrolling
  8  label opacity follows textAlpha smoothly down to 0 (interpolated between samples)
  9  click / tap on the object itself opens its details; a >6 px drag or a touch scroll does not;
     touch scrolling from an object still scrolls the page
 10  OpenClaw (maintainer) says "Volunteer maintainer" in hero and panel; no "Status: released"
     when a release line is shown; other projects without a release say "No release yet"
 11  bad poll answers are ignored ({} / wrong ids / foreign release link / older release)
 12  returning visitor (seen v0.28.0, page has v0.29.0) reacts once, after the first frame;
     reload: no reaction; first-ever visit: no reaction
 13  Escape / Close go through history.back(): no extra history entry, the next Back leaves the page

Writes captures/fix3.json (or $SPACE_CAPTURES)."""
import json
import os
import shutil
import sys
import time

ENG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ENG, "tools"))
from cdp_lib import launch, ev  # noqa: E402

OUT = os.environ.get("SPACE_CAPTURES", os.path.join(ENG, "captures"))
DATA = os.path.join(ENG, "dev", "showcase.json")
BASE_BYTES = open(DATA, "rb").read()
BASE = json.loads(BASE_BYTES.decode("utf-8"))
IDS = ["blooddrop", "clawdeck", "aidnd-blood", "clawos", "tidebroker", "quorum", "specit", "openclaw"]
FAST = "window.__spacePollTicks=60;"

ST = """(function(){ var e=document.querySelector('.eng'); if(!e) return {none:true};
  var pn=e.querySelector('.pnl'); var a=document.activeElement;
  return {ready:!!window.__sceneReady, fail:window.__sceneFail||null, sel:e.getAttribute('data-sel'), p:e.getAttribute('data-p'),
    reactions:+e.getAttribute('data-reactions'), seen:e.getAttribute('data-seen'),
    panel: pn ? {name:(pn.querySelector('h2')||{}).textContent||'', text: pn.textContent.replace(/\\s+/g,' ').trim().slice(0,300)} : null,
    hist: (function(){ try { var s=window.history.state; return s ? {spacePanel:s.spacePanel||null, keep:s.nextKey||null} : null; } catch(x){ return null; } })(),
    labels: Array.prototype.map.call(e.querySelectorAll('.lbl'), function(l){ return l.getAttribute('data-bw-label'); }) }; })()"""

NAME_CENTRE = """(function(){
  var out=[]; var ls=document.querySelectorAll('.lbl'); for (var i=0;i<ls.length;i++){ var l=ls[i]; if (l.className.indexOf('lbl--hero')>=0) continue;
    var r=l.getBoundingClientRect(); var n=l.querySelector('.lbl__name').getBoundingClientRect();
    out.push({id:l.getAttribute('data-bw-label'), h:Math.round(r.height), dy:+(((n.top+n.bottom)-(r.top+r.bottom))/2).toFixed(2), jc:getComputedStyle(l).justifyContent}); }
  return out; })()"""


def write(d):
    open(DATA, "w").write(json.dumps(d))


def restore():
    open(DATA, "wb").write(BASE_BYTES)


def wait(ws, cond, timeout=15.0, step=0.2):
    t0 = time.time()
    while time.time() - t0 < timeout:
        s = ev(ws, 90, ST)
        if isinstance(s, dict) and cond(s):
            return s
        time.sleep(step)
    return ev(ws, 91, ST)


def click(ws, mid, x, y):
    ws.call(mid, "Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
    ws.call(mid + 1, "Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1})
    ws.call(mid + 2, "Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1})


def box(ws, mid, pid):
    return ev(ws, mid, "(function(){ var e=document.querySelector('.eng'); var i=%d; var b=(e.getAttribute('data-objbox')||'').split(';')[i].split(',').map(Number); var st=document.getElementById('stage').getBoundingClientRect(); return [b[0]+st.left, b[1]+st.top, b[2]+st.left, b[3]+st.top]; })()" % IDS.index(pid))


def open_page(ws, w=1440, h=900, dpr=1, mob=False, init=None):
    ws.call(4, "Emulation.setFocusEmulationEnabled", {"enabled": True})
    ws.call(5, "Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": dpr, "mobile": mob})
    if init:
        ws.call(6, "Page.addScriptToEvaluateOnNewDocument", {"source": init})
    ws.call(7, "Page.navigate", {"url": "http://127.0.0.1:8794/"})
    t0 = time.time()
    while time.time() - t0 < 25:
        if ev(ws, 10, "!!window.__sceneReady || !!window.__sceneFail") is True:
            break
        time.sleep(0.25)


def main():
    os.makedirs(OUT, exist_ok=True)
    out = {}
    restore()

    # ── 6, 7, 8: names centred / px precision / fade; 9 (mouse) object click; 10 panel; 13 history ──
    proc, ws = launch(1440, 900)
    try:
        open_page(ws)
        ev(ws, 11, "(function(){ history.replaceState(Object.assign({}, history.state, {nextKey:'keep-me'}), ''); return 1; })()")
        out["6_centres"] = ev(ws, 12, NAME_CENTRE)
        # 7 + 8: walk scroll progress in small steps across a stop boundary and sample label style/opacity
        samples = []
        for k in range(16):
            frac = 0.60 + k * 0.02   # stop 0.6 -> 0.9 (fades out, then fades in for stop 1)
            ev(ws, 13, "(function(){ var s=document.getElementById('orbit'), g=document.getElementById('stage'); window.scrollTo(0, s.offsetTop + %f * (s.offsetHeight - g.offsetHeight)); return 1; })()" % (frac / 8.0 * 8.0))
            time.sleep(0.35)
            samples.append(ev(ws, 14, """(function(){ var e=document.querySelector('.eng'); var ls=e.querySelectorAll('.lbl'); var out=[];
              for (var i=0;i<ls.length;i++){ var l=ls[i]; var s=l.getAttribute('style')||'';
                out.push({id:l.getAttribute('data-bw-label'), left:(s.match(/left:([-0-9.]+)px/)||[])[1]||null, top:(s.match(/top:([-0-9.]+)px/)||[])[1]||null,
                          op:(s.match(/opacity:([0-9.]+)/)||[])[1]||null, p:e.getAttribute('data-p')}); }
              return out; })()"""))
        out["7_8_samples"] = samples
        # 8: fine sweep across a fade edge (stop 7 -> 8 -> stop 0 -> 1): label opacity must pass intermediate values
        fade = []
        for k in range(18):
            pv = 1.00 + k * 0.014        # p = 1.00 .. 1.238: the fade out after stop 1 (samples 17..19)
            ev(ws, 70, "(function(){ var s=document.getElementById('orbit'), g=document.getElementById('stage'); window.scrollTo(0, s.offsetTop + %f * (s.offsetHeight - g.offsetHeight)); return 1; })()" % (pv / 8.0))
            time.sleep(0.75)
            fade.append(ev(ws, 71, "(function(){ var e=document.querySelector('.eng'); var h=e.querySelector('.lbl--hero'); var s=h.getAttribute('style')||''; return {p:e.getAttribute('data-p'), op:(s.match(/opacity:([0-9.]+)/)||[])[1]||null}; })()"))
        out["8_fade"] = fade
        # 9: click the object itself (ClawOS box centre; its label sits elsewhere)
        b = box(ws, 15, "clawos")
        cx, cy = (b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0
        click(ws, 16, cx, cy)
        s = wait(ws, lambda s: s.get("sel") == "clawos", 3)
        time.sleep(0.4)
        s = ev(ws, 15, ST)
        out["9_click"] = {"box": [round(v) for v in b], "sel": s.get("sel"), "panel": (s.get("panel") or {}).get("name"), "hist": s.get("hist")}
        # a press that moves > 6 px is a drag, not a click
        b2 = box(ws, 17, "quorum")
        qx, qy = (b2[0] + b2[2]) / 2.0, (b2[1] + b2[3]) / 2.0
        ev(ws, 18, "document.querySelector('.pnl__close') && document.querySelector('.pnl__close').click(); 1")
        time.sleep(0.6)
        ws.call(19, "Input.dispatchMouseEvent", {"type": "mouseMoved", "x": qx, "y": qy})
        ws.call(20, "Input.dispatchMouseEvent", {"type": "mousePressed", "x": qx, "y": qy, "button": "left", "clickCount": 1})
        ws.call(21, "Input.dispatchMouseEvent", {"type": "mouseMoved", "x": qx + 30, "y": qy, "button": "left", "buttons": 1})
        ws.call(22, "Input.dispatchMouseEvent", {"type": "mouseReleased", "x": qx + 30, "y": qy, "button": "left", "clickCount": 1})
        time.sleep(0.8)
        out["9_drag"] = ev(ws, 23, ST).get("sel")
        # 13: Escape closes through history.back(): state loses spacePanel, one Back leaves the page
        b = box(ws, 24, "clawos")
        click(ws, 25, (b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0)
        s = wait(ws, lambda s: s.get("sel") == "clawos", 3)
        time.sleep(0.4)
        out["13_open"] = ev(ws, 24, ST).get("hist")
        out["13_focus"] = ev(ws, 25, "document.activeElement && document.activeElement.className")
        ws.call(26, "Input.dispatchKeyEvent", {"type": "rawKeyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27, "nativeVirtualKeyCode": 27})
        ws.call(27, "Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27, "nativeVirtualKeyCode": 27})
        time.sleep(0.9)
        s = ev(ws, 28, ST)
        out["13_escape"] = {"sel": s.get("sel"), "hist": s.get("hist"), "href": ev(ws, 29, "location.href")}
        ev(ws, 30, "(function(){ window.__left = 0; window.addEventListener('popstate', function(){ window.__left = 1; }); history.back(); return 1; })()")
        time.sleep(1.2)
        out["13_back_after_escape"] = {"href": ev(ws, 31, "location.href"), "pop": ev(ws, 32, "window.__left")}
        # Close button does the same as Escape (fresh page)
        open_page(ws)
        b = box(ws, 33, "clawos")
        click(ws, 34, (b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0)
        wait(ws, lambda s: s.get("sel") == "clawos", 3)
        time.sleep(0.4)
        out["13_close_open"] = ev(ws, 35, ST).get("hist")
        ev(ws, 36, "document.querySelector('.pnl__close') && document.querySelector('.pnl__close').click(); 1")
        time.sleep(0.9)
        s = ev(ws, 37, ST)
        out["13_close_btn"] = {"sel": s.get("sel"), "hist": s.get("hist")}
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()

    # ── 9 (touch): tap opens; touch scroll from an object scrolls, no selection ──
    proc, ws = launch(390, 844, mobile=True, dpr=2)
    try:
        open_page(ws, 390, 844, 2, True)
        b = box(ws, 33, "openclaw")
        tx, ty = (b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0
        ws.call(34, "Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": tx, "y": ty, "id": 1}]})
        ws.call(35, "Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        s = wait(ws, lambda s: s.get("sel") == "openclaw", 3)
        out["9_tap"] = {"sel": s.get("sel"), "panel": (s.get("panel") or {}).get("name")}
        ev(ws, 36, "document.querySelector('.pnl__close') && document.querySelector('.pnl__close').click(); 1")
        time.sleep(0.6)
        b = box(ws, 37, "clawdeck")
        ty2 = (b[1] + b[3]) / 2.0
        tx2 = (b[0] + b[2]) / 2.0
        ev(ws, 38, "window.scrollTo(0,0); 1")
        time.sleep(0.4)
        ws.call(39, "Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": tx2, "y": ty2, "id": 1}]})
        for k in range(1, 9):
            ws.call(40 + k, "Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": tx2, "y": ty2 - k * 18, "id": 1}]})
            time.sleep(0.03)
        ws.call(50, "Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        time.sleep(0.9)
        out["9_touch_scroll"] = {"scrollY": ev(ws, 51, "Math.round(window.scrollY)"), "sel": ev(ws, 52, ST).get("sel")}
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()

    # ── 10: OpenClaw wording in hero and panel; status lines ──
    proc, ws = launch(1440, 900)
    try:
        open_page(ws)
        # OpenClaw hero at desktop stop 1
        ev(ws, 53, "(function(){ var s=document.getElementById('orbit'), g=document.getElementById('stage'); window.scrollTo(0, s.offsetTop + 0.125 * (s.offsetHeight - g.offsetHeight)); return 1; })()")
        time.sleep(1.0)
        out["10_hero_openclaw"] = ev(ws, 54, "(function(){ var h=document.querySelector('.lbl--hero'); return h ? h.textContent.replace(/\\s+/g,' ').trim() : null; })()")
        for pid in ("openclaw", "blooddrop", "clawdeck"):
            ev(ws, 55, "(function(){ var b=document.querySelector('.lbl[data-bw-label=%s]'); if (b) b.click(); return 1; })()" % pid)
            s = wait(ws, lambda s: s.get("sel") == pid, 3)
            out["10_panel_" + pid] = (s.get("panel") or {}).get("text")
            ev(ws, 56, "document.querySelector('.pnl__close') && document.querySelector('.pnl__close').click(); 1")
            time.sleep(0.5)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()

    # ── 11: bad poll answers are ignored; a good newer one is accepted ──
    proc, ws = launch(1440, 900)
    try:
        open_page(ws, init=FAST)
        time.sleep(1.2)
        s0 = ev(ws, 57, ST)
        out["11_start"] = {"reactions": s0.get("reactions"), "labels": s0.get("labels")}
        bad = []
        d = json.loads(BASE_BYTES.decode("utf-8"))
        bad.append({})
        bad.append({"schema": 1, "projects": []})
        d2 = json.loads(json.dumps(d))
        for p in d2["projects"]:
            if p["id"] == "blooddrop":
                p["release"] = {"id": 504000000, "tag": "v0.30.0", "name": "x", "published_at": "2026-12-30T00:00:00Z",
                                "url": "https://evil.example/blooddrop/releases/tag/v0.30.0", "prerelease": False}
        bad.append(d2)
        d3 = json.loads(json.dumps(d))
        for p in d3["projects"]:
            if p["id"] == "blooddrop":
                p["release"]["id"] = 502896920
                p["release"]["tag"] = "v0.28.0"
                p["release"]["url"] = "https://github.com/Solvely-Colin/blooddrop/releases/tag/v0.28.0"
        bad.append(d3)
        d4 = json.loads(json.dumps(d))
        d4["projects"] = [p for p in d4["projects"] if p["id"] != "clawos"]
        bad.append(d4)
        res = []
        for bd in bad:
            write(bd)
            time.sleep(1.6)
            s = ev(ws, 58, ST)
            res.append({"reactions": s.get("reactions"), "labels": s.get("labels"), "sel": s.get("sel")})
        out["11_bad"] = res
        # a good newer release is accepted and reacts once
        d5 = json.loads(json.dumps(d))
        for p in d5["projects"]:
            if p["id"] == "blooddrop":
                p["release"] = {"id": 504000000, "tag": "v0.30.0", "name": "BloodDrop 0.30.0", "published_at": "2026-12-30T12:00:00Z",
                                "url": "https://github.com/Solvely-Colin/blooddrop/releases/tag/v0.30.0", "prerelease": False}
        write(d5)
        s = wait(ws, lambda s: s.get("reactions", 0) >= 1, 6)
        out["11_good_newer"] = {"reactions": s.get("reactions"), "seen": s.get("seen")}
    finally:
        restore()
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()

    # ── 12: returning visitor reacts once, after the first frame; reload: none; first visit: none ──
    proc, ws = launch(1440, 900)
    try:
        init = "try{ localStorage.setItem('colin.place.space.seen.v1', JSON.stringify({blooddrop: 502896920})); }catch(e){}"
        ws.call(4, "Emulation.setFocusEmulationEnabled", {"enabled": True})
        ws.call(5, "Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 900, "deviceScaleFactor": 1, "mobile": False})
        sid = ws.call(6, "Page.addScriptToEvaluateOnNewDocument", {"source": init})["result"]["identifier"]
        ws.call(7, "Page.navigate", {"url": "http://127.0.0.1:8794/"})
        trace = []
        for k in range(60):
            trace.append(ev(ws, 59, "(function(){ var e=document.querySelector('.eng'); return e ? {f:+e.getAttribute('data-frames'), r:+e.getAttribute('data-reactions')} : null; })()"))
            time.sleep(0.03)
        out["12_returning_trace"] = [t for t in trace if t]
        time.sleep(2.5)
        s = ev(ws, 60, ST)
        out["12_returning"] = {"reactions": s.get("reactions"), "seen": s.get("seen")}
        ws.call(60, "Page.removeScriptToEvaluateOnNewDocument", {"identifier": sid})
        ws.call(61, "Page.reload")
        t0 = time.time()
        while time.time() - t0 < 25:
            if ev(ws, 62, "!!window.__sceneReady") is True:
                break
            time.sleep(0.25)
        time.sleep(3.0)
        s = ev(ws, 63, ST)
        out["12_reload"] = {"reactions": s.get("reactions"), "seen": s.get("seen")}
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()
    proc, ws = launch(1440, 900)
    try:
        open_page(ws)
        time.sleep(3.0)
        s = ev(ws, 64, ST)
        out["12_first_visit"] = {"reactions": s.get("reactions"), "seen": s.get("seen")}
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()

    restore()
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, "fix3.json"), "w").write(json.dumps(out, indent=1))
    print(json.dumps({k: (v if k not in ("7_8_samples", "12_returning_trace") else "...") for k, v in out.items()}, indent=1)[:5000])


if __name__ == "__main__":
    main()
