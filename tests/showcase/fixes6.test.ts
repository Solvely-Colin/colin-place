// Failing-first tests for reader fix-6: a never-settling backup SET must not
// block the write queue; a late-arriving aborted write must heal; kvSet gets an
// optional timeout.

import test from "node:test";
import assert from "node:assert/strict";
import {
  createShowcaseReader,
  flushShowcaseWrites,
  SLOT_MS,
  type ReleaseRecord,
  type SlotLoad,
  type SlotProjectResult,
} from "../../app/lib/showcaseReader";
import { kvSet } from "../../app/lib/kv";
import { encodeTag, type Project, type Release } from "../../app/lib/showcaseRules";
import { FakeLastGoodStore, FakeSharedSlotCache } from "./mockCache";
import { at, BASE_PREV } from "./mockFetch";

const T0 = at("2026-12-30T01:00:00Z");

function projectOf(show: { projects: Project[] }, id: string): Project {
  const p = show.projects.find((x) => x.id === id);
  assert.ok(p);
  return p;
}

function okResult(record: Release | null = null): SlotProjectResult {
  return { ok: true, record, rateLimited: false, resetAtMs: null };
}

function failResult(): SlotProjectResult {
  return { ok: false, record: null, rateLimited: false, resetAtMs: null };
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

test("fix6: kvSet optional timeoutMs passes AbortSignal.timeout; without it signal is absent", async () => {
  const originalFetch = globalThis.fetch;
  const savedUrl = process.env.UPSTASH_REDIS_REST_URL;
  const savedToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.UPSTASH_REDIS_REST_URL = "https://kv-timeout.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "token";
  const inits: RequestInit[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    inits.push(init ?? {});
    return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
  }) as typeof fetch;
  try {
    const setWithTimeout = kvSet as unknown as (
      key: string,
      value: unknown,
      timeoutMs?: number
    ) => Promise<boolean>;
    assert.equal(await setWithTimeout("k", { a: 1 }, 1234), true);
    assert.equal(await kvSet("k", { a: 1 }), true);
    assert.ok(inits[0].signal instanceof AbortSignal);
    assert.equal(inits[1].signal, undefined);
    assert.deepStrictEqual(Object.keys(inits[1]).sort(), [
      "body",
      "cache",
      "headers",
      "method",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    if (savedUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = savedUrl;
    if (savedToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = savedToken;
  }
});

test("fix6: never-settling v141 SET does not block v142..v144, and late v141 is repaired", async () => {
  const bd = projectOf(BASE_PREV, "blooddrop");
  const releases = [
    makeRelease(bd.repo, 141, "v0.141.0", "2026-12-30T00:10:00Z"),
    makeRelease(bd.repo, 142, "v0.142.0", "2026-12-30T00:20:00Z"),
    makeRelease(bd.repo, 143, "v0.143.0", "2026-12-30T00:30:00Z"),
    makeRelease(bd.repo, 144, "v0.144.0", "2026-12-30T00:40:00Z"),
  ];
  const shared = new FakeSharedSlotCache(async (projects, _ids, _fetch, nowMs) => {
    const index = Math.min(3, Math.max(0, Math.floor((nowMs - T0) / SLOT_MS)));
    return loadWith(projects, nowMs, { blooddrop: okResult(releases[index]) });
  });

  const store = new FakeLastGoodStore();
  const realWrite = store.write.bind(store);
  let v141StartedResolve: () => void = () => {};
  const v141Started = new Promise<void>((resolve) => {
    v141StartedResolve = resolve;
  });
  let releaseV141: () => void = () => {};
  const v141Gate = new Promise<void>((resolve) => {
    releaseV141 = resolve;
  });
  let v141WriteStartedAt = 0;
  store.write = async (
    value: unknown,
    timeoutMs?: number
  ): Promise<boolean> => {
    void timeoutMs;
    const id = (value as { records?: Record<string, ReleaseRecord> }).records
      ?.blooddrop?.release?.id;
    if (id === 141) {
      v141WriteStartedAt = Date.now();
      v141StartedResolve();
      await v141Gate; // ignores timeout/abort; settles only when triggered late
      return await realWrite(value);
    }
    return await realWrite(value);
  };

  const readerFor = (now: number) =>
    createShowcaseReader({
      sharedCache: shared,
      lastGoodStore: store,
      snapshot: BASE_PREV,
      now: () => now,
      waitBudgetMs: 1000,
    });

  void readerFor(T0).getShowcase(); // v141 starts the queued write and hangs
  await v141Started;
  await readerFor(T0 + SLOT_MS).getShowcase(); // v142
  await readerFor(T0 + 2 * SLOT_MS).getShowcase(); // v143
  await readerFor(T0 + 3 * SLOT_MS).getShowcase(); // v144

  // Within the 6 s queue cap, the pending write must carry on with v144.
  let storedId = 0;
  const deadline = Date.now() + 6500;
  while (Date.now() < deadline) {
    const value = store.value as { records?: Record<string, ReleaseRecord> } | null;
    storedId = value?.records?.blooddrop?.release?.id ?? 0;
    if (storedId === 144) break;
    await sleep(20);
  }
  const elapsed = Date.now() - v141WriteStartedAt;
  assert.equal(storedId, 144, "store did not reach v144 after queue cap");
  assert.ok(elapsed < 6500, `store held v144 after ${elapsed}ms`);

  // Cold reader (fresh store identity => no process memory) with GitHub down:
  const coldStore = {
    read: async () => store.value,
    write: async () => false,
  };
  const downGithub = new FakeSharedSlotCache(async (projects, _ids, _fetch, nowMs) =>
    loadWith(projects, nowMs, { blooddrop: failResult() })
  );
  const cold = createShowcaseReader({
    sharedCache: downGithub,
    lastGoodStore: coldStore,
    snapshot: BASE_PREV,
    now: () => T0 + 4 * SLOT_MS,
    waitBudgetMs: 1000,
  });
  const coldShow = await cold.getShowcase();
  assert.equal(projectOf(coldShow, "blooddrop").release?.id, 144);

  // Simulate the aborted v141 request arriving at the store late.
  releaseV141();
  let lateApplied = false;
  const lateDeadline = Date.now() + 500;
  while (Date.now() < lateDeadline) {
    const value = store.value as { records?: Record<string, ReleaseRecord> } | null;
    if (value?.records?.blooddrop?.release?.id === 141) {
      lateApplied = true;
      break;
    }
    await sleep(10);
  }
  assert.ok(lateApplied, "late v141 did not overwrite the store");

  // Next refresh on the warm instance memory sees older store data and repairs.
  const repair = await readerFor(T0 + 4 * SLOT_MS).getShowcase();
  assert.equal(projectOf(repair, "blooddrop").release?.id, 144);
  await flushShowcaseWrites();
  const repaired = store.value as { records?: Record<string, ReleaseRecord> } | null;
  assert.equal(repaired?.records?.blooddrop?.release?.id, 144);
});
