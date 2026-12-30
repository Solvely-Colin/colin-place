// blood-gpu.js — dependency-free BWGL v1 WebGL2 command-buffer runner.
// Mirrors pkg/web/gpu.blood byte-for-byte. Registers window.__bw_caps.gpu.
//
// Based on anomalyco/blood-web js/blood-gpu.js (commit 84b98590). Upstream licence notice, kept:
//
//   MIT License
//
//   Copyright (c) 2026 Anomaly
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.
//
// LOCAL PATCH (see patch/PATCH.md in the engine repository): OP 33-37 depth test / clear /
// depth renderbuffer FBO 24-bit, u16/u32 index buffers + drawElements, context options
// (antialias, depth, premultipliedAlpha) and context-loss init replay.
//
// LOCAL PATCH (Colin Space depth proof, 29 Dec 2026; based on anomalyco/blood-web, MIT License,
// see LICENSE; not sent upstream): OP 33..37 add depth test/clear, a depth-attached FBO,
// 16/32-bit index buffers and drawElements; context options gain depth + antialias;
// the context-loss handler records the creation ops and replays them on restore.

const MAGIC = 0x4c475742; // "BWGL" LE
const OP_RESIZE = 1;
const OP_CREATE_PROGRAM = 2;
const OP_CREATE_FRAG_PROGRAM = 3;
const OP_USE_PROGRAM = 4;
const OP_CREATE_BUFFER = 5;
const OP_UPDATE_BUFFER = 6;
const OP_CREATE_TEXTURE_RGBA = 7;
const OP_UPDATE_TEXTURE_RGBA = 8;
const OP_CREATE_FBO = 9;
const OP_BIND_FBO = 10;
const OP_VIEWPORT = 11;
const OP_CLEAR = 12;
const OP_SET_BLEND = 13;
const OP_UNIFORM_1F = 14;
const OP_UNIFORM_2F = 15;
const OP_UNIFORM_3F = 16;
const OP_UNIFORM_4F = 17;
const OP_UNIFORM_1I = 18;
const OP_UNIFORM_MAT4 = 19;
const OP_BIND_TEXTURE = 20;
const OP_BIND_ATTRIB = 21;
const OP_DRAW_ARRAYS = 22;
const OP_DRAW_FULLSCREEN = 23;
const OP_DELETE_PROGRAM = 24;
const OP_DELETE_BUFFER = 25;
const OP_DELETE_TEXTURE = 26;
const OP_UNIFORM_1FV = 27;
const OP_UNIFORM_4FV = 28;
const OP_BIND_ATTRIB_INSTANCED = 29;
const OP_DRAW_ARRAYS_INSTANCED = 30;
const OP_CREATE_TEXTURE_3D_R8 = 31;
const OP_BIND_TEXTURE_3D = 32;
const OP_DEPTH_TEST = 33;
const OP_CLEAR_DEPTH = 34;
const OP_CREATE_INDEX_BUFFER = 35;
const OP_DRAW_ELEMENTS = 36;
const OP_CREATE_FBO_DEPTH = 37;
const OP_DEPTH_MASK = 38;
const OP_CREATE_TEXTURE_IMAGE = 39;

const BLEND_NONE = 0;
const BLEND_ALPHA = 1;
const BLEND_ADD = 2;
const BLEND_PREMUL = 3;

const MODES = [0x0004, 0x0005, 0x0000, 0x0001]; // TRIANGLES, TRIANGLE_STRIP, POINTS, LINES

const FULLSCREEN_VERT = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const td = new TextDecoder("utf-8");
const CONTEXT_OPTS = { antialias: true, depth: true, premultipliedAlpha: true }; // patched: depth + antialias
const states = new WeakMap();

