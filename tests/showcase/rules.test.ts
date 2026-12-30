// Contract tests for the pure showcase rules, mirroring the Blood unit tests:
// allowlist validation, timestamp/URL rules, release selection and tie-breaks,
// fixed look, rollback, exclusions/outage guard and previous-snapshot checks.

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildShowcase,
  encodeTag,
  parseAllowlist,
  parseUtcNs,
  selectRelease,
  validatePrev,
  validateReleaseUrl,
  type BuildOutcome,
  type GhRelease,
  type Project,
  type RawBundle,
  type Showcase,
} from "../../app/lib/showcaseRules";
import {
  SHOWCASE_ALLOWLIST_TSV,
  SHOWCASE_SNAPSHOT,
} from "../../app/lib/showcaseSnapshot";

const ALLOW = [
  "# fixture allowlist",
  "alpha\tAlpha\tOwner/alpha\tcreator\tAlpha tagline\texperimental\thttps://alpha.example\t0\tfixture source",
  "beta\tBeta\tOwner/beta\tcreator\tBeta tagline\tunreleased\t-\t1\tfixture source",
  "gamma\tGamma\tOwner/gamma\tmaintainer\tGamma tagline\tongoing\thttps://gamma.example\t2\tfixture source",
  "",
].join("\n");

function repoMeta(repo: string, full: string, privateFlag = false, archived = false): string {
  return JSON.stringify({
    full_name: full,
    private: privateFlag,
    archived,
    html_url: `https://github.com/${repo}`,
  });
}

function repoOk(repo: string): string {
  return repoMeta(repo, repo);
}

function relObj(
  id: number,
  tag: string,
  published: string | null,
  opts: { prerelease?: boolean; draft?: boolean; name?: string | null; repo?: string } = {}
): GhRelease {
  const repo = opts.repo ?? "Owner/alpha";
  return {
    id,
    tag_name: tag,
    name: opts.name === undefined ? tag : opts.name,
    draft: opts.draft ?? false,
    prerelease: opts.prerelease ?? false,
    published_at: published,
    html_url: `https://github.com/${repo}/releases/tag/${encodeTag(tag)}`,
  };
}

function relJson(rel: GhRelease): string {
  return JSON.stringify(rel);
}

function baseRaw(): RawBundle {
  return {
    repos: {
      alpha: repoOk("Owner/alpha"),
      beta: repoOk("Owner/beta"),
      gamma: repoOk("Owner/gamma"),
    },
    releases: {
      alpha: `[${relJson(relObj(101, "v1.0.0", "2026-12-10T12:00:00Z"))}]`,
      beta: "[]",
    },
    excluded: {},
    errors: {},
  };
}

function build(
  raw: RawBundle,
  prev: Showcase | null,
  now = "2026-12-29T12:00:00Z",
  allow = ALLOW
): BuildOutcome {
  return buildShowcase(allow, raw, prev, now);
}

function outcomeOrFail(o: BuildOutcome): Extract<BuildOutcome, { ok: true }> {
  assert.equal(o.ok, true, o.ok ? "" : o.reason);
  return o as Extract<BuildOutcome, { ok: true }>;
}

function failureOf(o: BuildOutcome): Extract<BuildOutcome, { ok: false }> {
  assert.equal(o.ok, false, "expected failure");
  return o as Extract<BuildOutcome, { ok: false }>;
}

function project(doc: Showcase, id: string): Project {
  const p = doc.projects.find((x) => x.id === id);
  assert.ok(p, `missing project ${id}`);
  return p;
}

