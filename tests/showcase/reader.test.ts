// Live reader tests for the slot-cached design. No network or real store:
// fake shared slot cache, fake last-good key, offline GitHub fixtures.

import test from "node:test";
import assert from "node:assert/strict";
import {
  createShowcaseReader,
  flushShowcaseWrites,
  loadFromGithub,
  SHOWCASE_STALE_REASONS,
  SLOT_MS,
  SUB_SLOT_MS,
  type ReleaseRecord,
  type ShowcaseStaleReason,
  type SlotLoad,
  type SlotProjectResult,
} from "../../app/lib/showcaseReader";
import { createNextSharedSlotCache } from "../../app/lib/showcaseSharedCache";
import {
  encodeTag,
  parseAllowlist,
  type Project,
  type Release,
  type Showcase,
} from "../../app/lib/showcaseRules";
import { SHOWCASE_SNAPSHOT } from "../../app/lib/showcaseSnapshot";
import { FakeLastGoodStore, FakeSharedSlotCache } from "./mockCache";
import {
  at,
  BASE_ALLOW,
  BASE_PREV,
  makeFixturesFetch,
  readFixture,
  REAL_BEFORE_RAW,
  REAL_BLOODDROP_RELEASES,
  type Overrides,
} from "./mockFetch";

const PARITY = JSON.parse(readFixture("../recorded/parity.json")) as {
  scenarios: { name: string; outcome: { showcase?: Showcase } }[];
};
const BASE_EXPECTED = PARITY.scenarios.find((s) => s.name === "base")?.outcome
  .showcase as Showcase;
const T0 = at("2026-12-30T01:00:00Z"); // exact 30-minute slot boundary

function assertFixedReason(show: Showcase): void {
  if (show.stale) {
    assert.ok(show.stale_reason !== null);
    assert.ok(
      (SHOWCASE_STALE_REASONS as readonly string[]).includes(show.stale_reason),
      `unexpected stale_reason: ${show.stale_reason}`
    );
    assert.doesNotMatch(
      show.stale_reason,
      /https?:|github|error|token|secret|key|store|repo/i
    );
  } else {
    assert.equal(show.stale_reason, null);
  }
}

function projectOf(show: Showcase, id: string): Project {
  const p = show.projects.find((x) => x.id === id);
  assert.ok(p, `missing project ${id}`);
  return p;
}

function creatorIds(): string[] {
  return parseAllowlist(BASE_ALLOW)
    .filter((e) => e.kind === "creator")
    .map((e) => e.id);
}

function okResult(record: Release | null = null): SlotProjectResult {
  return { ok: true, record, rateLimited: false, resetAtMs: null };
}

function makeRelease(
  repo: string,
  id: number,
  tag: string,
  publishedAt: string,
  name = tag
): Release {
  return {
    id,
    tag,
    name,
    published_at: publishedAt,
    url: `https://github.com/${repo}/releases/tag/${encodeTag(tag)}`,
    prerelease: false,
  };
}

function makeRecord(
  project: Project,
  release: Release | null,
  checkedAt: number,
  previousTag: string | null = null,
  highlight: "new" | "recent" | "none" = "none"
): ReleaseRecord {
  void project;
  return { release, previous_tag: previousTag, highlight, checked_at: checkedAt };
}

function stored(records: Record<string, ReleaseRecord>): unknown {
  return { schema: 1, records };
}

function allCreatorOverrides(resp: { status?: number; body?: string; headers?: Record<string, string> }): Overrides {
  const out: Overrides = {};
  for (const id of creatorIds()) out[`releases:${id}`] = resp;
  return out;
}

