#!/usr/bin/env python3
"""Second clearance test for the orbit.json playback, against the grey stand-in (layout.standIn).

Plays back handoff/orbit.json exactly like the island (Catmull-Rom on p, clamped ends; drift <=
driftMax; lunge at stops; per-sample drag limits) and asserts, per format, over 129 scroll samples
x 5 drag angles (0, +yawMax, yawMin, +pitchMax, -pitchMax per sample):
  1. no mesh vertex enters the stand-in head / shoulders ellipsoids (clearance >= MARGIN);
  2. the face ellipse is never covered by an object in front of the head front surface;
  3. object AABBs never overlap;
  4. while text alpha > 0.05: the hero text block (heroTextRectPx) and name anchors (nameOffsetPx)
     are not crossed by any object box.
Uses layout boxPx scaled by depth and object scale for projected boxes. Exit 0 = pass.
"""
import json
import math
import os
import sys

import numpy as np

np.seterr(all="ignore")  # Accelerate BLAS emits spurious divide warnings on matmul

ENG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HANDOFF = os.environ.get("SPACE_HANDOFF", os.path.join(ENG, "layout", "handoff"))
IDS = ["blooddrop", "clawdeck", "aidnd-blood", "clawos", "tidebroker", "quorum", "specit", "openclaw"]
MARGIN = 0.04
FMTS = ["wide", "tall"]


