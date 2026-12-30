# Local patch: depth test/write/clear + index buffers for blood-web's WebGL2 command buffer

Base: anomalyco/blood-web `84b98590`, **MIT License — Copyright (c) 2026 Anomaly** (full notice below
and in the header of the shipped `blood-gpu.js`). Local copy in `engine/web`; nothing upstream was
opened, contacted or changed.

Files changed (patched copies and unified diffs in this folder):
- `web/pkg/web/gpu.blood` → `gpu.patched.blood` (`gpu.blood.diff`)
- `web/js/blood-gpu.js` → `blood-gpu.patched.js` (`blood-gpu.diff`; `node --check` passes)

Served file: `dist/assets/blood-gpu.js` = `blood-gpu.patched.js` (22,395 B raw / 5,4xx gz) with the
upstream MIT notice kept at the top of the file.

## What the patch adds (smallest change that makes the scene honest)

| Op / change | Encoding | Runtime effect |
|---|---|---|
| `GPU_OP_DEPTH_TEST = 33` | u8 on/off | `gl.enable(DEPTH_TEST); depthFunc(LEQUAL); depthMask(true)` or `disable(DEPTH_TEST)` |
| `GPU_OP_CLEAR_DEPTH = 34` | f32 value | `gl.clearDepth(v); gl.clear(DEPTH_BUFFER_BIT)` (bound framebuffer) |
| `GPU_OP_CREATE_INDEX_BUFFER = 35` | u32 id, blob, u8 dynamic | `ELEMENT_ARRAY_BUFFER` buffer (u16 or u32 indices) |
| `GPU_OP_DRAW_ELEMENTS = 36` | u8 mode, u32 id, u32 count, u8 wide, u32 offset | `bindBuffer(ELEMENT_ARRAY_BUFFER)` + `gl.drawElements(mode, count, wide ? UNSIGNED_INT : UNSIGNED_SHORT, offset)` |
| `GPU_OP_CREATE_FBO_DEPTH = 37` | u32 id, u32 texId, u32 w, u32 h | FBO with the colour texture + a **`DEPTH_COMPONENT24`** renderbuffer (`DEPTH_ATTACHMENT`) |
| `GPU_OP_DEPTH_MASK = 38` | u8 on/off | `gl.depthMask(on)` — keep depth testing while stopping depth writes (sprites, cross-fades, lantern glass) |
| `GPU_OP_CREATE_TEXTURE_IMAGE = 39` | u32 id, blob, u8 repeat | texture from WebP/PNG/JPEG bytes: the browser decodes with `createImageBitmap(blob, {premultiplyAlpha:"none", colorSpaceConversion:"none", imageOrientation:"none"})` (no flip, alpha not premultiplied), uploads the ImageBitmap, sets `LINEAR_MIPMAP_LINEAR` + `generateMipmap`; async decode counted by `__bw_caps.gpu.pending()` so a page can wait before its first frame; replayed from `st.initLog` on context restore |
| `CONTEXT_OPTS` | — | `{ antialias: true, depth: true, premultipliedAlpha: true }` (was `antialias:false, depth:false`) |
| `gpuPending()` | — | exported helper (also `__bw_caps.gpu.pending()`): number of image textures still decoding |
| context-loss recovery | — | creation ops (programs, buffers, index buffers, RGBA textures, FBOs) are recorded in `st.initLog` (copied bytes); `webglcontextrestored` calls `replayInit(st)` to rebuild them, adds/removes the `bw-gpu-lost` class on the canvas (`webglcontextlost` adds it, so CSS shows the still image) |

**One depth format everywhere: `DEPTH_COMPONENT24`.** The default framebuffer gets a 24-bit depth
attachment from the context (opts `depth: true`) and every depth renderbuffer created by
`CREATE_FBO_DEPTH` is `DEPTH_COMPONENT24`; there is no `DEPTH_COMPONENT16` path in the shipped
source. (The first draft of this patch used 16-bit renderbuffers and a 16-bit note in the docs; the
served JS had already moved to 24-bit. This folder is regenerated from the 24-bit sources so the
patch, the docs and the served file agree.)

New `GpuBuf` methods in `gpu.blood`: `depth_test(on)`, `depth_mask(on)`, `clear_depth(d)`,
`create_index_buffer(id, bytes, dynamic)`, `draw_elements(mode, index_id, count, wide, offset)`,
`create_fbo_depth(id, tex_id, w, h)`, `create_texture_image(id, bytes, repeat)`.
Existing behaviour and op numbers 1..32 are untouched; the patched JS mirrors the `.blood` file
byte-for-byte like the upstream pair does.

## Why these and not more

- Depth is the blocker the brief names: without it, objects passing behind/in front of a textured
  relief need painter-order tricks that break as soon as geometry interpenetrates. A depth buffer on
  the default context + on the offscreen FBOs fixes occlusion for any ordering.
- Index buffers cut vertex memory and are the natural primitive the upstream runner lacked
  (`drawArrays` only).
- `antialias:true` is the cheapest edge smoothing (MSAA) and only touches the context options.
- Context-loss replay lives inside the runner because the WASM island has no channel to learn that
  the GL context was lost (blood-web passes no `onContextEvent` callback to `applyGpu`); recording
  creation ops in the JS runner makes recovery self-healing with no protocol change.
- Known limits of the patch: only creation ops are replayed (a later `update_buffer` /
  `update_texture_rgba` is not re-applied after a restore); MSAA applies to the default framebuffer,
  not to the FBO sprite/blur targets (they are intentionally soft); the init log keeps copies of
  created bytes (about 7 MB here: 2 MB mesh pack + 1 MB textures), for context-loss replay.

## Upstream licence notice (kept in `blood-gpu.patched.js` / `dist/assets/blood-gpu.js`)

```
MIT License

Copyright (c) 2026 Anomaly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
