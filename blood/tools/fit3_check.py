#!/usr/bin/env python3
"""Hero text block + sharpness probe (engine-fix-3 items 1, 4, 5, 6): 6 window sizes x 8 stops.

Reads the live DOM at each stop: hero block rect, name/tagline/release rects, data-hbox (left, bottom,
block cap, tagline width), data-herosw (hero sprite weight; 0 = opaque mesh only), data-objbox (sprite
footprint of all 8 objects). Checks:
  - the block hangs from its last line: block bottom = stage bottom - hbox.bottom, last line at the bottom
  - letters start at the anchor x (no button padding): name left == block left == hbox.left
  - tagline width <= hbox.tagline width; block width <= block cap; block inside the stage
  - the block intersects no object footprint at any stop
  - hero sprite weight 0 at every stop (mesh opaque, no sprite) and opacity 1
  - hero order name, tagline, release; OpenClaw says "Volunteer maintainer"
Prints problems per size ([] = pass) and writes captures/fit3_check.json."""
import json
import os
import sys
import time

ENG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ENG, "tools"))
from cdp_lib import launch, ev  # noqa: E402

SIZES = [(1440, 900, 1, False), (1024, 768, 1, False), (844, 390, 2, False),
         (390, 844, 2, True), (390, 664, 2, True), (360, 640, 2, True)]
IDS = ["blooddrop", "clawdeck", "aidnd-blood", "clawos", "tidebroker", "quorum", "specit", "openclaw"]
Q = r"""(function(){
  var e = document.querySelector('.eng'); if (!e) return {none: true};
  var h = e.querySelector('.lbl--hero'); if (!h) return {nohero: true};
  function R(el){ if(!el) return null; var r=el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom, r.width, r.height]; }
  var st = document.getElementById('stage').getBoundingClientRect();
  var n = h.querySelector('.lbl__name'), l = h.querySelector('.lbl__line'), rel = h.querySelector('.lbl__rel');
  var kids = Array.prototype.map.call(h.children, function(k){ return k.className.replace('lbl__',''); });
  return {
    hero: e.getAttribute('data-hero'), p: +e.getAttribute('data-p'), short: e.getAttribute('data-short'),
    hbox: e.getAttribute('data-hbox'), herosw: e.getAttribute('data-herosw'), u: getComputedStyle(e).getPropertyValue('--u').trim(),
    objbox: e.getAttribute('data-objbox'), herobox: e.getAttribute('data-herobox'), tag: e.getAttribute('data-tag'),
    stage: [st.left, st.top, st.right, st.bottom],
    block: R(h), name: R(n), line: R(l), rel: R(rel), kids: kids,
    text: h.textContent.replace(/\s+/g,' ').trim().slice(0, 200),
    op: getComputedStyle(h).opacity, hf: getComputedStyle(e).getPropertyValue('--hf').trim()
  };
})()"""


def inter(a, b):
    x = min(a[2], b[2]) - max(a[0], b[0])
    y = min(a[3], b[3]) - max(a[1], b[1])
    return max(0.0, x) * max(0.0, y)


