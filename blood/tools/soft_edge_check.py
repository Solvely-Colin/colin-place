#!/usr/bin/env python3
"""engine-fix-3 item 2: draw order wall -> objects behind -> portrait core -> portrait feather -> objects
in front. Swaps the grey stand-in portrait texture for a soft-edged one (alpha gradient at the silhouette,
v = theta/pi so the front face is v=0 and the silhouette v=0.5), captures wide stop 0 with and without the
portrait, and measures the feather blend over the lantern (aidnd-blood, behind the portrait plane):
pixels where the no-portrait shot is lantern colour must be mixed toward the portrait grey by the feather
alpha (0 < a < 1). A sprite drawn after the feather would leave them at a ~ 0 (pure lantern).
Restores the original portrait textures at the end."""
import base64
import json
import os
import sys
import time

import numpy as np
from PIL import Image

ENG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ENG, "tools"))
from cdp_lib import launch, ev  # noqa: E402

OUT = os.environ.get("SPACE_CAPTURES", os.path.join(ENG, "captures"))
SPACE = os.path.join(ENG, "dist", "space")


def shot(ws):
    r = ws.call(90, "Page.captureScreenshot", {"format": "png"})
    p = os.path.join(OUT, "tmp_soft.png")
    open(p, "wb").write(base64.b64decode(r["result"]["data"]))
    return np.asarray(Image.open(p).convert("RGB"), dtype=np.float32)


def capture(ws, stop=0):
    ev(ws, 11, "(function(){ var s=document.getElementById('orbit'), g=document.getElementById('stage'); window.scrollTo(0, s.offsetTop + %f * (s.offsetHeight - g.offsetHeight)); return 1; })()" % (stop / 8.0))
    time.sleep(1.0)
    return shot(ws)


def main():
    os.makedirs(OUT, exist_ok=True)
    backups = {}
    for fmt in ("wide", "tall"):
        p = os.path.join(SPACE, "portrait-%s.webp" % fmt)
        backups[p] = open(p, "rb").read()
    try:
        # soft-edged stand-in: grey, alpha 1 inside, fading to 0 over v 0.35..0.50 (the silhouette)
        n = 256
        v = (np.arange(n)[:, None] / (n - 1.0)) * np.ones((1, n))
        a = np.clip((0.50 - v) / 0.15, 0.0, 1.0)
        tex = np.zeros((n, n, 4), dtype=np.uint8)
        tex[..., 0] = 140; tex[..., 1] = 141; tex[..., 2] = 143
        tex[..., 3] = (a * 255).astype(np.uint8)
        soft = Image.fromarray(tex, "RGBA")
        for fmt in ("wide", "tall"):
            soft.save(os.path.join(SPACE, "portrait-%s.webp" % fmt), "WEBP", quality=95, method=4)
        proc, ws = launch(1440, 900)
        try:
            ws.call(4, "Emulation.setFocusEmulationEnabled", {"enabled": True})
            ws.call(5, "Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 900, "deviceScaleFactor": 1, "mobile": False})
            ws.call(6, "Page.navigate", {"url": "http://127.0.0.1:8794/"})
            t0 = time.time()
            while time.time() - t0 < 25:
                if ev(ws, 10, "!!window.__sceneReady") is True:
                    break
                time.sleep(0.25)
            caps = []
            for st in range(8):
                caps.append(capture(ws, st))
            wall_rect = ev(ws, 12, "(function(){ var r=document.querySelector('.space-bg').getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()
        # fully transparent portrait -> wall + objects only
        z = np.zeros((n, n, 4), dtype=np.uint8)
        z[..., 0] = 140; z[..., 1] = 141; z[..., 2] = 143
        for fmt in ("wide", "tall"):
            Image.fromarray(z, "RGBA").save(os.path.join(SPACE, "portrait-%s.webp" % fmt), "WEBP", quality=95, method=4)
        proc, ws = launch(1440, 900)
        try:
            ws.call(5, "Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 900, "deviceScaleFactor": 1, "mobile": False})
            ws.call(6, "Page.navigate", {"url": "http://127.0.0.1:8794/"})
            t0 = time.time()
            while time.time() - t0 < 25:
                if ev(ws, 10, "!!window.__sceneReady") is True:
                    break
                time.sleep(0.25)
            none = []
            for st in range(8):
                none.append(capture(ws, st))
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()
        Image.fromarray(caps[0].astype(np.uint8)).save(os.path.join(OUT, "soft_portrait_stop0.png"))
        Image.fromarray(none[0].astype(np.uint8)).save(os.path.join(OUT, "noportrait_stop0.png"))
        caps = list(zip(caps, none))
        # per stop: feather band pixels whose underlying (no-portrait) pixel is an object (differs from the
        # wall image drawn at its rect), and the blend there
        grey = np.array([140.0, 141.0, 143.0], dtype=np.float32)
        out = {"stops": [], "wall_rect": wall_rect}
        Image.fromarray(caps[0][0].astype(np.uint8)).save(os.path.join(OUT, "soft_portrait_stop0.png"))
        Image.fromarray(caps[0][1].astype(np.uint8)).save(os.path.join(OUT, "noportrait_stop0.png"))
        bg = Image.open(os.path.join(SPACE, "bg-wide.webp")).convert("RGB")
        W, H = 1440, 900
        wallref = Image.new("RGB", (W, H), (5, 7, 11))
        x0w, y0w, x1w, y1w = [int(round(v)) for v in wall_rect]
        wallref.paste(bg.resize((x1w - x0w, y1w - y0w), Image.LANCZOS), (x0w, y0w))
        wallref = np.asarray(wallref, dtype=np.float32)
        for stop, (img_s, img_n) in enumerate(caps):
            diff = np.abs(img_s - img_n).max(axis=2)
            dn = grey[None, None, :] - img_n
            ch = np.argmax(np.abs(dn), axis=2)
            a = np.zeros(diff.shape)
            for c in range(3):
                m = ch == c
                a[m] = (img_s[..., c][m] - img_n[..., c][m]) / np.where(np.abs(dn[..., c][m]) > 12, dn[..., c][m], np.nan)
            band = (diff > 10) & (a > 0.05) & (a < 0.95)
            obj = np.abs(img_n - wallref).max(axis=2) > 22
            under = band & obj
            vals = a[under]
            ex = None
            if under.sum():
                ys, xs = np.where(under)
                k = int(np.argmin(np.abs(vals - 0.35)))
                ex = {"x": int(xs[k]), "y": int(ys[k]), "no_portrait_rgb": [int(v) for v in img_n[ys[k], xs[k]]],
                      "soft_rgb": [int(v) for v in img_s[ys[k], xs[k]]], "alpha": round(float(vals[k]), 3)}
            out["stops"].append({"stop": stop, "band_px": int(band.sum()), "band_over_object_px": int(under.sum()),
                                 "alpha_over_object": {"mean": round(float(vals.mean()), 3), "p50": round(float(np.percentile(vals, 50)), 3), "max": round(float(vals.max()), 3)} if vals.size else None,
                                 "example": ex,
                                 "object_px_under_band_unchanged": int((band & obj & (np.abs(img_s - img_n).max(axis=2) <= 4)).sum())})
        os.makedirs(OUT, exist_ok=True)
        open(os.path.join(OUT, "soft_edge.json"), "w").write(json.dumps(out, indent=1))
        print(json.dumps(out, indent=1)[:2500])
    finally:
        for p, b in backups.items():
            open(p, "wb").write(b)


if __name__ == "__main__":
    main()
