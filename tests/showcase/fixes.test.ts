// Failing-first regression tests for reader fix-4 items 2-5.

import test from "node:test";
import assert from "node:assert/strict";
import {
  createMemorySlotCache,
  createShowcaseReader,
  flushShowcaseWrites,
  SLOT_MS,
  SUB_SLOT_MS,
  type ReleaseRecord,
  type SlotLoad,
  type SlotProjectResult,
  type ShowcaseStaleReason,
} from "../../app/lib/showcaseReader";
import { createNextSharedSlotCache } from "../../app/lib/showcaseSharedCache";
import { encodeTag, type Project, type Release, type Showcase } from "../../app/lib/showcaseRules";
import { FakeLastGoodStore, FakeSharedSlotCache } from "./mockCache";
import { at, BASE_ALLOW, BASE_PREV, makeFixturesFetch, readFixture } from "./mockFetch";

const T0 = at("2026-12-30T01:00:00Z");

function projectOf(show: Showcase, id: string): Project {
  const p = show.projects.find((x) => x.id === id);
  assert.ok(p, `missing ${id}`);
  return p;
}

function okResult(record: Release | null = null): SlotProjectResult {
  return { ok: true, record, rateLimited: false, resetAtMs: null };
}

function failResult(rateLimited = false, resetAtMs: number | null = null): SlotProjectResult {
  return { ok: false, record: null, rateLimited, resetAtMs };
}

function makeRelease(repo: string, id: number, tag: string, publishedAt: string): Release {
  return {
    id,
    tag,
    name: tag,
    published_at: publishedAt,
    url: `https://github.com/${repo}/releases/tag/${encodeTag(tag)}`,
    prerelease: false,
  };
}

function loadWith(
  projects: Project[],
  nowMs: number,
  overrides: Record<string, SlotProjectResult>
): SlotLoad {
  const out: Record<string, SlotProjectResult> = {};
  for (const p of projects) {
    if (p.kind !== "creator") continue;
    out[p.id] = overrides[p.id] ?? okResult(null);
  }
  return { fetched_at: nowMs, projects: out };
}

function assertFixed(show: Showcase): void {
  if (show.stale) {
    assert.ok(
      show.stale_reason === "update-pending" ||
        show.stale_reason === "partial" ||
        show.stale_reason === "rate-limited" ||
        show.stale_reason === "unavailable"
    );
  } else {
    assert.equal(show.stale_reason, null);
  }
}

test("fix2: slow v31 slot load cannot overwrite finished v32 store (fresh read before write)", async () => {
  const bd = projectOf(BASE_PREV, "blooddrop");
  const v31 = makeRelease(bd.repo, 310, "v0.31.0", "2026-12-30T00:30:00Z");
  const v32 = makeRelease(bd.repo, 320, "v0.32.0", "2026-12-30T00:50:00Z");
  let resolveSlot0: (value: SlotLoad) => void = () => {};
  const slot0 = new Promise<SlotLoad>((resolve) => {
    resolveSlot0 = resolve;
  });
  const shared = new FakeSharedSlotCache(async (projects, _ids, _fetchImpl, nowMs) => {
    if (nowMs < T0 + SLOT_MS) return await slot0;
    return loadWith(projects, nowMs, { blooddrop: okResult(v32) });
  });
  const store = new FakeLastGoodStore();
  let nowA = T0;
  const readerA = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => nowA,
    waitBudgetMs: 2000,
  });
  const aPromise = readerA.getShowcase();
  // Let A start slot 0 load and read the (empty) store.
  await new Promise((r) => setTimeout(r, 10));
  const nowB = T0 + SLOT_MS;
  const readerB = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => nowB,
    waitBudgetMs: 1000,
  });
  const bShow = await readerB.getShowcase();
  assert.equal(projectOf(bShow, "blooddrop").release?.id, 320);
  await flushShowcaseWrites();
  assert.equal(
    (store.value as { records: Record<string, ReleaseRecord> }).records.blooddrop.release?.id,
    320
  );
  nowA = T0 + SLOT_MS;
  resolveSlot0(loadWith(BASE_PREV.projects, T0, { blooddrop: okResult(v31) }));
  const aShow = await aPromise;
  assert.equal(projectOf(aShow, "blooddrop").release?.id, 320);
  assert.equal(
    (store.value as { records: Record<string, ReleaseRecord> }).records.blooddrop.release?.id,
    320
  );
  assertFixed(aShow);
});