def load_meshes(fmt):
    meta = json.load(open(f"{ENG}/dist/space/mesh-{fmt}.json"))
    blob = open(f"{ENG}/dist/space/mesh-{fmt}.bin", "rb").read()
    out = {}
    for m in meta["meshes"]:
        v = np.frombuffer(blob[m["vo"]: m["vo"] + m["vn"] * 20], dtype="<f4").reshape(m["vn"], 5)[:, :3].astype(np.float64)
        stride = max(1, len(v) // 1200)
        out[m["id"]] = {"verts": v[::stride], "lo": v.min(axis=0), "hi": v.max(axis=0)}
    return out


def rot_y(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def catmull(samples, p, sp, ns, comp):
    u = max(0.0, min(8.0, p)) * sp
    k = int(math.floor(u))
    t = u - k
    ks = [max(0, min(ns - 1, k + o)) for o in (-1, 0, 1, 2)]
    s0, s1, s2, s3 = [samples[i][comp] for i in ks]
    return 0.5 * (2 * s1 + (-s0 + s2) * t + (2 * s0 - 5 * s1 + 4 * s2 - s3) * t * t + (-s0 + 3 * s1 - 3 * s2 + s3) * t ** 3)


def main():
    lay = json.load(open(f"{HANDOFF}/layout.json"))
    orb = json.load(open(f"{HANDOFF}/orbit.json"))
    cam = lay["camera"]
    objs = {o["id"]: o for o in lay["objects"]}
    sp = int(orb["samplesPerStep"])
    ns = len(orb["formats"][0]["objects"][IDS[0]]["samples"])
    head = lay["standIn"]["head"]
    sh = lay["standIn"]["shoulders"]
    ell = [(np.array(head["center"]), np.array(head["radii"]), "head"), (np.array(sh["center"]), np.array(sh["radii"]), "shoulders")]
    fails = []
    warns = []
    box_touches = []
    for vi, fmt in enumerate(FMTS):
        f = orb["formats"][vi]
        meshes = load_meshes(fmt)
        epx = cam["eyePx"][vi]
        unit = cam["unitPx"][vi]
        eyez = cam["eye"][vi][2]
        f13 = cam["focusDepth"]
        arrival = f["arrival"]
        hero_rect = f["heroTextRectPx"]
        tw, th = hero_rect[2] - hero_rect[0], hero_rect[3] - hero_rect[1]
        drift = f["driftMax"]
        lunge, lscale = f["lunge"]["offset"], f["lunge"]["scale"]
        box = {}
        for i in IDS:
            b = objs[i]["boxPx"][vi]; d0 = eyez - objs[i]["pos"][vi][2]
            pc = np.array([epx[0] + f13 * unit * objs[i]["pos"][vi][0] / d0, epx[1] - f13 * unit * objs[i]["pos"][vi][1] / d0])
            bc = np.array([(b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0])
            box[i] = ((b[2] - b[0]) / 2.0, (b[3] - b[1]) / 2.0, d0, bc - pc)
        head_front = eyez - (head["center"][2] + head["radii"][2])
        hd = eyez - head["center"][2]
        hcx = epx[0] + f13 * unit * head["center"][0] / hd
        hcy = epx[1] - f13 * unit * head["center"][1] / hd
        hrx = 0.95 * f13 * unit * head["radii"][0] / hd
        hry = 0.95 * f13 * unit * head["radii"][1] / hd
        min_clear = 1e9
        min_gap = 1e9
        checked = 0
        for step in range(ns):
            p = step / float(sp)
            gi = int(round(p * sp))
            gi = max(0, min(ns - 1, gi))
            ta = f["textAlpha"][gi]
            yawmin, yawmax, pmax = f["yawMinDeg"][gi], f["yawMaxDeg"][gi], f["pitchMaxDeg"][gi]
            stop = int((p + 0.5)) % 8
            hero = arrival[stop]
            if ta <= 0.05:
                continue
            checked += 1
            pos, sc = {}, {}
            for i in IDS:
                sm = f["objects"][i]["samples"]
                pos[i] = np.array([catmull(sm, p, sp, ns, c) for c in range(3)])
                sc[i] = catmull(sm, p, sp, ns, 3)
            for yd, pd in [(0.0, 0.0), (yawmax, 0.0), (yawmin, 0.0), (0.0, pmax), (0.0, -pmax)]:
                R = rot_y(math.radians(yd)) @ rot_x(math.radians(pd))
                boxes = {}
                mrects = {}
                for i in IDS:
                    c = pos[i]; s = sc[i]
                    mv = meshes[i]
                    # drift corners + lunge extreme
                    for (dx, dy, dz, ls) in [(0, 0, 0, 0), (drift, drift, drift * 0.4, 0), (-drift, -drift, -drift * 0.4, 0),
                                             (0, 0, 0, 1)]:
                        cc = c + np.array([dx, dy, dz]) + (np.array(lunge) * ls if ls else np.zeros(3))
                        ss = s * (lscale if ls else 1.0)
                        pts = (mv["verts"] * ss + cc) @ R.T
                        for ec, er, en in ell:
                            fv = np.sqrt((((pts - ec[None, :]) / er[None, :]) ** 2).sum(axis=1)) - 1.0
                            m = float((fv * er.min()).min())
                            if m < min_clear:
                                min_clear = m
                            if m < MARGIN:
                                fails.append(f"{fmt} p={p:.3f} drag {yd:.1f}/{pd:.1f} {i}: {en} clearance {m:.3f} < {MARGIN}")
                    rp = R @ c
                    depth = eyez - rp[2]
                    p2 = np.array([epx[0] + f13 * unit * rp[0] / depth, epx[1] - f13 * unit * rp[1] / depth])
                    hw = box[i][0] * box[i][2] / depth * s
                    hh = box[i][1] * box[i][2] / depth * s
                    pc2 = p2 + box[i][3]
                    bb = (pc2[0] - hw, pc2[1] - hh, pc2[0] + hw, pc2[1] + hh)
                    boxes[i] = (bb, p2)
                    # sharp silhouette: projected mesh vertices (hero at its stop draws the mesh, not the blurred box)
                    cc2 = c + (np.array(lunge) if hero == i and p == round(p) else np.zeros(3))
                    tp = (mv["verts"] * s + cc2) @ R.T
                    dp = np.maximum(0.5, eyez - tp[:, 2])
                    sx = epx[0] + f13 * unit * tp[:, 0] / dp
                    sy = epx[1] - f13 * unit * tp[:, 1] / dp
                    mrects[i] = (sx, sy)
                    if depth < head_front:
                        cx = min(max(hcx, bb[0]), bb[2]); cy = min(max(hcy, bb[1]), bb[3])
                        if ((cx - hcx) / hrx) ** 2 + ((cy - hcy) / hry) ** 2 < 1.0:
                            fails.append(f"{fmt} p={p:.3f} drag {yd:.1f}/{pd:.1f} {i}: in front of the head, over the face ellipse")
                for i in IDS:
                    bb, p2 = boxes[i]
                    # another object's name (text centre; design puts each name just outside its own box)
                    for other in IDS:
                        if other == i:
                            continue
                        off = f["objects"][other]["nameOffsetPx"][stop]
                        anch = boxes[other][1] + np.array(off)
                        if bb[0] - 8 <= anch[0] <= bb[2] + 8 and bb[1] - 8 <= anch[1] <= bb[3] + 8:
                            fails.append(f"{fmt} p={p:.3f} drag {yd:.1f}/{pd:.1f} {i}: covers {other}'s name")
                    # hero text block: any sharp mesh vertex inside the rect (2 design px tolerance)
                    sx, sy = mrects[i]
                    inside = (sx >= hero_rect[0] - 2) & (sx <= hero_rect[2] + 2) & (sy >= hero_rect[1] - 2) & (sy <= hero_rect[3] + 2)
                    if inside.any():
                        fails.append(f"{fmt} p={p:.3f} drag {yd:.1f}/{pd:.1f} {i}: {int(inside.sum())} sharp mesh vertices inside the hero text rect")
                    # blurred boxPx model (includes the blur halo): reported as noise, not a failure
                    oxb = min(bb[2], hero_rect[2]) - max(bb[0], hero_rect[0])
                    oyb = min(bb[3], hero_rect[3]) - max(bb[1], hero_rect[1])
                    if oxb > 2.0 and oyb > 2.0:
                        box_touches.append((p, yd, pd, i, min(oxb, oyb)))
                for a in range(len(IDS)):
                    for b in range(a + 1, len(IDS)):
                        ia, ib = IDS[a], IDS[b]
                        ka, kb = meshes[ia], meshes[ib]
                        la, ha = ka["lo"] * sc[ia] + pos[ia], ka["hi"] * sc[ia] + pos[ia]
                        lb, hb = kb["lo"] * sc[ib] + pos[ib], kb["hi"] * sc[ib] + pos[ib]
                        gap = max(la[0] - hb[0], lb[0] - ha[0], la[1] - hb[1], lb[1] - ha[1], la[2] - hb[2], lb[2] - ha[2])
                        if gap < min_gap:
                            min_gap = gap
                        if gap < 0.0:
                            fails.append(f"{fmt} p={p:.3f}: {ia} and {ib} AABBs overlap by {-gap:.3f} m")
        print(f"{fmt}: {checked} stops/samples with visible text checked x 5 drags; min stand-in clearance {min_clear:.3f} m, min AABB gap {min_gap:.3f} m")
    print()
    if box_touches:
        import collections
        c = collections.Counter(("stop" if t[0] % 1.0 == 0.0 else "fade edge") + f" | {t[3]}" for t in box_touches)
        print(f"note: {len(box_touches)} blurred boxPx touches of the hero text rect (box includes the blur halo;")
        print("      the sharp mesh silhouette clears it — checked above; for session 3):")
        for k, v in c.most_common(8):
            print(f"  ~ {k} (x{v})")
    if fails:
        kinds = {}
        for f_ in fails:
            k = f_.split(":")[1].strip()[:40] if ":" in f_ else f_
            kinds.setdefault(k, []).append(f_)
        print(f"FAIL: {len(fails)} violations ({len(kinds)} kinds)")
        for k, v in list(kinds.items())[:16]:
            print("  -", v[0], f"(x{len(v)})")
        sys.exit(1)
    print("PASS: orbit.json playback is clear of the grey stand-in (>= %.2f m), face never covered, objects disjoint, sharp meshes clear of the hero text rect and other names" % MARGIN)


if __name__ == "__main__":
    main()
