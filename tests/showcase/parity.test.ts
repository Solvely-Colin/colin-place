// Parity test: the TypeScript showcase rules must give identical project data
// to the Blood reader at showcase-feed af08fd0 for every fixture scenario
// (synthetic and real). The recorded outputs come from running that Blood
// binary over the committed fixtures at fixed --now values.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildShowcase,
  type BuildOutcome,
  type RawBundle,
  type Showcase,
} from "../../app/lib/showcaseRules";
import { SHOWCASE_ALLOWLIST_TSV } from "../../app/lib/showcaseSnapshot";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures");
const RECORDED = path.join(HERE, "recorded", "parity.json");

interface RawFileSpec {
  target: string;
  source: string;
}

interface Scenario {
  name: string;
  now: string;
  allowlist: string;
  raw: { base: boolean; override: string | null; files: RawFileSpec[] };
  prev:
    | { kind: "none" }
    | { kind: "file"; path: string }
    | { kind: "scenario"; name: string };
  outcome:
    | { ok: true; excluded: { id: string; reason: string }[]; showcase: Showcase }
    | { ok: false; reason: string; failed_repo: string | null };
}

interface Recorded {
  blood_reader_commit: string;
  scenarios: Scenario[];
}

function readText(file: string): string {
  return fs.readFileSync(file, "utf-8");
}

function walk(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out.sort();
}

function collectRawFiles(scenario: Scenario): Map<string, string> {
  const files = new Map<string, string>();
  if (scenario.raw.base) {
    const baseRaw = path.join(FIXTURES, "base", "raw");
    for (const name of fs.readdirSync(baseRaw)) {
      files.set(name, readText(path.join(baseRaw, name)));
    }
  }
  if (scenario.raw.override !== null) {
    const ovDir = path.join(FIXTURES, "overrides", scenario.raw.override);
    for (const rel of walk(ovDir)) {
      if (!rel.endsWith(".json")) continue;
      const parts = rel.split("/");
      if (parts[0] === "raw") parts.shift();
      files.set(parts.join("/"), readText(path.join(ovDir, rel)));
    }
  }
  for (const spec of scenario.raw.files) {
    files.set(spec.target, readText(path.join(FIXTURES, spec.source)));
  }
  return files;
}

function toRawBundle(files: Map<string, string>): RawBundle {
  const raw: RawBundle = { repos: {}, releases: {}, excluded: {}, errors: {} };
  for (const [name, text] of files) {
    if (name.endsWith(".repo.json")) {
      raw.repos[name.slice(0, -".repo.json".length)] = text;
    } else if (name.endsWith(".releases.json")) {
      raw.releases[name.slice(0, -".releases.json".length)] = text;
    } else if (name.endsWith(".excluded")) {
      raw.excluded[name.slice(0, -".excluded".length)] = text.trim();
    } else if (name.endsWith(".fetch-error")) {
      raw.errors[name.slice(0, -".fetch-error".length)] = text.trim();
    }
  }
  return raw;
}

function evaluateScenario(
  scenario: Scenario,
  previousOutputs: Map<string, Showcase>
): BuildOutcome {
  const allowText = readText(path.join(FIXTURES, scenario.allowlist));
  const raw = toRawBundle(collectRawFiles(scenario));
  let prevValue: unknown = null;
  if (scenario.prev.kind === "file") {
    prevValue = JSON.parse(readText(path.join(FIXTURES, scenario.prev.path)));
  } else if (scenario.prev.kind === "scenario") {
    const prior = previousOutputs.get(scenario.prev.name);
    assert.ok(prior, `missing previous output for scenario ${scenario.prev.name}`);
    prevValue = JSON.parse(JSON.stringify(prior));
  }
  return buildShowcase(allowText, raw, prevValue, scenario.now);
}

const recorded = JSON.parse(readText(RECORDED)) as Recorded;
const computed = new Map<string, BuildOutcome>();
const priorShowcases = new Map<string, Showcase>();
for (const scenario of recorded.scenarios) {
  const outcome = evaluateScenario(scenario, priorShowcases);
  computed.set(scenario.name, outcome);
  if (outcome.ok) priorShowcases.set(scenario.name, outcome.showcase);
}