test("fix2: slow v31 slot load cannot overwrite this instance's newer memory", async () => {
  const bd = projectOf(BASE_PREV, "blooddrop");
  const v31 = makeRelease(bd.repo, 310, "v0.31.0", "2026-12-30T00:30:00Z");
  const v32 = makeRelease(bd.repo, 320, "v0.32.0", "2026-12-30T00:50:00Z");
  let resolveSlot0: (value: SlotLoad) => void = () => {};
  const slot0 = new Promise<SlotLoad>((resolve) => {
    resolveSlot0 = resolve;
  });
  const shared = new FakeSharedSlotCache(async (projects, _ids, _fetchImpl, nowMs) => {
    if (nowMs < T0 + SLOT_MS) return await slot0;
    return loadWith(projects, nowMs, { blooddrop: okResult(v32) });
  });
  let now = T0;
  const reader = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => now,
    waitBudgetMs: 2000,
  });
  const aPromise = reader.getShowcase();
  await new Promise((r) => setTimeout(r, 10));
  now = T0 + SLOT_MS;
  const bShow = await reader.getShowcase();
  assert.equal(projectOf(bShow, "blooddrop").release?.id, 320);
  resolveSlot0(loadWith(BASE_PREV.projects, T0, { blooddrop: okResult(v31) }));
  const aShow = await aPromise;
  assert.equal(projectOf(aShow, "blooddrop").release?.id, 320);
});

test("fix3: null store read before write skips write on partial GitHub failure", async () => {
  const shared = new FakeSharedSlotCache(async (projects, _ids, _fetchImpl, nowMs) =>
    loadWith(projects, nowMs, { blooddrop: failResult() })
  );
  const store = new FakeLastGoodStore(); // read returns null (empty or failed)
  const reader = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  const show = await reader.getShowcase();
  assert.equal(show.stale, true);
  assert.equal(show.stale_reason, "partial");
  assert.equal(store.writes, 0);

  // All projects fine + null read => write allowed.
  const sharedAll = new FakeSharedSlotCache(async (projects, _ids, _fetchImpl, nowMs) =>
    loadWith(projects, nowMs, {})
  );
  const store2 = new FakeLastGoodStore();
  const reader2 = createShowcaseReader({
    sharedCache: sharedAll,
    lastGoodStore: store2,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  await reader2.getShowcase();
  await flushShowcaseWrites();
  assert.equal(store2.writes, 1);

  // Failed read (kvGet null) + partial failure => also skip write.
  const store3 = new FakeLastGoodStore();
  store3.failRead = true;
  const reader3 = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store3,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  await reader3.getShowcase();
  assert.equal(store3.writes, 0);
});

test("fix4: 403/429 retry result blocks later sub-slot retries in the same slot", async () => {
  let retryCalls = 0;
  const shared = new FakeSharedSlotCache(async (projects, onlyIds, _fetchImpl, nowMs) => {
    if (onlyIds === null) {
      return loadWith(projects, nowMs, { blooddrop: failResult() });
    }
    retryCalls += 1;
    return loadWith(projects, nowMs, {
      blooddrop: failResult(true, nowMs + 20 * 60 * 1000),
    });
  });
  const store = new FakeLastGoodStore();
  const makeReader = (now: () => number) =>
    createShowcaseReader({
      sharedCache: shared,
      lastGoodStore: store,
      snapshot: BASE_PREV,
      now,
    });

  // Slot start: main load fails BloodDrop; retry skipped in this sub-slot.
  let now = T0;
  const r1 = makeReader(() => now);
  await r1.getShowcase();
  assert.equal(retryCalls, 0);

  // Sub-slot 1: retry returns 429.
  now = T0 + SUB_SLOT_MS;
  const r2 = makeReader(() => now);
  const s1 = await r2.getShowcase();
  assert.equal(retryCalls, 1);
  assert.equal(s1.stale_reason, "rate-limited");

  // Sub-slot 2, cold instance sharing the cache: must not retry again.
  now = T0 + 2 * SUB_SLOT_MS;
  const r3 = makeReader(() => now);
  const s2 = await r3.getShowcase();
  assert.equal(retryCalls, 1);
  assert.equal(s2.stale_reason, "rate-limited");

  // Same instance memory also blocks a later sub-slot.
  await r2.getShowcase();
  assert.equal(retryCalls, 1);
});

test("fix5: cached fetch time outside its own slot or sub-slot is ignored", async () => {
  const bd = projectOf(BASE_PREV, "blooddrop");
  const bogus = makeRelease(bd.repo, 999, "v9.9.9", "2026-12-29T10:00:00Z");

  // Slot result stamped in the previous slot.
  const staleSlot = new FakeSharedSlotCache(async (projects, _ids, _fetchImpl, nowMs) => {
    const load = loadWith(projects, nowMs, { blooddrop: okResult(bogus) });
    load.fetched_at = T0 - 60 * 1000;
    return load;
  });
  const reader = createShowcaseReader({
    sharedCache: staleSlot,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => T0,
  });
  const show = await reader.getShowcase();
  assert.equal(projectOf(show, "blooddrop").release?.id, projectOf(BASE_PREV, "blooddrop").release?.id);

  // Retry result stamped in a previous sub-slot.
  const sharedRetry = new FakeSharedSlotCache(async (projects, onlyIds, _fetchImpl, nowMs) => {
    if (onlyIds === null) {
      return loadWith(projects, nowMs, { blooddrop: failResult() });
    }
    const load = loadWith(projects, nowMs, { blooddrop: okResult(bogus) });
    load.fetched_at = T0;
    return load;
  });
  const now = T0 + SUB_SLOT_MS;
  const reader2 = createShowcaseReader({
    sharedCache: sharedRetry,
    lastGoodStore: null,
    snapshot: BASE_PREV,
    now: () => now,
  });
  const show2 = await reader2.getShowcase();
  assert.equal(projectOf(show2, "blooddrop").release?.id, projectOf(BASE_PREV, "blooddrop").release?.id);
});

test("fix5: memo is pruned to the current and previous slot", async () => {
  const calls: string[] = [];
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls });
  const projects = BASE_PREV.projects;
  const memory = createMemorySlotCache();
  for (let s = 0; s < 4; s += 1) {
    const now = T0 + s * SLOT_MS;
    await memory.loadSlot(s, projects, fetchImpl, now, BigInt(now) * BigInt(1000000));
  }
  const memSize = (memory as unknown as { memoSize?: () => number }).memoSize?.();
  assert.equal(memSize, 2);

  const calls2: string[] = [];
  const fetch2 = makeFixturesFetch({ allowText: BASE_ALLOW, calls: calls2 });
  const cache = createNextSharedSlotCache("v-test");
  for (let s = 0; s < 4; s += 1) {
    const now = T0 + s * SLOT_MS;
    await cache.loadSlot(s, projects, fetch2, now, BigInt(now) * BigInt(1000000));
  }
  const nextSize = (cache as unknown as { memoSize?: () => number }).memoSize?.();
  assert.equal(nextSize, 2);
});