test("allowlist validation rejects bad rows with stable messages", () => {
  assert.throws(() => parseAllowlist(""), /allowlist has no entries/);
  assert.throws(() => parseAllowlist(`${ALLOW}bad\tline\n`), /expected 9/);
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}alpha\tDup\tOwner/dup\tcreator\tTag\texperimental\t-\t3\tsrc\n`
      ),
    /duplicate id/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}delta\tDelta\tOwner/alpha\tcreator\tTag\texperimental\t-\t3\tsrc\n`
      ),
    /duplicate repo/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}delta\tDelta\tOwner/delta\tcreator\tTag\texperimental\t-\t0\tsrc\n`
      ),
    /duplicate slot/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}delta\tDelta\tOwner/delta\tcreator\tTag\texperimental\t-\txx\tsrc\n`
      ),
    /slot must be a whole number/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}delta\tDelta\tOwner/delta\tcreator\tTag\texperimental\t-\t99999999999999999999\tsrc\n`
      ),
    /slot is too large/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}delta\tDelta\tOwner/delta\tcreator\tTag\texperimental\thttp://x\t3\tsrc\n`
      ),
    /home_url must be https/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}delta\tDelta\tOwner/delta\tother\tTag\texperimental\t-\t3\tsrc\n`
      ),
    /kind must be creator or maintainer/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}delta\tDelta\tOwner/delta\tcreator\tTag\tshipped\t-\t3\tsrc\n`
      ),
    /invalid status/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}Bad ID\tBad\tOwner/bad\tcreator\tTag\texperimental\t-\t3\tsrc\n`
      ),
    /id must use a-z, 0-9, '-' or '_'/
  );
  assert.throws(
    () =>
      parseAllowlist(
        `${ALLOW}delta\tDelta\tnope\tcreator\tTag\texperimental\t-\t3\tsrc\n`
      ),
    /repo must be owner\/name/
  );
});

test("timestamps require valid UTC ISO-8601 ending in Z", () => {
  assert.equal(parseUtcNs("2026-12-29T12:00:00Z", "now"), BigInt("1798545600000000000"));
  assert.equal(
    parseUtcNs("2026-12-29T12:00:00.5Z", "now"),
    BigInt("1798545600500000000")
  );
  assert.throws(() => parseUtcNs("2026-12-29T12:00:00+00:00", "now"), /ending in Z/);
  assert.throws(() => parseUtcNs("2026-12-29 12:00:00Z", "now"), /not a valid ISO-8601/);
  assert.throws(() => parseUtcNs("2026-02-30T12:00:00Z", "now"), /not a valid ISO-8601/);
  assert.throws(() => parseUtcNs("2026-12-29T24:00:00Z", "now"), /not a valid ISO-8601/);
  assert.ok(parseUtcNs("2028-02-29T12:00:00Z", "now") > BigInt(0));
});

test("release URLs must equal the exact encoded tag path", () => {
  const prefix = "https://github.com/Owner/alpha/releases/tag/";
  assert.equal(encodeTag("v1.0+build 2"), "v1.0%2Bbuild%202");
  validateReleaseUrl("Owner/alpha", "v1.0.0", `${prefix}v1.0.0`);
  validateReleaseUrl("Owner/alpha", "v1.0+build 2", `${prefix}v1.0%2Bbuild%202`);
  for (const bad of [
    `${prefix}../evil`,
    `${prefix}v1.0.0/extra`,
    `${prefix}v1.0.0?x=1`,
    `${prefix}v1.0.0#frag`,
    `${prefix}%2e%2e/evil`,
  ]) {
    assert.throws(() => validateReleaseUrl("Owner/alpha", "v1.0.0", bad), /URL mismatch/);
  }
  assert.throws(() => encodeTag(".."), /invalid release tag/);
  assert.throws(() => encodeTag("v1/extra"), /invalid release tag/);
  assert.throws(
    () => validateReleaseUrl("Owner/alpha", "v1/extra", `${prefix}v1%2Fextra`),
    /invalid release tag/
  );
});

test("release selection orders by published_at, skips drafts/future, keeps stable status", () => {
  const now = parseUtcNs("2026-12-29T12:00:00Z", "now");
  const dup = relObj(101, "v1.0.0", "2026-12-10T12:00:00Z", { name: null });
  const sel = selectRelease(
    [
      dup,
      dup,
      relObj(102, "v2.0.0", "2026-12-20T12:00:00Z", { name: "newest" }),
      relObj(103, "v3.0.0", "2026-12-28T12:00:00Z", { draft: true }),
      relObj(109, "v9.0.0", "2027-01-01T00:00:00Z", { name: "future" }),
    ],
    "Owner/alpha",
    now,
    "alpha"
  );
  assert.equal(sel.hasStable, true);
  assert.equal(sel.chosen?.id, 102);
  assert.equal(sel.chosen?.name, "newest");

  // Tie on published_at: smaller tag, then smaller numeric id.
  const tied = selectRelease(
    [
      relObj(202, "vB", "2026-12-20T12:00:00Z"),
      relObj(201, "vA", "2026-12-20T12:00:00Z"),
    ],
    "Owner/alpha",
    now,
    "alpha"
  );
  assert.equal(tied.chosen?.tag, "vA");
  assert.equal(tied.chosen?.id, 201);

  // Newer prerelease is chosen, but a stable release still makes status released.
  const pre = selectRelease(
    [
      relObj(301, "v1.0.0", "2026-12-01T12:00:00Z"),
      relObj(302, "v1.1.0-rc.1", "2026-12-28T12:00:00Z", { prerelease: true }),
    ],
    "Owner/alpha",
    now,
    "alpha"
  );
  assert.equal(pre.hasStable, true);
  assert.equal(pre.chosen?.id, 302);
  assert.equal(pre.chosen?.prerelease, true);

  const futureOnly = selectRelease(
    [relObj(999, "v9", "2027-01-01T00:00:00Z")],
    "Owner/alpha",
    now,
    "alpha"
  );
  assert.equal(futureOnly.chosen, null);
  assert.equal(futureOnly.hasStable, false);

  assert.throws(
    () => selectRelease([relObj(0, "v0", "2026-12-20T12:00:00Z")], "Owner/alpha", now, "alpha"),
    /invalid id 0/
  );
  assert.throws(
    () => selectRelease([relObj(1, "v1", null)], "Owner/alpha", now, "alpha"),
    /has no published_at/
  );
  // Exact duplicates collapse; conflicting same-id records fail in either order.
  const a = relObj(500, "vA", "2026-12-20T12:00:00Z", { name: "one" });
  const b = relObj(500, "vA", "2026-12-20T12:00:00Z", { name: "two" });
  assert.throws(
    () => selectRelease([a, b], "Owner/alpha", now, "alpha"),
    /conflicting duplicate release id 500/
  );
  assert.throws(
    () => selectRelease([b, a], "Owner/alpha", now, "alpha"),
    /conflicting duplicate release id 500/
  );
});