def main():
    out = {}
    for (w, h, dpr, mob) in SIZES:
        proc, ws = launch(w, h, mobile=mob, dpr=dpr)
        ws.call(5, "Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": dpr, "mobile": mob})
        res = {"stops": [], "problems": []}
        try:
            ws.call(6, "Page.navigate", {"url": "http://127.0.0.1:8794/"})
            t0 = time.time()
            while time.time() - t0 < 25:
                if ev(ws, 10, "!!window.__sceneReady") is True:
                    break
                time.sleep(0.25)
            for k in range(8):
                ev(ws, 11, "(function(){ var s=document.getElementById('orbit'), g=document.getElementById('stage'); window.scrollTo(0, s.offsetTop + %f * (s.offsetHeight - g.offsetHeight)); return 1; })()" % (k / 8.0))
                time.sleep(0.85)
                r = ev(ws, 12, Q)
                if r.get("none") or r.get("nohero"):
                    res["problems"].append(f"{k}: no hero block")
                    continue
                hb = [float(x) for x in r["hbox"].split(",")]
                st = r["stage"]; b = r["block"]; nm = r["name"]; ln = r["line"]; rl = r["rel"]
                boxes = [[int(v) for v in s.split(",")] for s in r["objbox"].split(";")]
                hb_hero = [int(v) for v in (r.get("herobox") or "0,0,0,0").split(",")]
                hi = IDS.index(r["hero"]) if r["hero"] in IDS else -1
                # text lines (name, tagline, release) against: non-hero sprite footprints + the hero's sharp mesh box
                lines = [t for t in (nm, ln, rl) if t]
                ov = []
                for i, ob in enumerate(boxes):
                    if i == hi:
                        continue
                    for li, t in enumerate(lines):
                        a = inter(t, ob)
                        if a > 4.0:
                            ov.append((i, li, int(a)))
                for li, t in enumerate(lines):
                    a = inter(t, hb_hero)
                    if a > 4.0:
                        ov.append(("hero-mesh", li, int(a)))
                res["stops"].append({"hero": r["hero"], "herosw": r["herosw"], "box": [round(x, 1) for x in b], "kids": r["kids"], "hbox": hb, "ov": ov, "op": r["op"], "hf": r["hf"], "text": r["text"][:80]})
                if abs(b[0] - hb[0]) > 1.0:
                    res["problems"].append(f"{k} {r['hero']}: block left {b[0]:.1f} != {hb[0]:.1f}")
                if abs(b[3] - (st[3] - hb[1])) > 1.0:
                    res["problems"].append(f"{k} {r['hero']}: block bottom {b[3]:.1f} != stage bottom - {hb[1]:.1f} ({st[3]-hb[1]:.1f})")
                if nm and abs(nm[0] - b[0]) > 0.6:
                    res["problems"].append(f"{k} {r['hero']}: name left {nm[0]:.1f} != block left {b[0]:.1f} (padding)")
                if b[4] > hb[2] + 1.0:
                    res["problems"].append(f"{k} {r['hero']}: block width {b[4]:.1f} > cap {hb[2]:.1f}")
                if ln and ln[4] > hb[3] + 1.0:
                    res["problems"].append(f"{k} {r['hero']}: tagline width {ln[4]:.1f} > {hb[3]:.1f}")
                if b[1] < st[1] - 1.0 or b[3] > st[3] + 1.0 or b[2] > st[2] + 1.0:
                    res["problems"].append(f"{k} {r['hero']}: block outside stage {[round(x) for x in b]} vs {[round(x) for x in st]}")
                if rl and abs(rl[3] - b[3]) > 5.0:
                    res["problems"].append(f"{k} {r['hero']}: last line bottom {rl[3]:.1f} vs block bottom {b[3]:.1f}")
                if ov:
                    res["problems"].append(f"{k} {r['hero']}: block overlaps object box {ov}")
                if r["herosw"] != "0":
                    res["problems"].append(f"{k} {r['hero']}: hero sprite weight {r['herosw']} (should be 0 = opaque mesh)")
                want_kids = ["name", "line", "rel"] if r.get("tag") == "1" else ["name", "rel"]
                if r["kids"] != want_kids:
                    res["problems"].append(f"{k} {r['hero']}: hero order {r['kids']}")
                if r["hero"] == "openclaw" and "Volunteer maintainer" not in r["text"]:
                    res["problems"].append(f"{k}: openclaw hero text {r['text'][:60]}")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()
        out[f"{w}x{h}"] = res
        print(f"== {w}x{h}: problems={res['problems'][:8]}")
    caps = os.environ.get("SPACE_CAPTURES", os.path.join(ENG, "captures"))
    os.makedirs(caps, exist_ok=True)
    json.dump(out, open(os.path.join(caps, "fit3_check.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
