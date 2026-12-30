#!/usr/bin/env python3
"""engine-fix-3 item 14: a missing required file always ends in onFail("load-failed") within 15 s and
never leaves a live scene without the portrait. Blocks files with Network.setBlockedURLs, 3 runs each:
  portrait json / portrait webp / portrait.bin (wide), portrait webp (phone), one object texture.
Prints reason, seconds, hasEng and still visibility per run; writes captures/fail_check.json."""
import json
import os
import sys
import time

ENG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ENG, "tools"))
from cdp_lib import launch, ev  # noqa: E402

OUT = os.environ.get("SPACE_CAPTURES", os.path.join(ENG, "captures"))
CASES = [
    ("portrait-wide-json", 1440, 900, 1, False, ["*portrait-wide.json*"]),
    ("portrait-wide-webp", 1440, 900, 1, False, ["*portrait-wide.webp*"]),
    ("portrait-bin", 1440, 900, 1, False, ["*portrait.bin*"]),
    ("portrait-tall-webp", 390, 844, 2, True, ["*portrait-tall.webp*"]),
    ("texture", 1440, 900, 1, False, ["*txw_clawos_4.webp*"]),
]
ST = """(function(){ var e=document.querySelector('.eng'); var s=document.getElementById('still');
  return {fail: window.__sceneFail || null, ready: !!window.__sceneReady, hasEng: !!e,
    stage: e && e.getAttribute('data-stage'), frames: e && e.getAttribute('data-frames'), port: e && e.getAttribute('data-port'),
    dfail: e && e.getAttribute('data-fail'), still: s ? getComputedStyle(s).visibility : null}; })()"""


def main():
    out = {}
    for name, w, h, dpr, mob, patterns in CASES:
        runs = []
        for run in range(3):
            proc, ws = launch(w, h, mobile=mob, dpr=dpr)
            try:
                ws.call(4, "Emulation.setFocusEmulationEnabled", {"enabled": True})
                ws.call(5, "Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": dpr, "mobile": mob})
                ws.call(6, "Network.enable")
                ws.call(7, "Network.setBlockedURLs", {"urls": patterns})
                ws.call(8, "Page.navigate", {"url": "http://127.0.0.1:8794/"})
                t0 = time.time()
                res = None
                while time.time() - t0 < 22:
                    s = ev(ws, 9, ST)
                    if isinstance(s, dict) and (s.get("fail") or s.get("ready")):
                        res = s
                        break
                    time.sleep(0.2)
                dt = round(time.time() - t0, 2)
                if res is None:
                    res = ev(ws, 10, ST)
                runs.append({"fail": res.get("fail"), "ready": res.get("ready"), "hasEng": res.get("hasEng"),
                             "still": res.get("still"), "secs": dt, "stage": res.get("stage"), "port": res.get("port"), "dfail": res.get("dfail")})
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except Exception:
                    proc.kill()
        out[name] = runs
        print(name, runs)
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, "fail_check.json"), "w").write(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
