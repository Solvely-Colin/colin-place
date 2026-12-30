#!/usr/bin/env python3
"""engine-fix-3 item 3: the wall layer sits where the still picture does: left = vw/2 - 1200u (wide) or
vw/2 - 690u (tall), bottom on the stage bottom, 2400u / 1380u wide. Reads the live space-bg rect at
several window sizes and compares with the fit rule."""
import json
import os
import sys
import time

ENG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ENG, "tools"))
from cdp_lib import launch, ev  # noqa: E402

OUT = os.environ.get("SPACE_CAPTURES", os.path.join(ENG, "captures"))
SIZES = [(1440, 900, 1, False), (1024, 768, 1, False), (844, 390, 2, False), (390, 844, 2, True), (390, 664, 2, True), (360, 640, 2, True)]
Q = """(function(){ var e=document.querySelector('.eng'); var bg=e.querySelector('.space-bg'); var st=document.getElementById('stage').getBoundingClientRect();
  var r=bg.getBoundingClientRect(); return {variant:e.getAttribute('data-variant'), u:+getComputedStyle(e).getPropertyValue('--u'),
    stage:[st.left, st.top, st.right, st.bottom], bg:[r.left, r.top, r.right, r.bottom, r.width, r.height], src:(bg.getAttribute('src')||'').split('/').pop()}; })()"""


def main():
    out = {}
    for (w, h, dpr, mob) in SIZES:
        proc, ws = launch(w, h, mobile=mob, dpr=dpr)
        ws.call(5, "Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": dpr, "mobile": mob})
        try:
            ws.call(6, "Page.navigate", {"url": "http://127.0.0.1:8794/"})
            t0 = time.time()
            while time.time() - t0 < 25:
                if ev(ws, 10, "!!window.__sceneReady") is True:
                    break
                time.sleep(0.25)
            r = ev(ws, 11, Q)
            st = r["stage"]; bg = r["bg"]; u = r["u"]
            wide = r["variant"] == "wide"
            exp_left = w / 2.0 - (1200.0 if wide else 690.0) * u
            exp_w = (2400.0 if wide else 1380.0) * u
            exp_h = (1400.0 if wide else 1888.0) * u
            r["expect"] = {"left": round(exp_left, 1), "width": round(exp_w, 1), "height": round(exp_h, 1), "bottom": round(st[3], 1)}
            r["ok"] = {"left": abs(bg[0] - exp_left) < 1.0, "width": abs(bg[4] - exp_w) < 1.0, "height": abs(bg[5] - exp_h) < 1.0,
                       "bottom": abs(bg[3] - st[3]) < 1.0}
            out[f"{w}x{h}"] = r
            print(f"{w}x{h} {r['variant']} u={u}: bg left {bg[0]:.1f} (exp {exp_left:.1f}) width {bg[4]:.1f} (exp {exp_w:.1f}) height {bg[5]:.1f} (exp {exp_h:.1f}) bottom {bg[3]:.1f} (stage {st[3]:.1f}) -> {r['ok']}")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, "wall_rect_check.json"), "w").write(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