test("new release changes only release/previous_tag/highlight; repeat and retag rules hold", () => {
  const first = outcomeOrFail(build(baseRaw(), null));
  const a1 = project(first.showcase, "alpha");
  assert.equal(a1.status, "released");
  assert.equal(a1.release?.id, 101);
  assert.equal(a1.highlight, "recent");
  assert.equal(a1.previous_tag, null);

  const raw2 = baseRaw();
  raw2.releases.alpha = `[${relJson(
    relObj(102, "v1.1.0-rc.1", "2026-12-28T12:00:00Z", { prerelease: true })
  )},${relJson(relObj(101, "v1.0.0", "2026-12-10T12:00:00Z"))}]`;
  const second = outcomeOrFail(build(raw2, first.showcase));
  const a2 = project(second.showcase, "alpha");
  assert.equal(a2.release?.id, 102);
  assert.equal(a2.release?.prerelease, true);
  assert.equal(a2.previous_tag, "v1.0.0");
  assert.equal(a2.highlight, "new");
  for (const key of [
    "id",
    "name",
    "repo",
    "kind",
    "archived",
    "tagline",
    "status",
    "source_url",
    "home_url",
    "slot",
  ] as const) {
    assert.deepStrictEqual(a2[key], a1[key], `changed outside allowed set: ${key}`);
  }
  assert.deepStrictEqual(a2.orbit, a1.orbit);
  assert.equal(a2.orbit.scale, 1.0);
  assert.deepStrictEqual(
    project(second.showcase, "beta"),
    project(first.showcase, "beta")
  );
  assert.equal(project(second.showcase, "gamma").release, null);
  assert.equal(project(second.showcase, "gamma").status, "ongoing");

  const third = outcomeOrFail(build(raw2, second.showcase));
  assert.deepStrictEqual(third.showcase, second.showcase);
  assert.equal(project(third.showcase, "alpha").previous_tag, "v1.0.0");

  // Same tag with a new numeric id is a new release.
  const raw3 = baseRaw();
  raw3.releases.alpha = `[${relJson(
    relObj(555, "v1.0.0", "2026-12-20T12:00:00Z", { name: "re-tagged" })
  )}]`;
  const sameTag = outcomeOrFail(build(raw3, first.showcase));
  const st = project(sameTag.showcase, "alpha");
  assert.equal(st.release?.id, 555);
  assert.equal(st.previous_tag, "v1.0.0");
});

