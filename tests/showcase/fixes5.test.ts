// Failing-first tests for reader fix-5 timings: slow peekRetry across a
// sub-slot boundary, and a delayed v34 write overwriting v35.

import test from "node:test";
import assert from "node:assert/strict";
import {
  createShowcaseReader,
  SUB_SLOT_MS,
  type ReleaseRecord,
  type SlotLoad,
  type SlotProjectResult,
} from "../../app/lib/showcaseReader";
import { encodeTag, type Project, type Release, type Showcase } from "../../app/lib/showcaseRules";
import { FakeLastGoodStore, FakeSharedSlotCache } from "./mockCache";
import { at, BASE_PREV } from "./mockFetch";

const T0 = at("2026-12-30T01:00:00Z");

function projectOf(show: Showcase, id: string): Project {
  const p = show.projects.find((x) => x.id === id);
  assert.ok(p);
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("fix5-1: slow 3.9s retry crossing sub-slot boundary cannot hold a later request past 2.5s", async () => {
  let retryResolve: (value: SlotLoad) => void = () => {};
  const pendingRetry = new Promise<SlotLoad>((resolve) => {
    retryResolve = resolve;
  });
  let retryStarts = 0;
  const shared = new FakeSharedSlotCache(async (projects, onlyIds, _fetch, nowMs) => {
    if (onlyIds === null) return loadWith(projects, nowMs, { blooddrop: failResult() });
    retryStarts += 1;
    return await pendingRetry;
  });
  const store = new FakeLastGoodStore();
  const background: Promise<unknown>[] = [];
  const scheduleBackground = (p: Promise<unknown>) => {
    background.push(p);
  };

  // Warm main slot at T0 (failure cached; no retry in sub-slot 0).
  const warm = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => T0,
    scheduleBackground,
  });
  await warm.getShowcase();

  // sub-slot 1: starts the slow 3.9 s retry.
  let now = T0 + SUB_SLOT_MS;
  const reader1 = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => now,
    scheduleBackground,
  });
  const start = Date.now();
  const p1 = reader1.getShowcase();
  await sleep(1100); // second request 1.1 s later
  now = T0 + 2 * SUB_SLOT_MS; // next sub-slot: earlier retry still pending
  const reader2 = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => now,
    scheduleBackground,
  });
  const t2 = Date.now();
  const p2 = reader2.getShowcase();
  setTimeout(() => {
    retryResolve(
      loadWith(BASE_PREV.projects, T0 + SUB_SLOT_MS, {
        blooddrop: failResult(true, T0 + 20 * 60 * 1000),
      })
    );
  }, Math.max(0, 3900 - (Date.now() - start)));

  const [s1, s2] = await Promise.all([p1, p2]);
  const elapsed2 = Date.now() - t2;
  assert.ok(elapsed2 < 2500, `second request took ${elapsed2}ms`);
  assert.ok(Date.now() - start < 4500);
  assert.equal(retryStarts, 1, "must not start another retry");
  assert.equal(s1.stale, true);
  assert.equal(s2.stale, true);
  assert.equal(s2.stale_reason, "update-pending");
  assert.ok(background.length >= 1);
});

