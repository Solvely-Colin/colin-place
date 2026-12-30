// Fakes for the slot-keyed shared cache and the plain last-good key.

import {
  loadFromGithub,
  type LastGoodStore,
  type SharedSlotCache,
  type SlotLoad,
} from "../../app/lib/showcaseReader";
import type { Project } from "../../app/lib/showcaseRules";

export type SlotLoader = (
  projects: Project[],
  onlyIds: string[] | null,
  fetchImpl: typeof fetch,
  nowMs: number,
  nowNs: bigint
) => Promise<SlotLoad>;

export class FakeSharedSlotCache implements SharedSlotCache {
  slots = new Map<string, Promise<SlotLoad>>();
  slotRequests = 0;
  retryRequests = 0;
  private readonly loader: SlotLoader;

  constructor(loader: SlotLoader = loadFromGithub) {
    this.loader = loader;
  }

  private get(
    map: Map<string, Promise<SlotLoad>>,
    key: string,
    fn: () => Promise<SlotLoad>
  ): Promise<SlotLoad> {
    const existing = map.get(key);
    if (existing) return existing;
    const promise = Promise.resolve().then(fn).then((value) => {
      map.set(key, Promise.resolve(value));
      return value;
    });
    map.set(key, promise);
    return promise;
  }

  loadSlot(
    slot: number,
    projects: Project[],
    fetchImpl: typeof fetch,
    nowMs: number,
    nowNs: bigint
  ): Promise<SlotLoad> {
    this.slotRequests += 1;
    return this.get(this.slots, `s:${slot}`, () =>
      this.loader(projects, null, fetchImpl, nowMs, nowNs)
    );
  }

  retryFailed(
    subSlot: number,
    failedIds: string[],
    projects: Project[],
    fetchImpl: typeof fetch,
    nowMs: number,
    nowNs: bigint
  ): Promise<SlotLoad> {
    this.retryRequests += 1;
    const ids = [...new Set(failedIds)].sort();
    return this.get(this.slots, `r:${subSlot}:${ids.join(",")}`, () =>
      this.loader(projects, ids, fetchImpl, nowMs, nowNs)
    );
  }

  peekRetry(subSlot: number, failedIds: string[]): Promise<SlotLoad | null> {
    const ids = [...new Set(failedIds)].sort();
    const existing = this.slots.get(`r:${subSlot}:${ids.join(",")}`);
    if (!existing) return Promise.resolve(null);
    return existing.catch(() => null);
  }

  setSlot(slot: number, load: SlotLoad): void {
    this.slots.set(`s:${slot}`, Promise.resolve(load));
  }

  setRetry(subSlot: number, ids: string[], load: SlotLoad): void {
    this.slots.set(`r:${subSlot}:${[...new Set(ids)].sort().join(",")}`, Promise.resolve(load));
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

export class FakeLastGoodStore implements LastGoodStore {
  value: unknown = null;
  reads = 0;
  writes = 0;
  failRead = false;
  failWrite = false;
  hangRead = false;
  hangWrite = false;
  written: unknown[] = [];

  constructor(initial?: unknown) {
    if (initial !== undefined) this.value = clone(initial);
  }

  async read(): Promise<unknown> {
    this.reads += 1;
    if (this.hangRead) return await never();
    if (this.failRead) throw new Error("store down");
    return clone(this.value);
  }

  async write(value: unknown, timeoutMs?: number): Promise<boolean> {
    void timeoutMs;
    this.writes += 1;
    if (this.hangWrite) return await never();
    if (this.failWrite) return false;
    this.value = clone(value);
    this.written.push(clone(value));
    return true;
  }
}
