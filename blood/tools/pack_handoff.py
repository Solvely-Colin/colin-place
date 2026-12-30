#!/usr/bin/env python3
import os as _os
_ENG = _os.path.dirname(_os.path.dirname(_os.path.abspath(__file__)))
"""Build the engine's static assets from the handoff (<handoff>).

Usage: pack_handoff.py [--handoff DIR] [--out DIST]

Per format (desktop, phone) writes:
  DIST/assets/mesh-<f>.bin     verts (pos3, normal3, uv2 = 8 f32) then indices (u16|u32) for the 8 objects + stand-in
  DIST/assets/mesh-<f>.json    per mesh: byte offsets, counts, parts [[start,count,mat,tex+1,mode]], materials,
                               textures {file,w,h}, sprites {file,w,h}, bbox
  DIST/assets/tx<f>_*.raw      RGBA8 textures decoded from the handoff GLBs (downscaled to --tex-max)
  DIST/assets/sp<f>_*.raw      RGBA8 sprites decoded from the handoff .sprite.webp (straight alpha)
  DIST/assets/bg-<f>.webp      studio wall (kept as WebP; drawn as the stage background image)
Meshes are unlit-textured: mode 0 opaque, mode 1 alpha-blended (the lantern glass, drawn last, no depth write).
The stand-in portrait is two grey ellipsoids (head + shoulders) from layout.standIn.
"""
import argparse
import io
import json
import math
import os
import shutil
import struct
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
def parse_glb(path):
    data = open(path, "rb").read()
    off = 12
    doc = None
    bn = b""
    while off < len(data):
        clen, ctype = struct.unpack_from("<I4s", data, off)
        body = data[off + 8: off + 8 + clen]
        if ctype == b"JSON":
            doc = json.loads(body)
        elif ctype == b"BIN\x00":
            bn = body
        off += 8 + clen + ((4 - clen % 4) % 4 if clen % 4 else 0)
    return doc, bn


