// GET /api/showcase and the shared server-render function must return the same
// object with Cache-Control: no-store. This test uses a mocked global fetch,
// clears the store credentials before import, and never writes a real store.

import test from "node:test";
import assert from "node:assert/strict";
import { encodeTag, type Showcase } from "../../app/lib/showcaseRules";
import { SHOWCASE_SNAPSHOT } from "../../app/lib/showcaseSnapshot";
import {
  at,
  BASE_ALLOW,
  makeFixturesFetch,
  REAL_BLOODDROP_RELEASES,
} from "./mockFetch";

test("GET /api/showcase matches server render, no-store, ignores fixture queries", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const savedUrl = process.env.UPSTASH_REDIS_REST_URL;
  const savedToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  const fakeNow = at("2026-12-30T01:00:00Z");
  Date.now = () => fakeNow;

  const calls: string[] = [];
  const overrides = {
    "releases:blooddrop": { body: REAL_BLOODDROP_RELEASES },
  };
  globalThis.fetch = makeFixturesFetch({ allowText: BASE_ALLOW, overrides, calls });

  try {
    const route = await import("../../app/api/showcase/route");
    const facade = await import("../../app/lib/showcase");
    assert.equal(route.dynamic, "force-dynamic");

    const res = await route.GET();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");
    const data = (await res.json()) as Showcase;
    assert.equal(data.schema, 1);
    assert.equal(data.stale, false);
    assert.equal(data.stale_reason, null);
    assert.equal(data.generated_at, "2026-12-30T01:00:00Z");
    assert.equal(data.refreshed_at, "2026-12-30T01:00:00Z");
    assert.deepStrictEqual(
      data.projects.map((p) => p.id),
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
    const bd = data.projects[0];
    assert.equal(bd?.release?.id, 503010152);
    assert.equal(bd?.release?.tag, "v0.29.0");
    assert.equal(
      bd?.release?.url,
      "https://github.com/Solvely-Colin/blooddrop/releases/tag/v0.29.0"
    );
    assert.equal(bd?.source_url, "https://github.com/Solvely-Colin/blooddrop");
    assert.equal(calls.length, 7);
    // Every project keeps the committed snapshot metadata/links and order.
    for (const p of data.projects) {
      const snap = SHOWCASE_SNAPSHOT.projects.find((x) => x.id === p.id);
      assert.ok(snap);
      assert.deepStrictEqual(
        {
          id: p.id,
          name: p.name,
          repo: p.repo,
          kind: p.kind,
          archived: p.archived,
          tagline: p.tagline,
          status: p.status,
          source_url: p.source_url,
          home_url: p.home_url,
          slot: p.slot,
          orbit: p.orbit,
        },
        {
          id: snap.id,
          name: snap.name,
          repo: snap.repo,
          kind: snap.kind,
          archived: snap.archived,
          tagline: snap.tagline,
          status: snap.status,
          source_url: snap.source_url,
          home_url: snap.home_url,
          slot: snap.slot,
          orbit: snap.orbit,
        }
      );
      if (p.release !== null) {
        assert.equal(
          p.release.url,
          `https://github.com/${snap.repo}/releases/tag/${encodeTag(p.release.tag)}`
        );
      }
    }

    // The server-render function returns the same object from the same cache.
    const direct = await facade.getShowcase();
    assert.deepStrictEqual(direct, data);
    assert.equal(calls.length, 7, "server render must reuse the 30-minute cache");

    // A fixture-looking query string is ignored (no production fixture switch).
    const getWithRequest = route.GET as (req?: Request) => Promise<Response>;
    const res2 = await getWithRequest(
      new Request("https://colin.place/api/showcase?fixture=after")
    );
    const data2 = (await res2.json()) as Showcase;
    assert.deepStrictEqual(data2, data);
    assert.equal(calls.length, 7);

    // A second request inside 30 minutes is served from cache without GETs.
    const res3 = await route.GET();
    const data3 = (await res3.json()) as Showcase;
    assert.deepStrictEqual(data3, data);
    assert.equal(calls.length, 7);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (savedUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = savedUrl;
    if (savedToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = savedToken;
  }
});