test("archived stays; one private/renamed exclusion is recorded; two or none fail", () => {
  const first = outcomeOrFail(build(baseRaw(), null));

  const archivedRaw = baseRaw();
  archivedRaw.repos.alpha = repoMeta("Owner/alpha", "Owner/alpha", false, true);
  const archived = outcomeOrFail(build(archivedRaw, first.showcase));
  assert.equal(project(archived.showcase, "alpha").archived, true);
  assert.deepStrictEqual(archived.excluded, []);

  const privateRaw = baseRaw();
  privateRaw.repos.alpha = repoMeta("Owner/alpha", "Owner/alpha", true);
  const priv = outcomeOrFail(build(privateRaw, first.showcase));
  assert.equal(priv.showcase.projects.length, 2);
  assert.deepStrictEqual(priv.excluded, [{ id: "alpha", reason: "private repo" }]);

  const renamedRaw = baseRaw();
  renamedRaw.repos.beta = repoMeta("Owner/beta", "Someone/else");
  const ren = outcomeOrFail(build(renamedRaw, first.showcase));
  assert.equal(ren.showcase.projects.length, 2);
  assert.equal(ren.excluded[0]?.id, "beta");
  assert.ok(ren.excluded[0]?.reason.includes("renamed"));

  const twoRaw = baseRaw();
  twoRaw.repos.alpha = repoMeta("Owner/alpha", "Owner/alpha", true);
  twoRaw.repos.beta = repoMeta("Owner/beta", "Someone/else");
  assert.match(failureOf(build(twoRaw, first.showcase)).reason, /outage guard/);

  const oneAllow =
    "alpha\tAlpha\tOwner/alpha\tcreator\tAlpha tagline\texperimental\thttps://alpha.example\t0\tsrc\n";
  const onlyPrivate: RawBundle = {
    repos: { alpha: repoMeta("Owner/alpha", "Owner/alpha", true) },
    releases: {},
    excluded: {},
    errors: {},
  };
  assert.match(
    failureOf(build(onlyPrivate, null, "2026-12-29T12:00:00Z", oneAllow)).reason,
    /no projects/
  );
});

test("no rollback unless the old release id is gone from the listing", () => {
  const base = outcomeOrFail(build(baseRaw(), null));
  const newerRaw = baseRaw();
  newerRaw.releases.alpha = `[${relJson(
    relObj(200, "v2.0.0", "2026-12-20T12:00:00Z")
  )},${relJson(relObj(101, "v1.0.0", "2026-12-10T12:00:00Z"))}]`;
  const newer = outcomeOrFail(build(newerRaw, base.showcase));
  assert.equal(project(newer.showcase, "alpha").release?.id, 200);

  // Old id 200 absent from the newer listing -> rollback to 101 is allowed.
  const allowed = outcomeOrFail(build(baseRaw(), newer.showcase));
  const ab = project(allowed.showcase, "alpha");
  assert.equal(ab.release?.id, 101);
  assert.equal(ab.previous_tag, "v2.0.0");

  // Old id 200 still present as a draft -> rollback refused.
  const draftOldRaw = baseRaw();
  draftOldRaw.releases.alpha = `[${relJson(
    relObj(200, "v2.0.0", "2026-12-20T12:00:00Z", { draft: true })
  )},${relJson(relObj(101, "v1.0.0", "2026-12-10T12:00:00Z"))}]`;
  assert.match(
    failureOf(build(draftOldRaw, newer.showcase)).reason,
    /rollback refused/
  );
});

test("previous snapshot repo, URL ownership, future times and schema are validated", () => {
  const first = outcomeOrFail(build(baseRaw(), null));

  const clone = (): Showcase => JSON.parse(JSON.stringify(first.showcase)) as Showcase;

  const badRepo = clone();
  badRepo.projects[0].repo = "Other/alpha";
  badRepo.projects[0].source_url = "https://github.com/Other/alpha";
  assert.match(failureOf(build(baseRaw(), badRepo)).reason, /repo mismatch/);

  const badUrl = clone();
  if (badUrl.projects[0].release) {
    badUrl.projects[0].release.url =
      "https://github.com/Other/alpha/releases/tag/v1.0.0";
  }
  assert.match(failureOf(build(baseRaw(), badUrl)).reason, /URL mismatch/);

  const traversal = clone();
  if (traversal.projects[0].release) {
    traversal.projects[0].release.url =
      "https://github.com/Owner/alpha/releases/tag/../evil";
  }
  assert.match(failureOf(build(baseRaw(), traversal)).reason, /URL mismatch/);

  const futurePub = clone();
  if (futurePub.projects[0].release) {
    futurePub.projects[0].release.published_at = "2027-01-01T00:00:00Z";
  }
  assert.match(
    failureOf(build(baseRaw(), futurePub)).reason,
    /later than --now/
  );

  const futureRefresh = clone();
  futureRefresh.refreshed_at = "2027-01-01T00:00:00Z";
  assert.match(failureOf(build(baseRaw(), futureRefresh)).reason, /later than --now/);

  const badSchema = clone();
  badSchema.schema = 2;
  assert.match(
    failureOf(build(baseRaw(), badSchema)).reason,
    /unsupported schema 2/
  );

  const dupId = clone();
  dupId.projects[1].id = dupId.projects[0].id;
  assert.match(
    failureOf(build(baseRaw(), dupId)).reason,
    /duplicate project id/
  );

  const badPreviousTag = clone();
  badPreviousTag.projects[0].previous_tag = "bad/tag";
  assert.match(
    failureOf(build(baseRaw(), badPreviousTag)).reason,
    /previous_tag is invalid/
  );
});

