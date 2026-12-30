// Next data-cache implementation of the slot-keyed shared GitHub loader.
//
// Next 16 docs (fetch.md / unstable_cache.md) let an explicitly revalidated
// cache entry work inside dynamic routes and pages. `unstable_cache` is used
// because it persists the returned value itself: failures are returned values
// and are therefore cached for the slot too (plain fetch caching only stores
// status 200). Each slot has a new key, so no stale-first answer is served.

import { unstable_cache } from "next/cache";
import type { Project } from "./showcaseRules";
import {
  createMemorySlotCache,
  loadFromGithub,
  SLOT_MS,
  SUB_SLOT_MS,
  type SharedSlotCache,
  type SlotLoad,
} from "./showcaseReader";

type CallbackName = "showcase-slot" | "showcase-retry";

// Next's unstable_cache builds its fixed key from `${cb.toString()}-${keyParts}`
// (unstable-cache.js:55). The page bundle and the API route bundle compile
// inline callbacks differently, which would give the same slot two cache
// entries. Give the callback a constant text so both endpoints share one key.
function namedCallback(
  name: CallbackName,
  fn: () => Promise<SlotLoad>
): () => Promise<SlotLoad> {
  const wrapped = () => fn();
  Object.defineProperty(wrapped, "toString", { value: () => name });
  return wrapped;
}

type MemoEntry = { slot: number; promise: Promise<SlotLoad> };

// The page and API route are compiled into separate bundles, so a module-level
// Map would be duplicated. A process-global Map shares one in-flight slot load
// between them (and still leaves at most the accepted one fetch per cold server
// process in the same second).
const GLOBAL_MEMO_KEY = Symbol.for("colin.place.showcase.slot.memo.v1");

function globalMemo(): Map<string, MemoEntry> {
  const holder = globalThis as unknown as Record<symbol, Map<string, MemoEntry> | undefined>;
  if (!holder[GLOBAL_MEMO_KEY]) holder[GLOBAL_MEMO_KEY] = new Map();
  return holder[GLOBAL_MEMO_KEY] as Map<string, MemoEntry>;
}

export function createNextSharedSlotCache(snapshotVersion: string): SharedSlotCache {
  const memory = createMemorySlotCache();
  const memo = globalMemo();

  function prune(currentSlot: number): void {
    for (const [key, entry] of memo) {
      if (entry.slot < currentSlot - 1) memo.delete(key);
    }
  }

  function retryKeyParts(subSlot: number, ids: string[]): string[] {
    return ["showcase-retry-v1", snapshotVersion, String(subSlot), ids.join(",")];
  }

  function run(
    slot: number,
    callbackName: CallbackName,
    keyParts: string[],
    revalidate: number,
    fn: () => Promise<SlotLoad>,
    fallback: () => Promise<SlotLoad>
  ): Promise<SlotLoad> {
    prune(slot);
    const key = keyParts.join("|");
    const existing = memo.get(key);
    if (existing) return existing.promise;
    const promise = (async () => {
      try {
        const wrapped = unstable_cache(namedCallback(callbackName, fn), keyParts, {
          revalidate,
        });
        return await wrapped();
      } catch (error) {
        // Outside a Next render (unit tests or local scripts) the incremental
        // cache is absent; run once via the in-memory cache instead.
        if (
          error instanceof Error &&
          error.message.includes("incrementalCache missing")
        ) {
          return await fallback();
        }
        throw error;
      }
    })();
    memo.set(key, { slot, promise });
    void promise.catch(() => {
      const current = memo.get(key);
      if (current && current.promise === promise) memo.delete(key);
    });
    return promise;
  }

  return {
    loadSlot(
      slot: number,
      projects: Project[],
      fetchImpl: typeof fetch,
      nowMs: number,
      nowNs: bigint
    ): Promise<SlotLoad> {
      return run(
        slot,
        "showcase-slot",
        ["showcase-slot-v1", snapshotVersion, String(slot)],
        3600,
        () => loadFromGithub(projects, null, fetchImpl, nowMs, nowNs),
        () => memory.loadSlot(slot, projects, fetchImpl, nowMs, nowNs)
      );
    },
    retryFailed(
      subSlot: number,
      failedIds: string[],
      projects: Project[],
      fetchImpl: typeof fetch,
      nowMs: number,
      nowNs: bigint
    ): Promise<SlotLoad> {
      const ids = [...new Set(failedIds)].sort();
      const slot = Math.floor((subSlot * SUB_SLOT_MS) / SLOT_MS);
      return run(
        slot,
        "showcase-retry",
        retryKeyParts(subSlot, ids),
        600,
        () => loadFromGithub(projects, ids, fetchImpl, nowMs, nowNs),
        () => memory.retryFailed(subSlot, ids, projects, fetchImpl, nowMs, nowNs)
      );
    },
    peekRetry(subSlot: number, failedIds: string[]): Promise<SlotLoad | null> {
      const ids = [...new Set(failedIds)].sort();
      const entry = memo.get(retryKeyParts(subSlot, ids).join("|"));
      if (!entry) return Promise.resolve(null);
      return entry.promise.catch(() => null);
    },
    memoSize(): number {
      return memo.size;
    },
  };
}