function createGpuState(canvas, gl, onContextEvent) {
  const st = {
    canvas,
    gl,
    onContextEvent,
    programs: new Map(),
    buffers: new Map(),
    elems: new Map(),
    textures: new Map(),
    textures3d: new Map(),
    fbos: new Map(),
    initLog: [],
    currentProgram: null,
    currentFbo: 0,
    emptyVAO: null,
  };
  resetObjects(st);
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    canvas.classList.add("bw-gpu-lost"); // patched: CSS shows the static fallback
    st.programs.clear();
    st.buffers.clear();
    st.textures.clear();
    st.textures3d.clear();
    st.fbos.clear();
    st.currentProgram = null;
    st.currentFbo = 0;
    st.emptyVAO = null;
    st.onContextEvent?.(true);
  });
  canvas.addEventListener("webglcontextrestored", () => {
    const next = canvas.getContext("webgl2", CONTEXT_OPTS) || st.gl;
    st.gl = next;
    resetObjects(st);
    replayInit(st); // patched: rebuild programs/buffers/textures/fbos from the creation log
    canvas.classList.remove("bw-gpu-lost");
    st.onContextEvent?.(false);
  });
  return st;
}

function resetObjects(st) {
  st.programs.clear();
  st.buffers.clear();
  if (st.elems) st.elems.clear();
  st.textures.clear();
  st.textures3d.clear();
  st.fbos.clear();
  st.currentProgram = null;
  st.currentFbo = 0;
  st.emptyVAO = st.gl ? st.gl.createVertexArray() : null;
}


// ── LOCAL PATCH helpers: object creation (used by the op loop and by context-loss replay) ──

function defProgram(st, id, vert, frag) {
  const gl = st.gl;
  const old = st.programs.get(id);
  if (old) gl.deleteProgram(old.prog);
  const prog = linkProgram(gl, vert, frag);
  if (prog) {
    st.programs.set(id, { gl, prog, uniforms: new Map() });
    if (st.currentProgram === id) gl.useProgram(prog);
  } else {
    st.programs.delete(id);
    if (st.currentProgram === id) st.currentProgram = null;
  }
}

function defBuffer(st, id, dataBytes, dynamic) {
  const gl = st.gl;
  const old = st.buffers.get(id);
  if (old) gl.deleteBuffer(old.buf);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, dataBytes, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
  st.buffers.set(id, { buf, dynamic, size: dataBytes.byteLength });
}

function defIndexBuffer(st, id, dataBytes, dynamic) {
  const gl = st.gl;
  const old = st.elems.get(id);
  if (old) gl.deleteBuffer(old.buf);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, dataBytes, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
  st.elems.set(id, { buf, dynamic, size: dataBytes.byteLength });
}

function defTextureImage(st, id, bytes, repeat) {
  const gl = st.gl;
  const old = st.textures.get(id);
  if (old) gl.deleteTexture(old.tex);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  st.textures.set(id, { tex, w: 1, h: 1 });
  imgPending += 1;
  const type = /^PNG/.test(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])) ? "image/png" : "image/webp";
  const blob = new Blob([bytes], { type });
  createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none", imageOrientation: "none" }).then((bmp) => {
    const cur = st.textures.get(id);
    if (!cur || cur.tex !== tex) { bmp.close && bmp.close(); return; }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    cur.w = bmp.width; cur.h = bmp.height;
    bmp.close && bmp.close();
  }).catch((err) => { console.warn("blood-gpu: texture image decode failed", err); })
    .then(() => { imgPending = Math.max(0, imgPending - 1); });
}

function defTexture(st, id, w, h, rgba, linear, repeat) {
  const gl = st.gl;
  const old = st.textures.get(id);
  if (old) gl.deleteTexture(old.tex);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba.byteLength === 0 ? null : rgba);
  const filt = linear ? gl.LINEAR : gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
  const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  st.textures.set(id, { tex, w, h });
}