test("fix5-2: waiting backup writes collapse into one write built at run time", async () => {
  const bd = projectOf(BASE_PREV, "blooddrop");
  const v34 = makeRelease(bd.repo, 34, "v0.34.0", "2026-12-30T00:30:00Z");
  const v35 = makeRelease(bd.repo, 35, "v0.35.0", "2026-12-30T00:40:00Z");
  const v36 = makeRelease(bd.repo, 36, "v0.36.0", "2026-12-30T00:45:00Z");
  const shared = new FakeSharedSlotCache(async (projects, _ids, _fetch, nowMs) => {
    if (nowMs < T0 + 30 * 60 * 1000) return loadWith(projects, nowMs, { blooddrop: okResult(v34) });
    if (nowMs < T0 + 60 * 60 * 1000) return loadWith(projects, nowMs, { blooddrop: okResult(v35) });
    return loadWith(projects, nowMs, { blooddrop: okResult(v36) });
  });
  const store = new FakeLastGoodStore();
  const realWrite = store.write.bind(store);
  let firstWriteStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => { firstWriteStarted = resolve; });
  const writtenIds: number[] = [];
  store.write = async (value: unknown) => {
    const id = (value as { records?: Record<string, ReleaseRecord> }).records?.blooddrop
      ?.release?.id;
    if (typeof id === "number") writtenIds.push(id);
    if (id === 34) {
      firstWriteStarted();
      await sleep(159);
    }
    return await realWrite(value);
  };
  const makeReader = (now: number) =>
    createShowcaseReader({
      sharedCache: shared,
      lastGoodStore: store,
      snapshot: BASE_PREV,
      now: () => now,
      waitBudgetMs: 1000,
    });
  const aPromise = makeReader(T0).getShowcase();
  await started;
  await makeReader(T0 + 30 * 60 * 1000).getShowcase();
  const cShow = await makeReader(T0 + 60 * 60 * 1000).getShowcase();
  assert.equal(projectOf(cShow, "blooddrop").release?.id, 36);
  await aPromise;
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    const stored = store.value as { records?: Record<string, ReleaseRecord> } | null;
    if (stored?.records?.blooddrop?.release?.id === 36) break;
    await sleep(20);
  }
  assert.equal(
    (store.value as { records: Record<string, ReleaseRecord> }).records.blooddrop.release?.id,
    36
  );
  // v34 actually started; the two waiting writes collapsed into one v36 write.
  assert.deepStrictEqual(writtenIds, [34, 36]);
});

test("fix5-2: delayed 159ms v34 backup write cannot land after v35", async () => {
  const bd = projectOf(BASE_PREV, "blooddrop");
  const v34 = makeRelease(bd.repo, 34, "v0.34.0", "2026-12-30T00:30:00Z");
  const v35 = makeRelease(bd.repo, 35, "v0.35.0", "2026-12-30T00:40:00Z");
  const shared = new FakeSharedSlotCache(async (projects, _ids, _fetch, nowMs) => {
    if (nowMs < T0 + 30 * 60 * 1000) {
      return loadWith(projects, nowMs, { blooddrop: okResult(v34) });
    }
    return loadWith(projects, nowMs, { blooddrop: okResult(v35) });
  });
  const store = new FakeLastGoodStore();
  const realWrite = store.write.bind(store);
  let writeStartedResolve: () => void = () => {};
  const writeStarted = new Promise<void>((resolve) => {
    writeStartedResolve = resolve;
  });
  store.write = async (value: unknown) => {
    const id = (value as { records?: Record<string, ReleaseRecord> }).records?.blooddrop
      ?.release?.id;
    if (id === 34) {
      writeStartedResolve();
      await sleep(159);
    }
    return await realWrite(value);
  };

  const nowA = T0;
  const readerA = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => nowA,
    waitBudgetMs: 2000,
  });
  const aPromise = readerA.getShowcase();
  await writeStarted;
  const nowB = T0 + 30 * 60 * 1000;
  const readerB = createShowcaseReader({
    sharedCache: shared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => nowB,
    waitBudgetMs: 1000,
  });
  const bShow = await readerB.getShowcase();
  assert.equal(projectOf(bShow, "blooddrop").release?.id, 35);
  await aPromise;

  // Wait for the backup queue to really settle.
  let settled = false;
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    const stored = store.value as { records?: Record<string, ReleaseRecord> } | null;
    if (stored?.records?.blooddrop?.release?.id === 35) {
      settled = true;
      break;
    }
    await sleep(20);
  }
  assert.ok(settled, "backup store never reached v35");

  // A cold reader now sees v35.
  const nowC = T0 + 2 * 30 * 60 * 1000;
  const failingShared = new FakeSharedSlotCache(async (projects, _ids, _fetch, nowMs) =>
    loadWith(projects, nowMs, { blooddrop: failResult() })
  );
  const cold = createShowcaseReader({
    sharedCache: failingShared,
    lastGoodStore: store,
    snapshot: BASE_PREV,
    now: () => nowC,
    waitBudgetMs: 1000,
  });
  const cShow = await cold.getShowcase();
  assert.equal(projectOf(cShow, "blooddrop").release?.id, 35);
});