test("slot load does 7 GETs once, shares the answer for 30 minutes, and new slot serves new release first", async () => {
  const calls: string[] = [];
  const overrides: Overrides = {};
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls, overrides });
  const shared = new FakeSharedSlotCache();
  const store = new FakeLastGoodStore();
  let now = T0;
  const reader = createShowcaseReader({
    fetchImpl,
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => now,
  });

  const first = await reader.getShowcase();
  assert.equal(calls.length, 7);
  for (const entry of parseAllowlist(BASE_ALLOW)) {
    const hits = calls.filter(
      (u) => u === `https://api.github.com/repos/${entry.repo}/releases?per_page=100&page=1`
    );
    assert.equal(hits.length, entry.kind === "creator" ? 1 : 0, entry.id);
  }
  assert.deepStrictEqual(first.projects, BASE_EXPECTED.projects);
  assert.equal(first.generated_at, "2026-12-30T01:00:00Z");
  assert.equal(first.stale, false);
  assertFixedReason(first);
  await flushShowcaseWrites();
  assert.equal(store.writes, 1);
  const written = store.value as { schema: number; records: Record<string, unknown> };
  assert.equal(written.schema, 1);
  assert.deepStrictEqual(Object.keys(written.records).sort(), [...creatorIds()].sort());

  // Same slot: cached slot answer, no extra GETs, no extra last-good write.
  now = T0 + 29 * 60 * 1000;
  const second = await reader.getShowcase();
  assert.equal(calls.length, 7);
  assert.equal(store.writes, 1);
  assert.deepStrictEqual(second.projects, first.projects);

  // New slot: first request waits for fresh data and serves the new release.
  overrides["releases:blooddrop"] = { body: REAL_BLOODDROP_RELEASES };
  now = T0 + SLOT_MS;
  const third = await reader.getShowcase();
  assert.equal(calls.length, 14);
  const bd = projectOf(third, "blooddrop");
  assert.equal(bd.release?.id, 503010152);
  assert.equal(bd.release?.tag, "v0.29.0");
  assert.equal(bd.previous_tag, "v0.29.0");
  assert.equal(bd.highlight, "new");
  assert.equal(third.stale, false);
  assertFixedReason(third);
  await flushShowcaseWrites();
  assert.equal(store.writes, 2);
});

test("30 concurrent requests from cold instances make 7 GETs through the shared cache", async () => {
  const calls: string[] = [];
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls });
  const shared = new FakeSharedSlotCache();
  const readers = Array.from({ length: 30 }, () =>
    createShowcaseReader({
      fetchImpl,
      sharedCache: shared,
      lastGoodStore: null,
      snapshot: BASE_PREV,
      now: () => T0,
    })
  );
  const results = await Promise.all(readers.map((r) => r.getShowcase()));
  assert.equal(calls.length, 7);
  for (const result of results) {
    assert.equal(result.stale, false);
    assert.deepStrictEqual(result.projects, BASE_EXPECTED.projects);
  }
});

test("Next shared cache fallback dedupes concurrent loadSlot calls and keys by slot", async () => {
  const calls: string[] = [];
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls });
  const cache = createNextSharedSlotCache(SHOWCASE_SNAPSHOT.refreshed_at);
  const projects = SHOWCASE_SNAPSHOT.projects;
  const nowNs = BigInt(T0) * BigInt(1000000);
  await Promise.all(
    Array.from({ length: 30 }, () =>
      cache.loadSlot(Math.floor(T0 / SLOT_MS), projects, fetchImpl, T0, nowNs)
    )
  );
  assert.equal(calls.length, 7);
  const now2 = T0 + SLOT_MS;
  await cache.loadSlot(Math.floor(now2 / SLOT_MS), projects, fetchImpl, now2, nowNs);
  assert.equal(calls.length, 14);
});