function defFbo(st, id, texId, depthW, depthH) {
  const gl = st.gl;
  const old = st.fbos.get(id);
  if (old) {
    gl.deleteFramebuffer(old.fbo);
    if (old.rbo) gl.deleteRenderbuffer(old.rbo);
  }
  const texEntry = st.textures.get(texId);
  const fbo = gl.createFramebuffer();
  const prev = st.currentFbo ? (st.fbos.get(st.currentFbo)?.fbo ?? null) : null;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  if (texEntry) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texEntry.tex, 0);
  let rbo = null;
  if (depthW > 0 && depthH > 0) {
    rbo = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rbo);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, depthW, depthH);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rbo);
  }
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    console.error("blood-gpu: framebuffer " + id + " incomplete");
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, prev);
  st.fbos.set(id, { fbo, texId, rbo });
}

function replayInit(st) {
  for (const e of st.initLog) {
    if (e.op === OP_CREATE_PROGRAM || e.op === OP_CREATE_FRAG_PROGRAM) defProgram(st, e.id, e.vert, e.frag);
    else if (e.op === OP_CREATE_BUFFER) defBuffer(st, e.id, e.bytes, e.dynamic);
    else if (e.op === OP_CREATE_INDEX_BUFFER) defIndexBuffer(st, e.id, e.bytes, e.dynamic);
    else if (e.op === OP_CREATE_TEXTURE_RGBA) defTexture(st, e.id, e.w, e.h, e.bytes, e.linear, e.repeat);
    else if (e.op === OP_CREATE_FBO) defFbo(st, e.id, e.texId, 0, 0);
    else if (e.op === OP_CREATE_FBO_DEPTH) defFbo(st, e.id, e.texId, e.w, e.h);
    else if (e.op === OP_CREATE_TEXTURE_IMAGE) defTextureImage(st, e.id, e.bytes, e.repeat);
  }
  st.currentProgram = null;
  st.currentFbo = 0;
}

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || "unknown shader compile error";
    console.error("blood-gpu: shader compile failed:\n" + log);
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function linkProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  if (!vs) return null;
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!fs) { gl.deleteShader(vs); return null; }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "unknown program link error";
    console.error("blood-gpu: program link failed:\n" + log);
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function ensureProgram(st, id) {
  const entry = st.programs.get(id);
  return entry ? entry.prog : null;
}

function uniformLoc(progEntry, name) {
  let loc = progEntry.uniforms.get(name);
  if (loc === undefined) {
    loc = progEntry.gl.getUniformLocation(progEntry.prog, name);
    progEntry.uniforms.set(name, loc);
  }
  return loc;
}

function currentEntry(st) {
  return st.currentProgram ? st.programs.get(st.currentProgram) || null : null;
}