test("fix1: separate Next cache instances share one process-global in-flight slot load", async () => {
  const calls: string[] = [];
  const fetchImpl = makeFixturesFetch({ allowText: BASE_ALLOW, calls });
  const version = "fix1-shared-version";
  const cacheA = createNextSharedSlotCache(version);
  const cacheB = createNextSharedSlotCache(version);
  const nowNs = BigInt(T0) * BigInt(1000000);
  const slot = Math.floor(T0 / SLOT_MS);
  await Promise.all([
    ...Array.from({ length: 15 }, () =>
      cacheA.loadSlot(slot, BASE_PREV.projects, fetchImpl, T0, nowNs)
    ),
    ...Array.from({ length: 15 }, () =>
      cacheB.loadSlot(slot, BASE_PREV.projects, fetchImpl, T0, nowNs)
    ),
  ]);
  assert.equal(calls.length, 7);
});

test("combined hour: home + API cold instances every minute with one repo failing <= 45 GETs", async () => {
  const calls: string[] = [];
  const entries = (await import("../../app/lib/showcaseRules")).parseAllowlist(BASE_ALLOW);
  let now = T0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const m = /\/repos\/([^/]+\/[^/]+)\/releases\?per_page=100&page=1$/.exec(url);
    const entry = entries.find((e) => e.repo === (m?.[1] ?? ""));
    if (!entry) throw new Error(`unexpected ${url}`);
    if (entry.id === "blooddrop") return new Response("{}", { status: 500 });
    return new Response(readFixture(`base/raw/${entry.id}.releases.json`), { status: 200 });
  }) as typeof fetch;
  const shared = new FakeSharedSlotCache();
  const store = new FakeLastGoodStore();
  const reasons = new Set<ShowcaseStaleReason>();
  for (let minute = 0; minute < 60; minute += 1) {
    now = T0 + minute * 60 * 1000;
    // Page and API are two cold instances sharing the cache in the same minute.
    for (let endpoint = 0; endpoint < 2; endpoint += 1) {
      const reader = createShowcaseReader({
        fetchImpl,
        sharedCache: shared,
        lastGoodStore: store,
        snapshot: BASE_PREV,
        now: () => now,
      });
      const show = await reader.getShowcase();
      assertFixed(show);
      if (show.stale_reason !== null) reasons.add(show.stale_reason as ShowcaseStaleReason);
    }
  }
  assert.ok(calls.length <= 45, `combined hour calls ${calls.length}`);
  assert.ok(reasons.has("partial"));
});
