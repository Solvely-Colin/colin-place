import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classify } from "../public/space/engine.js";

test("the served controller matches the source", () => {
  assert.deepEqual(readFileSync("public/space/engine.js"),
    readFileSync("blood/web/examples/engine-scene/engine.js"));
});

test("both horizontal directions advance only once", () => {
  for (const dx of [36, 120, 600]) {
    assert.equal(classify(-dx, 4, dx + 1), "next");
    assert.equal(classify(dx, -4, dx + 1), "prev");
  }
});

test("slop, vertical movement, diagonals and retraced drags cannot open details", () => {
  assert.equal(classify(0, 8, 8), "tap");
  for (const args of [[0,0,40], [0,9,9], [35,0,35], [54,40,68], [-65,110,130]]) {
    assert.equal(classify(...args), "cancel");
  }
});
