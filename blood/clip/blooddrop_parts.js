// blooddrop_parts.js, for Baku 0.7.5.
// Opens with the modelled BloodDrop scene already loaded (session.open), splits the character into
// parts that a film can move, gives each part plain glTF materials and exports one GLB.
// Front faces Blender -Y, which becomes glTF +Z. 1 unit in the scene becomes 10 cm.
const SCALE = 0.1;
const hero = D.objects.get('E_blooddrop');
const all = [...hero.children_recursive].filter(o => o.type === 'MESH');

const PARTS = {
  // folder, its two paper sheets, the arrow and the gloves that hold them
  parcel: ['s', 's.001', 's.002', 's.003', 's.004', 'glove', 'glove.001'],
  arm_l: ['t.004'],
  arm_r: ['t.005'],
  leg_l: ['t.006', 't.007', 't.008', 't.009', 'shoe', 'toe', 's.005'],
  leg_r: ['t.010', 't.011', 't.012', 't.013', 'shoe.001', 'toe.001', 's.006'],
};
const taken = new Set(Object.values(PARTS).flat());
PARTS.body = all.map(o => o.name).filter(n => !taken.has(n));

// The scene's materials are node graphs. glTF carries plain values, so keep their middle values.
const LOOK = {
  'Red glaze':    { rough: 0.42, coat: 0.55, coatRough: 0.20 },
  'Cream glaze':  { rough: 0.44, coat: 0.40, coatRough: 0.22 },
  'Black rubber': { rough: 0.53, coat: 0, coatRough: 0.03 },
  'Manila card':  { rough: 0.71, coat: 0, coatRough: 0.03 },
  'Paper.001':    { rough: 0.85, coat: 0, coatRough: 0.03 },
};
const plain = {};
for (const [name, k] of Object.entries(LOOK)) {
  const from = D.materials.get(name).node_tree.nodes.get('Principled BSDF');
  const m = D.materials.new(name.split('.')[0].replace(' ', ''));
  m.use_nodes = true;
  const b = m.node_tree.nodes.get('Principled BSDF');
  b.inputs.get('Base Color').default_value = [...from.inputs.get('Base Color').default_value];
  b.inputs.get('Metallic').default_value = 0;
  b.inputs.get('Roughness').default_value = k.rough;
  b.inputs.get('Coat Weight').default_value = k.coat;
  b.inputs.get('Coat Roughness').default_value = k.coatRough;
  plain[name] = m;
}

// The folder is mottled card. Draw that as a small tile and lay it flat across the folder.
const N = 256, seed = (x, y, k) => { const s = Math.sin(x * 127.1 + y * 311.7 + k * 74.7) * 43758.5453; return s - Math.floor(s); };
const soft = t => t * t * (3 - 2 * t);
function noise(u, v, cells, k) {
  const x = u * cells, y = v * cells, i = Math.floor(x), j = Math.floor(y), a = soft(x - i), b = soft(y - j);
  const at = (p, q) => seed(p % cells, q % cells, k);
  return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
}
const toSrgb = c => c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
const card = plain['Manila card'].node_tree, cardBsdf = card.nodes.get('Principled BSDF');
const cardColour = [...cardBsdf.inputs.get('Base Color').default_value];
const px = [];
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  let n = 0, w = 0;
  for (let o = 0; o < 5; o++) { const g = 0.7 ** o; n += g * noise(x / N, y / N, 5 * 2 ** o, o); w += g; }
  const t = Math.min(1, Math.max(0, (n / w - 0.38) / 0.24)), shade = 0.80 + 0.28 * t;
  for (let c = 0; c < 3; c++) px.push(toSrgb(Math.min(1, cardColour[c] * shade)));
  px.push(1);
}
const tile = D.images.new('card', N, N);
tile.pixels = px;
tile.pack();
const tex = card.nodes.new('ShaderNodeTexImage');
tex.image = tile;
card.links.new(tex.outputs.get('Color'), cardBsdf.inputs.get('Base Color'));

// Shared origin: the middle of the whole character.
const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
for (const o of all) for (const v of o.data.vertices) {
  const p = Matrix(o.matrix_world).matmul(v.co), q = [p.x, p.y, p.z];
  for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], q[i]); hi[i] = Math.max(hi[i], q[i]); }
}
const mid = lo.map((x, i) => (x + hi[i]) / 2);

const made = [], report = {};
for (const [part, names] of Object.entries(PARTS)) {
  const verts = [], faces = [], slots = [], slotOf = {}, faceSlot = [];
  for (const n of names) {
    const o = D.objects.get(n), mw = Matrix(o.matrix_world), base = verts.length;
    const mat = o.material_slots[0].material.name;
    if (!(mat in slotOf)) { slotOf[mat] = slots.length; slots.push(mat); }
    for (const v of o.data.vertices) {
      const p = mw.matmul(v.co);
      verts.push([(p.x - mid[0]) * SCALE, (p.y - mid[1]) * SCALE, (p.z - mid[2]) * SCALE]);
    }
    for (const f of o.data.polygons) { faces.push([...f.vertices].map(i => i + base)); faceSlot.push(slotOf[mat]); }
  }
  const me = D.meshes.new(part);
  me.from_pydata(verts, [], faces);
  for (const s of slots) me.materials.append(plain[s]);
  me.polygons.forEach ? me.polygons.forEach((f, i) => { f.material_index = faceSlot[i]; })
    : [...me.polygons].forEach((f, i) => { f.material_index = faceSlot[i]; });
  if (part === 'parcel') {
    const uv = me.uv_layers.new({ name: 'card' });
    [...me.loops].forEach((l, i) => { const p = verts[l.vertex_index]; uv.data[i].uv = [p[0] / 0.075 + 0.5, p[2] / 0.075 + 0.5]; });
  }
  me.shade_smooth();
  me.update();
  const ob = D.objects.new(part, me);
  C.scene.collection.objects.link(ob);
  made.push(ob.name);
  report[part] = { parts: names.length, verts: verts.length, faces: faces.length, slots };
}
const glb = await ba.export.glb({ path: 'blooddrop-parts.glb', objects: made });
return { mid, report, glb };