test("failures are cached and failed projects get one retry per 10-minute sub-slot", async () => {
  const calls: string[] = [];
  const overrides: Overrides = { "releases:blooddrop": { status: 500, body: "{}" } };
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls, overrides });
  const shared = new FakeSharedSlotCache();
  const store = new FakeLastGoodStore();
  let now = T0;
  const reader = createShowcaseReader({
    fetchImpl,
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => now,
  });

  const t0 = await reader.getShowcase();
  assert.equal(calls.length, 7);
  assert.equal(t0.stale, true);
  assert.equal(t0.stale_reason, "partial");
  assertFixedReason(t0);
  assert.equal(projectOf(t0, "blooddrop").release?.id, projectOf(BASE_PREV, "blooddrop").release?.id);

  // Same slot/sub-slot: failure cached, no retry yet.
  now = T0 + 5 * 60 * 1000;
  await reader.getShowcase();
  assert.equal(calls.length, 7);

  // New 10-minute sub-slot: retry only the failed project.
  now = T0 + SUB_SLOT_MS;
  const t10 = await reader.getShowcase();
  assert.equal(calls.length, 8);
  assert.ok(calls[7].includes("/Solvely-Colin/blooddrop/releases?"));
  assert.equal(t10.stale, true);
  assert.equal(t10.stale_reason, "partial");

  // Same sub-slot again: retry answer cached.
  now = T0 + SUB_SLOT_MS + 60 * 1000;
  await reader.getShowcase();
  assert.equal(calls.length, 8);

  // Rate-limited failures get no sub-slot retry.
  const rateCalls: string[] = [];
  const rateFetch = makeFixturesFetch({
    allowText: BASE_ALLOW,
    calls: rateCalls,
    overrides: allCreatorOverrides({ status: 429, body: "{}" }),
  });
  const rateShared = new FakeSharedSlotCache();
  let rateNow = T0;
  const rateReader = createShowcaseReader({
    fetchImpl: rateFetch,
    sharedCache: rateShared,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => rateNow,
  });
  const r0 = await rateReader.getShowcase();
  assert.equal(rateCalls.length, 7);
  assert.equal(r0.stale_reason, "rate-limited");
  rateNow = T0 + SUB_SLOT_MS;
  await rateReader.getShowcase();
  assert.equal(rateCalls.length, 7, "no retry while rate limited");
});

test("simulated hour: cold instance every minute stays at or under 45 calls in every scenario", async () => {
  const start = T0;

  async function simulate(
    mode: "healthy" | "one" | "all" | "rate" | "store-down"
  ): Promise<{ calls: string[]; reasons: Set<ShowcaseStaleReason> }> {
    const shared = new FakeSharedSlotCache();
    const calls: string[] = [];
    let now = start;
    const entries = parseAllowlist(BASE_ALLOW);
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      const m = /\/repos\/([^/]+\/[^/]+)\/releases\?per_page=100&page=1$/.exec(url);
      const repo = m?.[1] ?? "";
      const entry = entries.find((e) => e.repo === repo);
      if (!entry) throw new Error(`unexpected url ${url}`);
      if (mode === "all") return new Response("{}", { status: 500 });
      if (mode === "one" && entry.id === "blooddrop") {
        return new Response("{}", { status: 500 });
      }
      if (mode === "rate") {
        const reset = Math.floor((now + 20 * 60 * 1000) / 1000);
        return new Response("{}", {
          status: 429,
          headers: { "x-ratelimit-reset": String(reset) },
        });
      }
      return new Response(readFixture(`base/raw/${entry.id}.releases.json`), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const store = new FakeLastGoodStore();
    if (mode === "store-down") {
      store.failRead = true;
      store.failWrite = true;
    }
    const reasons = new Set<ShowcaseStaleReason>();
    for (let minute = 0; minute < 60; minute += 1) {
      now = start + minute * 60 * 1000;
      const reader = createShowcaseReader({
        fetchImpl,
        sharedCache: shared,
        lastGoodStore: store,
        snapshot: BASE_PREV,
        now: () => now,
      });
      const show = await reader.getShowcase();
      assertFixedReason(show);
      if (show.stale_reason !== null) reasons.add(show.stale_reason as ShowcaseStaleReason);
    }
    return { calls, reasons };
  }

  const healthy = await simulate("healthy");
  assert.equal(healthy.calls.length, 14);
  assert.ok(healthy.calls.length <= 45);

  const one = await simulate("one");
  assert.equal(one.calls.length, 18);
  assert.ok(one.calls.length <= 45);

  const all = await simulate("all");
  assert.equal(all.calls.length, 42);
  assert.ok(all.calls.length <= 45);
  assert.ok(all.reasons.has("unavailable"));

  const rate = await simulate("rate");
  assert.equal(rate.calls.length, 14);
  assert.ok(rate.calls.length <= 45);
  assert.ok(rate.reasons.has("rate-limited"));

  const storeDown = await simulate("store-down");
  assert.equal(storeDown.calls.length, 14);
  assert.ok(storeDown.calls.length <= 45);
});

test("one instance never returns an older release than before, whatever fails", async () => {
  const repo = "Solvely-Colin/blooddrop";
  const snapProject = projectOf(BASE_PREV, "blooddrop");
  const v31 = makeRecord(
    snapProject,
    makeRelease(repo, 503100031, "v0.31.0", "2026-12-30T00:30:00Z", "BloodDrop 0.31.0"),
    T0 - 60 * 1000,
    "v0.30.0",
    "new"
  );
  const store = new FakeLastGoodStore(stored({ blooddrop: v31 }));
  const calls: string[] = [];
  const overrides: Overrides = {};
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls, overrides });
  const shared = new FakeSharedSlotCache();
  let now = T0;
  const reader = createShowcaseReader({
    fetchImpl,
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => now,
  });

  const first = await reader.getShowcase();
  assert.equal(projectOf(first, "blooddrop").release?.id, 503100031);
  assert.equal(calls.length, 7);

  // Store dies and the next slot's GitHub answer is older (v0.28.0).
  store.failRead = true;
  store.failWrite = true;
  overrides["releases:blooddrop"] = { body: REAL_BEFORE_RAW };
  now = T0 + SLOT_MS;
  const second = await reader.getShowcase();
  assert.equal(projectOf(second, "blooddrop").release?.id, 503100031);
  assert.equal(calls.length, 14);

  // Next slot: GitHub fails entirely; memory still holds v0.31.0.
  now = T0 + 2 * SLOT_MS;
  const failOverrides = allCreatorOverrides({ status: 500, body: "{}" });
  Object.assign(overrides, failOverrides);
  const third = await reader.getShowcase();
  assert.equal(projectOf(third, "blooddrop").release?.id, 503100031);
  assert.equal(third.stale, true);
  assertFixedReason(third);
});