function setBlend(gl, mode) {
  if (mode === BLEND_NONE) { gl.disable(gl.BLEND); return; }
  gl.enable(gl.BLEND);
  if (mode === BLEND_ALPHA) {
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  } else if (mode === BLEND_ADD) {
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
  } else if (mode === BLEND_PREMUL) {
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
}

let imgPending = 0;
export function gpuPending() { return imgPending; }
export function applyGpu(canvas, bytes, onContextEvent) {
  if (!canvas || !bytes) return 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 16 || dv.getUint32(0, true) !== MAGIC) {
    throw new Error("blood-gpu: bad BWGL header");
  }
  const ver = dv.getUint16(4, true);
  if (ver !== 1) throw new Error("blood-gpu: unsupported BWGL v" + ver);

  let st = states.get(canvas);
  if (st) {
    st.onContextEvent = onContextEvent;
  } else {
    const gl = canvas.getContext("webgl2", CONTEXT_OPTS);
    if (!gl) {
      if (canvas.dataset) canvas.dataset.bwGpu = "none";
      return 0;
    }
    st = createGpuState(canvas, gl, onContextEvent);
    states.set(canvas, st);
  }
  const gl = st.gl;
  if (!gl || gl.isContextLost()) return 0;

  const opsLen = dv.getUint32(8, true);
  const dataLen = dv.getUint32(12, true);
  const opsEnd = 16 + opsLen;
  if (opsEnd + dataLen > bytes.byteLength) throw new Error("blood-gpu: truncated frame");
  const data = bytes.subarray(opsEnd, opsEnd + dataLen);
  const str = (off, len) => (len === 0 ? "" : td.decode(data.subarray(off, off + len)));
  const blob = (off, len) => data.subarray(off, off + len);

  let p = 16;
  const u = () => {
    let v = 0, s = 0, b;
    do { b = bytes[p++]; v |= (b & 127) << s; s += 7; } while (b & 128);
    return v >>> 0;
  };
  const f = () => { const v = dv.getFloat32(p, true); p += 4; return v; };
  const i = () => { const v = dv.getInt32(p, true); p += 4; return v; };
  const strRef = () => { const off = u(); const len = u(); return str(off, len); };
  const blobRef = () => { const off = u(); const len = u(); return blob(off, len); };

  let count = 0;
  while (p < opsEnd) {
    const op = bytes[p++];
    if (op === OP_RESIZE) {
      const cssW = f(), cssH = f(), dpr = f();
      const w = Math.max(1, Math.round(cssW * dpr));
      const h = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      gl.viewport(0, 0, w, h);
    } else if (op === OP_CREATE_PROGRAM || op === OP_CREATE_FRAG_PROGRAM) {
      const id = u();
      const vert = op === OP_CREATE_FRAG_PROGRAM ? FULLSCREEN_VERT : strRef();
      const frag = strRef();
      defProgram(st, id, vert, frag);
      st.initLog.push({ op, id, vert, frag });
    } else if (op === OP_USE_PROGRAM) {
      const id = u();
      const entry = st.programs.get(id);
      if (entry) {
        st.currentProgram = id;
        gl.useProgram(entry.prog);
      } else {
        st.currentProgram = null;
      }
    } else if (op === OP_CREATE_BUFFER) {
      const id = u();
      const dataBytes = blobRef();
      const dynamic = bytes[p++] === 1;
      defBuffer(st, id, dataBytes, dynamic);
      st.initLog.push({ op, id, bytes: dataBytes.slice(), dynamic });
    } else if (op === OP_UPDATE_BUFFER) {
      const id = u();
      const offset = u();
      const dataBytes = blobRef();
      const entry = st.buffers.get(id);
      if (entry) {
        gl.bindBuffer(gl.ARRAY_BUFFER, entry.buf);
        gl.bufferSubData(gl.ARRAY_BUFFER, offset, dataBytes);
      }
    } else if (op === OP_CREATE_TEXTURE_RGBA) {
      const id = u(), w = u(), h = u();
      const rgba = blobRef();
      const linear = bytes[p++] === 1;
      const repeat = bytes[p++] === 1;
      defTexture(st, id, w, h, rgba, linear, repeat);
      st.initLog.push({ op, id, w, h, bytes: rgba.slice(), linear, repeat });
    } else if (op === OP_CREATE_TEXTURE_3D_R8) {
      const id = u(), w = u(), h = u(), d = u();
      const dataBytes = blobRef();
      const linear = bytes[p++] === 1;
      const old = st.textures3d.get(id);
      if (old) gl.deleteTexture(old.tex);
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      const filt = linear ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, filt);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, filt);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, w, h, d, 0, gl.RED, gl.UNSIGNED_BYTE, dataBytes.byteLength === 0 ? null : dataBytes);
      st.textures3d.set(id, { tex, w, h, d });
    } else if (op === OP_BIND_TEXTURE_3D) {
      const unit = u(), texId = u();
      const name = strRef();
      gl.activeTexture(gl.TEXTURE0 + unit);
      const entry = st.textures3d.get(texId);
      gl.bindTexture(gl.TEXTURE_3D, entry ? entry.tex : null);
      if (name) {
        const e = currentEntry(st);
        if (e) gl.uniform1i(uniformLoc(e, name), unit);
      }
    } else if (op === OP_UPDATE_TEXTURE_RGBA) {
      const id = u(), w = u(), h = u();
      const rgba = blobRef();
      const entry = st.textures.get(id);
      if (entry) {
        gl.bindTexture(gl.TEXTURE_2D, entry.tex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      }
    } else if (op === OP_CREATE_FBO) {
      const id = u(), texId = u();
      defFbo(st, id, texId, 0, 0);
      st.initLog.push({ op, id, texId });
    } else if (op === OP_BIND_FBO) {
      const id = u();
      if (id === 0) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        st.currentFbo = 0;
      } else {
        const entry = st.fbos.get(id);
        if (entry) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, entry.fbo);
          st.currentFbo = id;
        }
      }
    } else if (op === OP_VIEWPORT) {
      gl.viewport(u(), u(), u(), u());
    } else if (op === OP_CLEAR) {
      gl.clearColor(f(), f(), f(), f());
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else if (op === OP_SET_BLEND) {
      setBlend(gl, bytes[p++]);
    } else if (op === OP_UNIFORM_1F) {
      const name = strRef(); const x = f();
      const e = currentEntry(st);
      if (e) gl.uniform1f(uniformLoc(e, name), x);
    } else if (op === OP_UNIFORM_2F) {
      const name = strRef(); const x = f(), y = f();
      const e = currentEntry(st);
      if (e) gl.uniform2f(uniformLoc(e, name), x, y);
    } else if (op === OP_UNIFORM_3F) {
      const name = strRef(); const x = f(), y = f(), z = f();
      const e = currentEntry(st);
      if (e) gl.uniform3f(uniformLoc(e, name), x, y, z);
    } else if (op === OP_UNIFORM_4F) {
      const name = strRef(); const x = f(), y = f(), z = f(), w = f();
      const e = currentEntry(st);
      if (e) gl.uniform4f(uniformLoc(e, name), x, y, z, w);
    } else if (op === OP_UNIFORM_1I) {
      const name = strRef(); const v = i();
      const e = currentEntry(st);
      if (e) gl.uniform1i(uniformLoc(e, name), v);
    } else if (op === OP_UNIFORM_MAT4) {
      const name = strRef();
      const vals = new Float32Array(16);
      for (let k = 0; k < 16; k++) vals[k] = f();
      const e = currentEntry(st);
      if (e) gl.uniformMatrix4fv(uniformLoc(e, name), false, vals);
    } else if (op === OP_BIND_TEXTURE) {
      const unit = u(), texId = u();
      const name = strRef();
      gl.activeTexture(gl.TEXTURE0 + unit);
      const entry = st.textures.get(texId);
      gl.bindTexture(gl.TEXTURE_2D, entry ? entry.tex : null);
      if (name) {
        const e = currentEntry(st);
        if (e) gl.uniform1i(uniformLoc(e, name), unit);
      }
    } else if (op === OP_BIND_ATTRIB) {
      const bufId = u(), loc = u(), size = u(), stride = u(), offset = u();
      const entry = st.buffers.get(bufId);
      if (entry) {
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, entry.buf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
        gl.vertexAttribDivisor(loc, 0);
      }
    } else if (op === OP_BIND_ATTRIB_INSTANCED) {
      const bufId = u(), loc = u(), size = u(), stride = u(), offset = u(), divisor = u();
      const entry = st.buffers.get(bufId);
      if (entry) {
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, entry.buf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
        gl.vertexAttribDivisor(loc, divisor);
      }
    } else if (op === OP_DRAW_ARRAYS) {
      const mode = MODES[bytes[p++]] ?? gl.TRIANGLES;
      const first = u(), cnt = u();
      gl.bindVertexArray(null);
      gl.drawArrays(mode, first, cnt);
    } else if (op === OP_DRAW_ARRAYS_INSTANCED) {
      const mode = MODES[bytes[p++]] ?? gl.TRIANGLES;
      const first = u(), cnt = u(), instances = u();
      gl.bindVertexArray(null);
      gl.drawArraysInstanced(mode, first, cnt, instances);
    } else if (op === OP_DRAW_FULLSCREEN) {
      gl.bindVertexArray(st.emptyVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    } else if (op === OP_DELETE_PROGRAM) {
      const id = u();
      const entry = st.programs.get(id);
      if (entry) {
        if (st.currentProgram === id) { st.currentProgram = null; gl.useProgram(null); }
        gl.deleteProgram(entry.prog);
        st.programs.delete(id);
      }
    } else if (op === OP_DELETE_BUFFER) {
      const id = u();
      const entry = st.buffers.get(id);
      if (entry) { gl.deleteBuffer(entry.buf); st.buffers.delete(id); }
    } else if (op === OP_DELETE_TEXTURE) {
      const id = u();
      const entry = st.textures.get(id);
      if (entry) { gl.deleteTexture(entry.tex); st.textures.delete(id); }
      const entry3d = st.textures3d.get(id);
      if (entry3d) { gl.deleteTexture(entry3d.tex); st.textures3d.delete(id); }
    } else if (op === OP_UNIFORM_1FV) {
      const name = strRef(), n = u(), vals = new Float32Array(n);
      for (let k = 0; k < n; k++) vals[k] = f();
      const e = currentEntry(st);
      if (e) gl.uniform1fv(uniformLoc(e, name), vals);
    } else if (op === OP_UNIFORM_4FV) {
      const name = strRef(), n = u(), vals = new Float32Array(n);
      for (let k = 0; k < n; k++) vals[k] = f();
      const e = currentEntry(st);
      if (e) gl.uniform4fv(uniformLoc(e, name), vals);
    } else if (op === OP_DEPTH_TEST) {
      const on = bytes[p++] === 1;
      if (on) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); } else { gl.disable(gl.DEPTH_TEST); }
    } else if (op === OP_CREATE_TEXTURE_IMAGE) {
      const id = u(); const dataBytes = blobRef(); const repeat = bytes[p++] === 1;
      defTextureImage(st, id, dataBytes, repeat);
      st.initLog.push({ op, id, bytes: dataBytes.slice(), repeat });
    } else if (op === OP_DEPTH_MASK) {
      gl.depthMask(bytes[p++] === 1);
    } else if (op === OP_CLEAR_DEPTH) {
      const d = f();
      gl.clearDepth(d);
      gl.clear(gl.DEPTH_BUFFER_BIT);
    } else if (op === OP_CREATE_INDEX_BUFFER) {
      const id = u(); const dataBytes = blobRef(); const dynamic = bytes[p++] === 1;
      defIndexBuffer(st, id, dataBytes, dynamic);
      st.initLog.push({ op, id, bytes: dataBytes.slice(), dynamic });
    } else if (op === OP_DRAW_ELEMENTS) {
      const mode = MODES[bytes[p++]] ?? gl.TRIANGLES; const id = u(); const cnt = u(); const wide = bytes[p++] === 1; const off = u();
      const entry = st.elems.get(id);
      if (entry) {
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, entry.buf);
        gl.drawElements(mode, cnt, wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, off);
      }
    } else if (op === OP_CREATE_FBO_DEPTH) {
      const id = u(), texId = u(), w = u(), h = u();
      defFbo(st, id, texId, w, h);
      st.initLog.push({ op, id, texId, w, h });
    } else {
      throw new Error("blood-gpu: unknown BWGL op " + op);
    }
    count++;
  }
  return count;
}

if (typeof window !== "undefined") {
  window.__bw_caps = window.__bw_caps || {};
  window.__bw_caps.gpu = applyGpu;
  window.__bw_caps.gpu.pending = gpuPending;
}
