// Server-only showcase reader shared by the home page render and GET
// /api/showcase. Metadata always comes from the committed snapshot; the
// shared answer comes from Next's slot-keyed data cache; kvGet/kvSet is a
// best-effort last-good backup (one key, own 400 ms limit in the reader).

import { kvConfigured, kvGet, kvSet } from "./kv";
import {
  createShowcaseReader,
  showcaseResponse,
  SHOWCASE_CACHE_TTL_MS,
  SHOWCASE_REFRESH_COOLDOWN_MS,
  SHOWCASE_WAIT_BUDGET_MS,
  type LastGoodStore,
  type ShowcaseReader,
} from "./showcaseReader";
import { createNextSharedSlotCache } from "./showcaseSharedCache";
import { SHOWCASE_SNAPSHOT } from "./showcaseSnapshot";
import type {
  ExcludedEntry,
  Orbit,
  Project,
  Release,
  Showcase,
} from "./showcaseRules";

export type { ExcludedEntry, Orbit, Project, Release, Showcase };
export {
  showcaseResponse,
  SHOWCASE_CACHE_TTL_MS,
  SHOWCASE_REFRESH_COOLDOWN_MS,
  SHOWCASE_WAIT_BUDGET_MS,
};

const LAST_GOOD_KEY = "showcase:last-good";

function lastGoodStore(): LastGoodStore | null {
  if (!kvConfigured()) return null;
  return {
    read: () => kvGet<unknown>(LAST_GOOD_KEY),
    write: (value: unknown, timeoutMs?: number) =>
      kvSet(LAST_GOOD_KEY, value, timeoutMs),
  };
}

/// Let a timed-out slot load finish after the response (Next `after`), or just
/// keep the promise alive outside a Next request (tests, local scripts).
function scheduleBackground(promise: Promise<unknown>): void {
  void (async () => {
    try {
      const { after } = await import("next/server");
      after(async () => {
        await promise;
      });
    } catch {
      void promise.catch(() => undefined);
    }
  })();
}

const reader: ShowcaseReader = createShowcaseReader({
  stateKey: `showcase:${SHOWCASE_SNAPSHOT.refreshed_at}`,
  sharedCache: createNextSharedSlotCache(SHOWCASE_SNAPSHOT.refreshed_at),
  lastGoodStore: lastGoodStore(),
  scheduleBackground,
});

function lastResort(): Showcase {
  return {
    schema: SHOWCASE_SNAPSHOT.schema,
    generated_at: SHOWCASE_SNAPSHOT.generated_at,
    refreshed_at: SHOWCASE_SNAPSHOT.refreshed_at,
    stale: true,
    stale_reason: "unavailable",
    projects: SHOWCASE_SNAPSHOT.projects,
  };
}

/// Current showcase for server render and the API route. Never throws and
/// never returns null: on any error it falls back to the last good snapshot.
export async function getShowcase(): Promise<Showcase> {
  try {
    return await reader.getShowcase();
  } catch {
    return lastResort();
  }
}