test("retained slot may not collide with a new project slot", () => {
  const first = outcomeOrFail(build(baseRaw(), null));
  const allow2 = [
    "alpha\tAlpha\tOwner/alpha\tcreator\tAlpha tagline\texperimental\thttps://alpha.example\t5\tsrc",
    "beta\tBeta\tOwner/beta\tcreator\tBeta tagline\tunreleased\t-\t1\tsrc",
    "gamma\tGamma\tOwner/gamma\tmaintainer\tGamma tagline\tongoing\thttps://gamma.example\t2\tsrc",
    "delta\tDelta\tOwner/delta\tcreator\tDelta tagline\texperimental\t-\t0\tsrc",
    "",
  ].join("\n");
  assert.match(
    failureOf(build(baseRaw(), first.showcase, "2026-12-29T12:00:00Z", allow2)).reason,
    /retained slot/
  );
});

test("fetch errors are all-or-nothing; ninth project gets generic layout", () => {
  const first = outcomeOrFail(build(baseRaw(), null));

  const badRepo = baseRaw();
  badRepo.repos.alpha = "{not json";
  const err = failureOf(build(badRepo, first.showcase));
  assert.equal(err.failed_repo, "alpha");
  assert.match(err.reason, /alpha: repo metadata for alpha is malformed JSON/);

  const errorMarker = baseRaw();
  errorMarker.errors.beta = "releases page 1 HTTP 429";
  const marked = failureOf(build(errorMarker, first.showcase));
  assert.equal(marked.failed_repo, "beta");
  assert.match(marked.reason, /429/);

  const empty: RawBundle = { repos: {}, releases: {}, excluded: {}, errors: {} };
  assert.match(failureOf(build(empty, null)).reason, /missing repo metadata/);

  const ninthAllow = `${ALLOW}delta\tDelta\tOwner/delta\tcreator\tDelta tagline\texperimental\t-\t8\tsource\n`;
  const ninthRaw = baseRaw();
  ninthRaw.repos.delta = repoOk("Owner/delta");
  ninthRaw.releases.delta = "[]";
  const ninth = outcomeOrFail(
    build(ninthRaw, null, "2026-12-29T12:00:00Z", ninthAllow)
  );
  assert.equal(ninth.showcase.projects.length, 4);
  const d = project(ninth.showcase, "delta");
  assert.equal(d.slot, 8);
  assert.deepStrictEqual(d.orbit, {
    ring: 2,
    angle_deg: 16,
    height: 0.25,
    scale: 1.25,
  });
});

test("committed snapshot is schema 1 with the 8 allowlisted ids in slot order", () => {
  const entries = parseAllowlist(SHOWCASE_ALLOWLIST_TSV);
  assert.equal(entries.length, 8);
  assert.equal(SHOWCASE_SNAPSHOT.schema, 1);
  assert.equal(SHOWCASE_SNAPSHOT.stale, false);
  assert.equal(SHOWCASE_SNAPSHOT.stale_reason, null);
  assert.deepStrictEqual(
    SHOWCASE_SNAPSHOT.projects.map((p) => p.id),
    [
      "blooddrop",
      "clawdeck",
      "aidnd-blood",
      "clawos",
      "tidebroker",
      "quorum",
      "specit",
      "openclaw",
    ]
  );
  assert.deepStrictEqual(
    SHOWCASE_SNAPSHOT.projects.map((p) => p.id),
    entries.map((e) => e.id)
  );
  for (const p of SHOWCASE_SNAPSHOT.projects) {
    const e = entries.find((x) => x.id === p.id);
    assert.ok(e);
    assert.equal(p.repo, e.repo);
    assert.equal(p.name, e.name);
    assert.equal(p.kind, e.kind);
    assert.equal(p.tagline, e.tagline);
    assert.equal(p.home_url, e.home_url);
    assert.equal(p.slot, e.slot);
  }
  // The committed snapshot must itself be a valid previous snapshot at its
  // own refreshed_at time.
  validatePrev(
    SHOWCASE_SNAPSHOT,
    entries,
    parseUtcNs(SHOWCASE_SNAPSHOT.refreshed_at, "snapshot refreshed_at")
  );
});