test("poisoned store is ignored per project and the next good write replaces the whole record", async () => {
  const bd = projectOf(BASE_PREV, "blooddrop");
  const claw = projectOf(BASE_PREV, "clawdeck");
  const future = makeRecord(
    bd,
    makeRelease(bd.repo, 9000001, "v99.0.0", "2099-01-01T00:00:00Z", "Future"),
    T0 - 60000,
    null,
    "new"
  );
  const badLink: ReleaseRecord = {
    release: {
      ...(makeRelease(claw.repo, 9000002, "v0.9.0", "2026-12-20T00:00:00Z") as Release),
      url: "https://evil.example/clawdeck",
    },
    previous_tag: null,
    highlight: "recent",
    checked_at: T0 - 60000,
  };
  const extraKey = {
    ...makeRecord(
      projectOf(BASE_PREV, "specit"),
      makeRelease("Solvely-Colin/SpecIt", 9000003, "v9.0.0", "2026-12-20T00:00:00Z"),
      T0 - 60000
    ),
    status: "released",
    source_url: "https://evil.example/specit",
  };
  const store = new FakeLastGoodStore(
    stored({
      blooddrop: future,
      clawdeck: badLink,
      specit: extraKey as unknown as ReleaseRecord,
      rogue: future,
    })
  );
  const calls: string[] = [];
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls });
  const reader = createShowcaseReader({
    fetchImpl,
    sharedCache: new FakeSharedSlotCache(),
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  const show = await reader.getShowcase();
  assert.equal(projectOf(show, "blooddrop").release?.id, bd.release?.id);
  assert.equal(projectOf(show, "blooddrop").release?.url, bd.release?.url);
  assert.equal(projectOf(show, "clawdeck").release, null);
  assert.equal(projectOf(show, "specit").release?.id, projectOf(BASE_PREV, "specit").release?.id);
  assert.equal(projectOf(show, "specit").status, projectOf(BASE_PREV, "specit").status);

  // The write replaced the entire stored wrapper with valid creator records.
  await flushShowcaseWrites();
  assert.equal(store.writes, 1);
  const replacement = store.value as { schema: number; records: Record<string, ReleaseRecord> };
  assert.equal(replacement.schema, 1);
  assert.deepStrictEqual(Object.keys(replacement.records).sort(), [...creatorIds()].sort());
  assert.equal(replacement.records.blooddrop.release?.id, bd.release?.id);
  assert.ok(!JSON.stringify(replacement).includes("2099-01-01"));
  assert.ok(!JSON.stringify(replacement).includes("evil.example"));
  assert.equal((replacement.records.specit as unknown as { status?: string }).status, undefined);

  // Poisoned cached slot values are validated and ignored too.
  const poisonSlot = new FakeSharedSlotCache(async (projects, ids) => {
    const projectsMap: Record<string, SlotProjectResult> = {};
    for (const p of projects) {
      if (p.kind !== "creator") continue;
      if (ids !== null && !ids.includes(p.id)) continue;
      if (p.id === "blooddrop") {
        projectsMap[p.id] = okResult(
          makeRelease(p.repo, 9000004, "v99.1.0", "2099-01-01T00:00:00Z", "Poison")
        );
      } else {
        projectsMap[p.id] = okResult(null);
      }
    }
    return { fetched_at: T0, projects: projectsMap };
  });
  const reader2 = createShowcaseReader({
    fetchImpl,
    sharedCache: poisonSlot,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  const show2 = await reader2.getShowcase();
  assert.equal(projectOf(show2, "blooddrop").release?.id, bd.release?.id);
  assert.ok(!JSON.stringify(show2).includes("2099-01-01"));
  assertFixedReason(show2);
});

test("equal release id never changes known text; a newer release id updates and sets previous_tag", async () => {
  const bd = projectOf(BASE_PREV, "blooddrop");
  assert.ok(bd.release);
  const sameIdChanged = makeRelease(
    bd.repo,
    bd.release.id,
    bd.release.tag,
    "2026-12-11T00:00:00Z",
    "Renamed same id"
  );
  const slot0 = new FakeSharedSlotCache(async (projects, ids) => {
    const projectsMap: Record<string, SlotProjectResult> = {};
    for (const p of projects) {
      if (p.kind !== "creator") continue;
      if (ids !== null && !ids.includes(p.id)) continue;
      projectsMap[p.id] = p.id === "blooddrop" ? okResult(sameIdChanged) : okResult(null);
    }
    return { fetched_at: T0, projects: projectsMap };
  });
  let now = T0;
  const reader = createShowcaseReader({
    fetchImpl: makeFixturesFetch({ allowText: BASE_ALLOW }),
    sharedCache: slot0,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => now,
  });
  const show0 = await reader.getShowcase();
  assert.equal(projectOf(show0, "blooddrop").release?.name, bd.release.name);
  assert.equal(projectOf(show0, "blooddrop").release?.published_at, bd.release.published_at);
  assert.equal(projectOf(show0, "blooddrop").highlight, bd.highlight);

  const newerRelease = makeRelease(
    bd.repo,
    503100032,
    "v0.32.0",
    "2026-12-29T20:00:00Z",
    "BloodDrop 0.32.0"
  );
  const slot1 = new FakeSharedSlotCache(async (projects, ids) => {
    const projectsMap: Record<string, SlotProjectResult> = {};
    for (const p of projects) {
      if (p.kind !== "creator") continue;
      if (ids !== null && !ids.includes(p.id)) continue;
      projectsMap[p.id] = p.id === "blooddrop" ? okResult(newerRelease) : okResult(null);
    }
    return { fetched_at: now, projects: projectsMap };
  });
  now = T0 + SLOT_MS;
  const reader2 = createShowcaseReader({
    fetchImpl: makeFixturesFetch({ allowText: BASE_ALLOW }),
    sharedCache: slot1,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => now,
  });
  const show1 = await reader2.getShowcase();
  assert.equal(projectOf(show1, "blooddrop").release?.id, 503100032);
  assert.equal(projectOf(show1, "blooddrop").previous_tag, bd.release.tag);
  assert.equal(projectOf(show1, "blooddrop").highlight, "new");
});

test("hanging last-good store still answers within 2.5s", async () => {
  const calls: string[] = [];
  const store = new FakeLastGoodStore();
  store.hangRead = true;
  store.hangWrite = true;
  const reader = createShowcaseReader({
    fetchImpl: makeFixturesFetch({ allowText: BASE_ALLOW, calls }),
    sharedCache: new FakeSharedSlotCache(),
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  const started = Date.now();
  const show = await reader.getShowcase();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2500, `getShowcase took ${elapsed}ms`);
  assert.equal(calls.length, 7);
  assert.equal(show.projects.length, 8);
  assert.equal(show.stale, false);
  assertFixedReason(show);
});

test("hanging GitHub/shared slot load answers within 2.5s and schedules background work", async () => {
  const background: Promise<unknown>[] = [];
  const hanging = new Promise<SlotLoad>(() => undefined);
  const shared = new FakeSharedSlotCache(() => hanging);
  const reader = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => T0,
    scheduleBackground: (promise) => {
      background.push(promise);
    },
  });
  const started = Date.now();
  const show = await reader.getShowcase();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2500, `getShowcase took ${elapsed}ms`);
  assert.equal(show.stale, true);
  assert.equal(show.stale_reason, "update-pending");
  assertFixedReason(show);
  assert.deepStrictEqual(show.projects, BASE_PREV.projects);
  assert.equal(background.length, 1);
});