test("recorded parity provenance is the Blood reader at af08fd0", () => {
  assert.equal(recorded.blood_reader_commit, "af08fd0");
  assert.ok(recorded.scenarios.length >= 30);
});

for (const scenario of recorded.scenarios) {
  test(`Blood parity: ${scenario.name}`, () => {
    const got = computed.get(scenario.name);
    assert.ok(got, "scenario did not run");
    if (scenario.outcome.ok) {
      assert.equal(got.ok, true, got.ok ? "" : `unexpected failure: ${got.reason}`);
      if (!got.ok) return;
      assert.deepStrictEqual(got.excluded, scenario.outcome.excluded);
      assert.deepStrictEqual(got.showcase, scenario.outcome.showcase);
    } else {
      assert.equal(got.ok, false, "expected failure but got success");
      if (got.ok) return;
      assert.equal(got.reason, scenario.outcome.reason);
      assert.equal(got.failed_repo, scenario.outcome.failed_repo);
    }
  });
}

const COMMITTED_OUTPUTS: Record<string, string> = {
  "release-swap-before": "before.json",
  "release-swap-after": "after.json",
  "real-before": "real/real-before.json",
  "real-after": "real/real-after.json",
  "real-repeat": "real/real-after.json",
};

test("computed outputs match the committed before/after and real fixture files", () => {
  for (const [name, file] of Object.entries(COMMITTED_OUTPUTS)) {
    const outcome = computed.get(name);
    assert.ok(outcome && outcome.ok, `${name} did not succeed`);
    if (!outcome || !outcome.ok) continue;
    const committed = JSON.parse(readText(path.join(FIXTURES, file))) as Showcase;
    assert.deepStrictEqual(outcome.showcase, committed, `${name} != ${file}`);
  }
});

test("every fixture directory and file is exercised by a parity scenario", () => {
  const overridesDir = path.join(FIXTURES, "overrides");
  const overrideDirs = fs
    .readdirSync(overridesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const usedOverrides = new Set(
    recorded.scenarios
      .map((s) => s.raw.override)
      .filter((o): o is string => o !== null)
  );
  for (const dir of overrideDirs) {
    assert.ok(usedOverrides.has(dir), `override fixture not covered: ${dir}`);
  }

  const usedSources = new Set(
    recorded.scenarios.flatMap((s) => s.raw.files.map((f) => f.source))
  );
  const realFiles = walk(path.join(FIXTURES, "real"))
    .filter((rel) => rel.endsWith(".json"))
    .map((rel) => `real/${rel}`)
    .filter((rel) => !rel.endsWith("/real-before.json") && !rel.endsWith("/real-after.json"));
  for (const rel of realFiles) {
    assert.ok(usedSources.has(rel), `real raw fixture not covered: ${rel}`);
  }

  const usedPaths = new Set<string>();
  for (const s of recorded.scenarios) {
    usedPaths.add(s.allowlist);
    if (s.prev.kind === "file") usedPaths.add(s.prev.path);
  }
  for (const rel of walk(path.join(FIXTURES, "extra"))) {
    assert.ok(usedPaths.has(`extra/${rel}`), `extra fixture not covered: ${rel}`);
  }

  assert.ok(
    recorded.scenarios.some((s) => s.raw.base),
    "base raw fixtures must be covered"
  );
  assert.ok(
    recorded.scenarios.some((s) => s.allowlist === "base/allowlist.tsv"),
    "base allowlist must be covered"
  );
  assert.ok(
    recorded.scenarios.some((s) => s.prev.kind === "file" && s.prev.path === "base/prev.json"),
    "base previous snapshot must be covered"
  );
});

test("production allowlist matches the fixture base allowlist", () => {
  assert.equal(
    SHOWCASE_ALLOWLIST_TSV,
    readText(path.join(FIXTURES, "base", "allowlist.tsv"))
  );
});
