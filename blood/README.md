# The opening scene

The home page opens with eight projects that circle a portrait of Colin as you
swipe, drag, or use the arrow controls. This folder holds the source of that scene. The page loads the built
files from `public/space/`.

## What is Blood and what is not

| Part | Language | Where |
| --- | --- | --- |
| Drawing, the orbit path, depth, names, project details, the five-minute release check, the reaction to a new release | Blood 0.0.26, compiled to WebAssembly | `web/examples/engine-scene/*.blood`, built to `public/space/scene.wasm` |
| Loading the WebAssembly, gesture input, orbit timing and size, focus, browser history | JavaScript | `web/examples/engine-scene/engine.js` |
| WebGL and DOM bridge | JavaScript from blood-web, one file patched | `web/js/`, `patch/` |
| The page around it: still picture, project list, Skip and Motion buttons | TypeScript and React | `app/components/space/` |
| The three-second BloodDrop clip in its details panel | Blood 0.0.23, a Bloodshot film, rendered ahead of time | `clip/blooddrop_release.blood`, encoded to `public/space/clip-blooddrop.mp4` |
| Reading releases from GitHub, `/api/showcase` | TypeScript | `app/lib/showcase*.ts` |

The release reader was first written in Blood. The TypeScript version is tested
against that version's recorded answers (`tests/showcase/parity.test.ts`).

## The three tools

- **blood-web** draws the live scene in the browser.
- **Baku** prepared the BloodDrop model for the clip. It did not make the other
  seven projects or the models in the scene.
- **Bloodshot** rendered the clip. It is not used in the live scene.

Bloodshot brings its own compiler, Blood 0.0.23. The scene is built with 0.0.26.
The two are kept apart.

## How the pictures were made

- **Projects:** eight models built in Blender for this page, with the studio
  light baked into their textures. The browser draws them as meshes when sharp
  and as pre-rendered soft pictures when out of focus. The light does not change
  as they move.
- **Portrait:** a photo-based 2.5D relief: Colin's photo on a shallow mesh. It is
  not a 3D model of a head, and it does not move or change expression.
- **BloodDrop clip:** Baku 0.7.5 took the BloodDrop model from the scene, split it
  into body, parcel, arms and legs, gave the parts plain materials and exported
  one GLB (`clip/blooddrop_parts.js`). Bloodshot 0.1.1 path-traced the film from
  that GLB (`clip/blooddrop_release.blood`). FFmpeg encoded it and its poster. It
  is an ordinary video file: the browser plays it and renders nothing.
- **Still picture:** a Blender render of the same arrangement. Visitors without
  JavaScript or WebGL, or with reduced motion or Motion off, get this one.

The Blender files, the original photo and the model files the packer reads are
not in this repository, so the scene cannot be rebuilt completely from here. The
code, layout and path can be read and changed; the packed results are in
`public/space/`.

## Building

`tools/build.sh` packs the models, turns `layout/handoff/orbit.json` into Blood
data, compiles the WebAssembly, checks that nothing collides along the path and
checks the output for test-only releases. It needs Blood 0.0.26, `wasm-ld`,
Python 3 with Pillow and numpy, and the model folder in `SPACE_HANDOFF`.

`MANIFEST.sha256` lists every file in `public/space/` with its SHA-256.
`npm run build` stops if a file differs. After replacing files, from the
repository root:

```sh
find public/space -type f ! -name .DS_Store | sort | xargs shasum -a 256 > blood/MANIFEST.sha256
```

The clip is not part of `tools/build.sh`. In a Bloodshot 0.1.1 checkout, put the
exported GLB at `target/clip/blooddrop-parts.glb` and the film in
`src/examples/studies/`, then run `./scripts/bloodshot build blooddrop_release`.
`./target/blooddrop_release --stills DIR --at f0,f1,...` writes the 90 frames, and
FFmpeg turns them into the H.264 file. The poster is its last frame.

## Licences

blood-web is by Anomaly, MIT, version `84b98590`: see `LICENSE`. That covers
`web/pkg/`, `web/js/` and the files in `patch/`. `patch/PATCH.md` lists what was
changed. The font is Gabarito, SIL Open Font License, loaded with `next/font`. Bloodshot is by Anomaly, MIT; only our own film is here,
none of its code. Baku is a tool that was run and is not included.