def accessor(doc, bn, idx):
    acc = doc["accessors"][idx]
    bv = doc["bufferViews"][acc["bufferView"]]
    fmt, size = {5126: ("f", 4), 5123: ("H", 2), 5125: ("I", 4), 5121: ("B", 1)}[acc["componentType"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    stride = bv.get("byteStride", size * ncomp)
    o = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    elem = size * ncomp
    if stride == elem:
        raw = bn[o: o + acc["count"] * elem]
        arr = np.frombuffer(raw, dtype={"f": "<f4", "H": "<u2", "I": "<u4", "B": "u1"}[fmt])
        return arr.reshape(acc["count"], ncomp) if ncomp > 1 else arr
    out = np.zeros((acc["count"], ncomp), dtype=np.float32)
    for i in range(acc["count"]):
        out[i] = struct.unpack_from("<" + fmt * ncomp, bn, o + i * stride)
    return out

IDS = ["blooddrop", "clawdeck", "aidnd-blood", "clawos", "tidebroker", "quorum", "specit", "openclaw"]
FMTS = ["desktop", "phone"]
OUT = ["wide", "tall"]


def load_handoff_glb(path):
    """-> verts (N,8 f32), indices (u32), parts [[start,count,mat,tex+1,mode]], mats [[r,g,b,rough,metal,cc]],
          textures [(key, PIL)]"""
    doc, bn = parse_glb(path)
    images = doc.get("images", [])
    gl_textures = doc.get("textures", [])
    mats = doc.get("materials", [])
    cache = {}

    def image_of(tex_index):
        if tex_index in cache:
            return cache[tex_index]
        src = gl_textures[tex_index].get("source")
        if src is None:
            cache[tex_index] = None
            return None
        im = images[src]
        bv = doc["bufferViews"][im["bufferView"]]
        blob = bn[bv.get("byteOffset", 0): bv.get("byteOffset", 0) + bv["byteLength"]]
        pil = Image.open(io.BytesIO(blob)).convert("RGBA")
        cache[tex_index] = pil
        return pil

    verts_out, idx_out, parts, mat_out, textures = [], [], [], [], []
    mat_idx = {}
    tex_key = {}

    def add_prim(prim, world_t, world_r):
        pa = prim["attributes"]
        pos = accessor(doc, bn, pa["POSITION"]).astype(np.float64)
        nrm = accessor(doc, bn, pa["NORMAL"]).astype(np.float64) if "NORMAL" in pa else np.zeros_like(pos)
        uv = accessor(doc, bn, pa["TEXCOORD_0"]).astype(np.float64) if "TEXCOORD_0" in pa else np.zeros((len(pos), 2))
        if world_r is not None:
            pos = pos @ world_r.T
            nrm = nrm @ world_r.T
        if world_t is not None:
            pos = pos + world_t
        ix = accessor(doc, bn, prim["indices"]).astype(np.int64) if "indices" in prim else np.arange(len(pos), dtype=np.int64)
        mi = prim.get("material")
        m = mats[mi] if mi is not None else {}
        pbr = m.get("pbrMetallicRoughness", {})
        bc = pbr.get("baseColorFactor", [1, 1, 1, 1])
        alpha_blend = m.get("alphaMode") == "BLEND"
        tex = 0
        if "baseColorTexture" in pbr:
            pil = image_of(pbr["baseColorTexture"]["index"])
            if pil is not None:
                k = id(pil)
                if k not in tex_key:
                    tex_key[k] = len(textures)
                    textures.append(pil)
                tex = tex_key[k] + 1
        mk = (m.get("name", ""), tex, round(float(bc[0]), 3), round(float(bc[1]), 3), round(float(bc[2]), 3))
        if mk not in mat_idx:
            mat_idx[mk] = len(mat_out)
            mat_out.append([float(bc[0]), float(bc[1]), float(bc[2]), float(pbr.get("roughnessFactor", 1.0)),
                            float(pbr.get("metallicFactor", 1.0)), 0.0])
        m_i = mat_idx[mk]
        base = sum(len(v) for v in verts_out)
        verts_out.append(np.concatenate([pos, uv], axis=1).astype("<f4"))
        start = sum(len(i) for i in idx_out)
        idx_out.append(ix + base)
        parts.append([start, len(ix), m_i, tex, 1 if alpha_blend else 0])

    scene = doc.get("scenes", [{}])[doc.get("scene", 0)]
    stack = [(n, None, None) for n in scene.get("nodes", [])]
    while stack:
        ni, t, r = stack.pop()
        node = doc["nodes"][ni]
        if "mesh" in node:
            for prim in doc["meshes"][node["mesh"]]["primitives"]:
                add_prim(prim, t, r)
        for ch in node.get("children", []):
            stack.append((ch, t, r))
    verts = np.concatenate(verts_out, axis=0)
    indices = np.concatenate(idx_out).astype(np.uint32)
    lo, hi = verts[:, :3].min(axis=0), verts[:, :3].max(axis=0)
    bbox = [float(x) for x in lo] + [float(x) for x in hi]
    return verts, indices, parts, mat_out, textures, bbox


def ellipsoid(center, radii, segs=32, rings=20):
    vs, ns, us, idx = [], [], [], []
    cx, cy, cz = center
    rx, ry, rz = radii
    for i in range(rings + 1):
        th = math.pi * i / rings
        for j in range(segs + 1):
            ph = 2 * math.pi * j / segs
            nx, ny, nz = math.sin(th) * math.cos(ph), math.sin(th) * math.sin(ph), math.cos(th)
            vs.append((cx + rx * nx, cy + ry * ny, cz + rz * nz))
            ns.append((nx / rx, ny / ry, nz / rz))
            us.append((j / segs, i / rings))
    for i in range(rings):
        for j in range(segs):
            a = i * (segs + 1) + j
            b = a + 1
            c = a + segs + 1
            d = c + 1
            idx += [a, c, b, b, c, d]
    ns = np.array(ns)
    ns = ns / np.linalg.norm(ns, axis=1, keepdims=True)
    return np.array(vs), ns, np.array(us), np.array(idx, dtype=np.uint32)


def standin_mesh(lay):
    h = lay["standIn"]["head"]
    s = lay["standIn"]["shoulders"]
    parts_v, parts_n, parts_u, parts_i = [], [], [], []
    base = 0
    for cfg in (h, s):
        v, n, u, i = ellipsoid(cfg["center"], cfg["radii"])
        parts_v.append(v)
        parts_n.append(n)
        parts_u.append(u)
        parts_i.append(i + base)
        base += len(v)
    v = np.concatenate(parts_v)
    n = np.concatenate(parts_n)
    u = np.concatenate(parts_u)
    verts = np.concatenate([v, n, u], axis=1).astype("<f4")
    idx = np.concatenate(parts_i).astype(np.uint32)
    lo, hi = v.min(axis=0), v.max(axis=0)
    bbox = [float(x) for x in lo] + [float(x) for x in hi]
    return verts, idx, [[0, len(idx), 0, 0, 0]], [[0.52, 0.53, 0.55, 0.85, 0.0, 0.0]], bbox


def write_tex(img, max_dim, out_path):
    im = img.convert("RGBA")
    w, h = im.size
    sc = min(1.0, max_dim / float(max(w, h)))
    if sc < 1.0:
        im = im.resize((max(1, int(round(w * sc))), max(1, int(round(h * sc)))), Image.LANCZOS)
    open(out_path, "wb").write(im.tobytes())
    return im.size


def main():
    ap = argparse.ArgumentParser()
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--handoff", default=os.environ.get("SPACE_HANDOFF", os.path.join(here, "layout", "handoff")))
    ap.add_argument("--out", default=os.path.join(here, "dist"))
    ap.add_argument("--tex-desktop", type=int, default=1024)
    ap.add_argument("--tex-phone", type=int, default=512)
    ap.add_argument("--sprite-desktop", type=float, default=0.5)
    ap.add_argument("--sprite-phone", type=float, default=0.5)
    a = ap.parse_args()
    adir = os.path.join(a.out, "space")
    os.makedirs(adir, exist_ok=True)
    lay = json.load(open(os.path.join(a.handoff, "layout.json")))
    tex_max = {"desktop": a.tex_desktop, "phone": a.tex_phone}
    spr_sc = {"desktop": a.sprite_desktop, "phone": a.sprite_phone}
    summary = {}
    for fi, fmt in enumerate(FMTS):
        ofmt = OUT[fi]
        for f in os.listdir(adir):
            if f.startswith(f"tx{ofmt[0]}_") or f.startswith(f"sp{ofmt[0]}_") or f.startswith(f"mesh-{ofmt}") or f == f"bg-{ofmt}.webp":
                os.remove(os.path.join(adir, f))
        blob = bytearray()
        meshes = []
        textures = []
        sprites = []

        def add_tex(img, prefix):
            name = f"{prefix}{len(textures)}.webp"
            im = img.convert("RGBA")
            w0, h0 = im.size
            sc = min(1.0, tex_max[fmt] / float(max(w0, h0)))
            if sc < 1.0:
                im = im.resize((max(1, int(round(w0 * sc))), max(1, int(round(h0 * sc)))), Image.LANCZOS)
            if im.getextrema()[3][0] == 255:
                im.convert("RGB").save(os.path.join(adir, name), "WEBP", quality=84, method=4)
            else:
                im.save(os.path.join(adir, name), "WEBP", quality=88, method=4)
            textures.append({"file": name, "w": im.size[0], "h": im.size[1]})
            return len(textures) - 1

        for mid in IDS:
            verts, idx, parts, mats, imgs, bbox = load_handoff_glb(os.path.join(a.handoff, fmt, mid + ".glb"))
            tex_ids = [add_tex(im, f"tx{ofmt[0]}_{mid}_") for im in imgs]
            p_out = []
            for (s, c, mi, ti, mode) in parts:
                p_out.append([s, c, mi, (tex_ids[ti - 1] + 1) if ti > 0 else 0, mode])
            wide = len(verts) >= 65536
            vb = np.ascontiguousarray(verts, dtype="<f4").tobytes()
            ib = np.ascontiguousarray(idx, dtype="<u4" if wide else "<u2").tobytes()
            vo = len(blob); blob.extend(vb); io_ = len(blob); blob.extend(ib)
            # sprite
            spr = None
            for o in lay["objects"]:
                if o["id"] == mid:
                    sp = o["sprite"][FMTS.index(fmt)]
                    pil = Image.open(os.path.join(a.handoff, sp["file"])).convert("RGBA")
                    w, h = pil.size
                    name = f"sp{ofmt[0]}_{mid}.webp"
                    im = pil
                    if spr_sc[fmt] != 1.0:
                        im = pil.resize((max(1, int(round(w * spr_sc[fmt]))), max(1, int(round(h * spr_sc[fmt])))), Image.LANCZOS)
                    im.save(os.path.join(adir, name), "WEBP", quality=90, method=4)
                    sprites.append({"id": mid, "file": name, "w": im.size[0], "h": im.size[1]})
                    spr = len(sprites) - 1
            meshes.append({"id": mid, "vo": vo, "vn": len(verts), "io": io_, "in": len(idx), "iw": 4 if wide else 2,
                           "parts": p_out, "mats": [[round(x, 4) for x in m] for m in mats], "bbox": [round(x, 4) for x in bbox],
                           "sprite": spr})
        open(os.path.join(adir, f"mesh-{ofmt}.bin"), "wb").write(bytes(blob))
        meta = {"version": 3, "format": ofmt, "textures": textures, "sprites": sprites, "meshes": meshes}
        open(os.path.join(adir, f"mesh-{ofmt}.json"), "w").write(json.dumps(meta, separators=(",", ":")))
        # background image stays WebP
        bgw = lay["background"].get("wide")
        if bgw and bgw.get("files"):
            bg = bgw["files"][FMTS.index(fmt)]["file"]
        else:
            bg = lay["background"]["files"][FMTS.index(fmt)]["file"]
        Image.open(os.path.join(a.handoff, bg)).save(os.path.join(adir, f"bg-{ofmt}.webp"), "WEBP", quality=82, method=6)
        total_tex = sum(os.path.getsize(os.path.join(adir, t["file"])) for t in textures)
        total_spr = sum(os.path.getsize(os.path.join(adir, s["file"])) for s in sprites)
        summary[ofmt] = {"bin": len(blob), "json": os.path.getsize(os.path.join(adir, f"mesh-{ofmt}.json")),
                        "textures": len(textures), "texBytes": total_tex, "sprites": len(sprites), "spriteBytes": total_spr,
                        "bg": os.path.getsize(os.path.join(adir, f"bg-{ofmt}.webp"))}
        print(ofmt, summary[ofmt])
    # portrait slot: shared portrait.bin + per-format portrait-<fmt>.json / .webp (portrait files, if any, win)
    verts, idx, parts, mats, bbox = standin_mesh(lay)
    vb = np.ascontiguousarray(verts[:, :5], dtype="<f4").tobytes()     # pos3 + uv2, stride 20
    ib = np.ascontiguousarray(idx, dtype="<u2").tobytes()
    tex = np.zeros((256, 256, 4), dtype=np.uint8)
    for y in range(256):
        v = 118 + int(40 * (1.0 - y / 255.0))
        tex[y, :, 0] = v; tex[y, :, 1] = v + 1; tex[y, :, 2] = v + 3; tex[y, :, 3] = 255
    for f in os.listdir(adir):
        if f.startswith("portrait") and f.endswith((".json", ".webp", ".raw")):
            os.remove(os.path.join(adir, f))
    for fi, ofmt in enumerate(OUT):
        if os.path.exists(os.path.join(a.handoff, f"portrait-{ofmt}.json")) and os.path.exists(os.path.join(a.handoff, f"portrait-{ofmt}.webp")):
            # session 3's portrait slot: copy the three files
            if not os.path.exists(os.path.join(adir, "portrait.bin")):
                shutil.copyfile(os.path.join(a.handoff, "portrait.bin"), os.path.join(adir, "portrait.bin"))
            shutil.copyfile(os.path.join(a.handoff, f"portrait-{ofmt}.json"), os.path.join(adir, f"portrait-{ofmt}.json"))
            shutil.copyfile(os.path.join(a.handoff, f"portrait-{ofmt}.webp"), os.path.join(adir, f"portrait-{ofmt}.webp"))
            print("portrait slot:", ofmt, "from handoff")
            continue
        if not os.path.exists(os.path.join(adir, "portrait.bin")):
            open(os.path.join(adir, "portrait.bin"), "wb").write(vb + ib)
        pj = {"version": 1, "note": "portrait slot (grey stand-in): shared portrait.bin + per-format json/webp",
              "vertexCount": int(len(verts)), "indexCount": int(len(idx)), "vertexStride": 20, "vertexOffset": 0,
              "positionOffset": 0, "uvOffset": 12, "indexOffset": int(len(vb)), "indexWidth": 2,
              "triangleCount": int(len(idx) // 3),
              "texture": {"file": f"portrait-{ofmt}.webp", "width": 256, "height": 256, "format": "webp"}}
        open(os.path.join(adir, f"portrait-{ofmt}.json"), "w").write(json.dumps(pj, indent=1))
        Image.fromarray(tex, "RGBA").save(os.path.join(adir, f"portrait-{ofmt}.webp"), "WEBP", quality=90, method=4)
    print("portrait slot files:", [f for f in sorted(os.listdir(adir)) if f.startswith("portrait")])
    json.dump(summary, open(os.path.join(a.out, "pack_summary.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
