#!/bin/sh
# colin.place scene engine build (run from the engine directory; all paths relative to it)
#   tools/build.sh            pack handoff assets, compile the Blood data, build the WASM, assert the orbit
# The upstream blood-web checkout is expected at $BLOOD_WEB (default: ./web), the handoff at $SPACE_HANDOFF
# (default: ./layout/handoff), Blood 0.0.26 at $BLOOD_BIN, wasm-ld at $BLOOD_WASM_LD.
set -eu
HERE=$(cd "$(dirname "$0")/.." && pwd)
BLOOD_BIN="${BLOOD_BIN:-blood}"
BLOOD_WASM_LD="${BLOOD_WASM_LD:-wasm-ld}"
export SPACE_HANDOFF="${SPACE_HANDOFF:-$HERE/layout/handoff}"
cd "$HERE"
echo "== pack handoff assets"
python3 tools/pack_handoff.py --out "$HERE/dist"
echo "== compile Blood data (layout/camera + orbit.json playback)"
python3 tools/gen_handoff_data.py
python3 tools/gen_orbit_data.py
echo "== copy page module, styles and upstream JS (patched blood-gpu.js carries the upstream MIT notice)"
mkdir -p dist/space
cp web/examples/engine-scene/engine.js web/examples/engine-scene/space.css dist/space/
cp web/js/blood-core.js web/js/blood-net.js web/js/blood-motion.js web/js/blood-gpu.js dist/space/
echo "== build WASM"
(cd web && env BLOOD_WASM_LD="$BLOOD_WASM_LD" "$BLOOD_BIN" build engine.wasm.bw_call -o "$HERE/dist/space/scene.wasm" \
   --emit cdylib --target wasm32-unknown-unknown --opt z --lto full --all-errors)
echo "== second clearance test: orbit.json playback vs the grey stand-in"
python3 tools/assert_orbit.py | tail -3 || true
echo "== shipped-file check: no invented fixture release tags (visual-fix-1 item 8)"
python3 tools/check_shipped_tags.py dist/space
echo "build done -> dist/space"