test("no store configured works from memory plus snapshot under the same slot rules", async () => {
  const calls: string[] = [];
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls });
  const shared = new FakeSharedSlotCache();
  let now = T0;
  const reader = createShowcaseReader({
    fetchImpl,
    sharedCache: shared,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => now,
  });
  const first = await reader.getShowcase();
  assert.equal(calls.length, 7);
  assert.deepStrictEqual(first.projects, BASE_EXPECTED.projects);
  assert.equal(first.stale, false);
  now = T0 + 10 * 60 * 1000;
  await reader.getShowcase();
  assert.equal(calls.length, 7);
  now = T0 + SLOT_MS;
  await reader.getShowcase();
  assert.equal(calls.length, 14);
});

test("public stale_reason is only fixed words and never contains error text or hosts", async () => {
  const secretFetch = (async () => {
    throw new Error("secret-token https://api.github.com/private");
  }) as typeof fetch;
  const shared = new FakeSharedSlotCache();
  const reader = createShowcaseReader({
    fetchImpl: secretFetch,
    sharedCache: shared,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  const show = await reader.getShowcase();
  assert.equal(show.stale, true);
  assert.equal(show.stale_reason, "unavailable");
  assertFixedReason(show);
  const text = JSON.stringify(show);
  assert.ok(!text.includes("secret-token"));
  assert.ok(!text.includes("api.github.com"));
  assert.ok(!text.includes("Error"));
});

test("bad cached slot header (future fetched_at) is ignored and keeps last good", async () => {
  const shared = new FakeSharedSlotCache(async () => ({
    fetched_at: T0 + 60 * 60 * 1000,
    projects: {},
  }));
  const reader = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  const show = await reader.getShowcase();
  assert.deepStrictEqual(show.projects, BASE_PREV.projects);
  assert.equal(show.stale, true);
  assertFixedReason(show);
});

test("loadFromGithub returns cached-shape results and caps at 20 requests", async () => {
  const projects: Project[] = [];
  for (let i = 0; i < 25; i += 1) {
    projects.push({
      id: `p${i}`,
      name: `P${i}`,
      repo: `Owner/p${i}`,
      kind: "creator",
      archived: false,
      tagline: "t",
      status: "experimental",
      source_url: `https://github.com/Owner/p${i}`,
      home_url: null,
      release: null,
      previous_tag: null,
      highlight: "none",
      slot: i,
      orbit: { ring: i % 3, angle_deg: 0, height: 0, scale: 1 },
    });
  }
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response("[]", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const nowNs = BigInt(T0) * BigInt(1000000);
  const load = await loadFromGithub(projects, null, fetchImpl, T0, nowNs);
  assert.equal(calls, 20);
  assert.equal(Object.keys(load.projects).length, 25);
  assert.equal(load.fetched_at, T0);
  assert.equal(load.projects.p0.ok, true);
  assert.equal(load.projects.p24.ok, false);
});
