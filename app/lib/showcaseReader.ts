// Live showcase release reader for colin.place (slot-cached, no store lock).
//
// Metadata (name, tagline, status, source/home links, slot, order, archived)
// always comes from the committed snapshot. Shared answers come from Next's
// data cache keyed by a 30-minute time slot: load(slot) does 7 GitHub GETs once
// and returns per-project {ok, record} plus fetched_at; failure values are
// cached too. Failed projects get one retry per 10-minute sub-slot. The plain
// existing kvGet/kvSet key is a best-effort last-good backup (own 400 ms
// limit, no lock). One instance never returns an older release than it has
// already served/read; everything valid read goes into memory first. A brand
// new instance can see older data only while both the shared cache/GitHub and
// the last-good store fail; it heals on the next good slot or store write.

import {
  NEW_NS,
  RECENT_NS,
  SHOWCASE_SCHEMA,
  decodeReleases,
  parseUtcMs,
  parseUtcNs,
  selectRelease,
  validateReleaseUrl,
  type Project,
  type Release,
  type Showcase,
} from "./showcaseRules";
import { SHOWCASE_SNAPSHOT } from "./showcaseSnapshot";

export const SHOWCASE_CACHE_TTL_MS = 30 * 60 * 1000;
export const SHOWCASE_WAIT_BUDGET_MS = 2200; // leaves real slack under the 2.5 s total
export const SHOWCASE_STORE_TIMEOUT_MS = 400;
export const SHOWCASE_BACKUP_WRITE_TIMEOUT_MS = 5000;
export const SHOWCASE_BACKUP_QUEUE_WAIT_MS = 6000;
export const SHOWCASE_FETCH_TIMEOUT_MS = 5000;
export const SHOWCASE_REFRESH_COOLDOWN_MS = 10 * 60 * 1000;
export const SHOWCASE_MAX_REQUESTS_PER_REFRESH = 20;
export const SLOT_MS = 30 * 60 * 1000;
export const SUB_SLOT_MS = 10 * 60 * 1000;
export const FUTURE_SKEW_MS = 5 * 60 * 1000;
export const SLOT_FETCH_GRACE_MS = SHOWCASE_WAIT_BUDGET_MS + SHOWCASE_FETCH_TIMEOUT_MS;
export const SHOWCASE_STALE_REASONS = [
  "update-pending",
  "partial",
  "rate-limited",
  "unavailable",
] as const;
export type ShowcaseStaleReason = (typeof SHOWCASE_STALE_REASONS)[number];

export interface ReleaseRecord {
  release: Release | null;
  previous_tag: string | null;
  highlight: "new" | "recent" | "none";
  checked_at: number;
}

export interface SlotProjectResult {
  ok: boolean;
  record: Release | null;
  rateLimited: boolean;
  resetAtMs: number | null;
}

export interface SlotLoad {
  fetched_at: number;
  projects: Record<string, SlotProjectResult>;
}

export interface SharedSlotCache {
  loadSlot(
    slot: number,
    projects: Project[],
    fetchImpl: typeof fetch,
    nowMs: number,
    nowNs: bigint
  ): Promise<SlotLoad>;
  retryFailed(
    subSlot: number,
    failedIds: string[],
    projects: Project[],
    fetchImpl: typeof fetch,
    nowMs: number,
    nowNs: bigint
  ): Promise<SlotLoad>;
  peekRetry?(subSlot: number, failedIds: string[]): Promise<SlotLoad | null>;
  memoSize?(): number;
}

export interface LastGoodStore {
  read(): Promise<unknown>;
  write(value: unknown, timeoutMs?: number): Promise<boolean>;
}

export interface ShowcaseReaderOptions {
  fetchImpl?: typeof fetch;
  stateKey?: string;
  sharedCache?: SharedSlotCache;
  lastGoodStore?: LastGoodStore | null;
  snapshot?: Showcase;
  now?: () => number;
  waitBudgetMs?: number;
  scheduleBackground?: (promise: Promise<unknown>) => void;
}

export interface ShowcaseReader {
  getShowcase(): Promise<Showcase>;
}

const RECORD_KEYS = ["release", "previous_tag", "highlight", "checked_at"];
const RELEASE_KEYS = ["id", "tag", "name", "published_at", "url", "prerelease"];

function isRecordObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasExactKeys(obj: Record<string, unknown>, keys: string[]): boolean {
  const own = Object.keys(obj);
  if (own.length !== keys.length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return false;
  }
  return true;
}

function formatUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19) + "Z";
}

export function isFixedUtcDate(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text);
}

function tagValid(tag: string): boolean {
  return (
    tag.length > 0 &&
    tag.trim() !== "" &&
    tag !== "." &&
    tag !== ".." &&
    !tag.includes("/")
  );
}

function cloneRelease(release: Release | null): Release | null {
  return release === null ? null : { ...release };
}

function cloneRecord(record: ReleaseRecord): ReleaseRecord {
  return {
    release: cloneRelease(record.release),
    previous_tag: record.previous_tag,
    highlight: record.highlight,
    checked_at: record.checked_at,
  };
}

function canonicalRecord(record: ReleaseRecord): string {
  return JSON.stringify(record);
}

function parseUtcMsSafe(text: string): number | null {
  try {
    return parseUtcMs(text, "timestamp");
  } catch {
    return null;
  }
}

function highlightFor(release: Release, nowNs: bigint): "new" | "recent" | "none" {
  const ageNs = nowNs - parseUtcNs(release.published_at, "release published_at");
  if (ageNs <= NEW_NS) return "new";
  if (ageNs <= RECENT_NS) return "recent";
  return "none";
}

function releaseNewer(incoming: Release, known: Release): boolean {
  if (incoming.id === known.id) return false;
  const incMs = parseUtcMsSafe(incoming.published_at);
  const knownMs = parseUtcMsSafe(known.published_at);
  if (incMs !== null && knownMs !== null && incMs !== knownMs) {
    return incMs > knownMs;
  }
  return incoming.id > known.id;
}

/// Newest wins by published_at then id; an equal id never changes anything
/// already known.
function mergeKnownRecord(known: ReleaseRecord, incoming: ReleaseRecord): ReleaseRecord {
  if (incoming.release === null) return cloneRecord(known);
  if (known.release === null) return cloneRecord(incoming);
  if (incoming.release.id === known.release.id) return cloneRecord(known);
  if (!releaseNewer(incoming.release, known.release)) return cloneRecord(known);
  return cloneRecord(incoming);
}

function validateReleaseObject(
  project: Project,
  raw: unknown,
  nowMs: number
): Release | null | "invalid" {
  if (raw === null) return null;
  if (!isRecordObj(raw) || !hasExactKeys(raw, RELEASE_KEYS)) return "invalid";
  if (
    typeof raw.id !== "number" ||
    !Number.isInteger(raw.id) ||
    raw.id <= 0 ||
    raw.id > Number.MAX_SAFE_INTEGER ||
    typeof raw.tag !== "string" ||
    typeof raw.name !== "string" ||
    raw.name.trim() === "" ||
    typeof raw.published_at !== "string" ||
    typeof raw.url !== "string" ||
    typeof raw.prerelease !== "boolean"
  ) {
    return "invalid";
  }
  if (!isFixedUtcDate(raw.published_at)) return "invalid";
  const publishedMs = parseUtcMsSafe(raw.published_at);
  if (publishedMs === null || publishedMs > nowMs + FUTURE_SKEW_MS) return "invalid";
  try {
    validateReleaseUrl(project.repo, raw.tag, raw.url);
  } catch {
    return "invalid";
  }
  return {
    id: raw.id,
    tag: raw.tag,
    name: raw.name,
    published_at: raw.published_at,
    url: raw.url,
    prerelease: raw.prerelease,
  };
}

/// Strict validation of a stored/cached release record. Future-dated values
/// (more than 5 minutes ahead) are ignored.
export function validateReleaseRecord(
  project: Project,
  raw: unknown,
  nowMs: number
): ReleaseRecord | null {
  if (!isRecordObj(raw) || !hasExactKeys(raw, RECORD_KEYS)) return null;
  const limitMs = nowMs + FUTURE_SKEW_MS;
  const checked = raw.checked_at;
  if (
    typeof checked !== "number" ||
    !Number.isInteger(checked) ||
    checked < 0 ||
    checked > limitMs
  ) {
    return null;
  }
  const highlight = raw.highlight;
  if (highlight !== "new" && highlight !== "recent" && highlight !== "none") return null;
  const previousTag = raw.previous_tag;
  if (!(previousTag === null || (typeof previousTag === "string" && tagValid(previousTag)))) {
    return null;
  }
  const release = validateReleaseObject(project, raw.release, nowMs);
  if (release === "invalid") return null;
  if (release === null) {
    if (previousTag !== null || highlight !== "none") return null;
    return { release: null, previous_tag: null, highlight: "none", checked_at: checked };
  }
  return { release, previous_tag: previousTag, highlight, checked_at: checked };
}

function validateStoredLastGood(
  raw: unknown,
  snapshot: Showcase,
  nowMs: number
): Map<string, ReleaseRecord> {
  const out = new Map<string, ReleaseRecord>();
  if (!isRecordObj(raw) || raw.schema !== 1 || !isRecordObj(raw.records)) return out;
  for (const p of snapshot.projects) {
    if (p.kind !== "creator") continue;
    const record = validateReleaseRecord(p, raw.records[p.id], nowMs);
    if (record !== null) out.set(p.id, record);
  }
  return out;
}

function snapshotRecord(show: Showcase, p: Project): ReleaseRecord {
  const checkedAt = parseUtcMsSafe(show.refreshed_at) ?? 0;
  return {
    release: cloneRelease(p.release),
    previous_tag: p.previous_tag,
    highlight:
      p.highlight === "new" || p.highlight === "recent" || p.highlight === "none"
        ? p.highlight
        : "none",
    checked_at: checkedAt,
  };
}

function publicShowcase(
  snapshot: Showcase,
  records: Map<string, ReleaseRecord>,
  generatedAt: string,
  stale: boolean,
  staleReason: ShowcaseStaleReason | null
): Showcase {
  const projects: Project[] = snapshot.projects.map((p) => {
    const record = records.get(p.id);
    return {
      id: p.id,
      name: p.name,
      repo: p.repo,
      kind: p.kind,
      archived: p.archived,
      tagline: p.tagline,
      status: p.status,
      source_url: p.source_url,
      home_url: p.home_url,
      release: record ? cloneRelease(record.release) : null,
      previous_tag: record ? record.previous_tag : null,
      highlight: record ? record.highlight : "none",
      slot: p.slot,
      orbit: { ...p.orbit },
    };
  });
  let maxChecked = 0;
  for (const record of records.values()) {
    if (record.checked_at > maxChecked) maxChecked = record.checked_at;
  }
  return {
    schema: SHOWCASE_SCHEMA,
    generated_at: generatedAt,
    refreshed_at: maxChecked > 0 ? formatUtc(maxChecked) : snapshot.refreshed_at,
    stale,
    stale_reason: stale ? (staleReason ?? "update-pending") : null,
    projects,
  };
}

function raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  if (ms <= 0) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return raceWithTimeout(promise, ms).then((value) =>
    value === null ? fallback : value
  );
}

export function githubReleasesUrl(repo: string): string {
  return `https://api.github.com/repos/${repo}/releases?per_page=100&page=1`;
}

export function parseRateLimitReset(
  status: number,
  headers: Headers,
  nowMs: number
): { rateLimited: boolean; resetAtMs: number | null } {
  if (status !== 403 && status !== 429) return { rateLimited: false, resetAtMs: null };
  let resetAtMs: number | null = null;
  const resetHeader = headers.get("x-ratelimit-reset");
  if (resetHeader !== null && /^\d+$/.test(resetHeader.trim())) {
    resetAtMs = Number(resetHeader.trim()) * 1000;
  }
  const retryHeader = headers.get("retry-after");
  if (retryHeader !== null && /^\d+$/.test(retryHeader.trim())) {
    const retryMs = nowMs + Number(retryHeader.trim()) * 1000;
    resetAtMs = resetAtMs === null ? retryMs : Math.max(resetAtMs, retryMs);
  }
  return { rateLimited: true, resetAtMs };
}

function failedProject(): SlotProjectResult {
  return { ok: false, record: null, rateLimited: false, resetAtMs: null };
}

async function fetchProjectReleases(
  project: Project,
  fetchImpl: typeof fetch,
  nowMs: number,
  nowNs: bigint
): Promise<SlotProjectResult> {
  const url = githubReleasesUrl(project.repo);
  const init: RequestInit = {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "colin-place-showcase-reader",
    },
    redirect: "manual",
    cache: "no-store",
  };
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    init.signal = AbortSignal.timeout(SHOWCASE_FETCH_TIMEOUT_MS);
  }
  try {
    const res = await fetchImpl(url, init);
    const body = await res.text();
    if (res.status !== 200) {
      const limited = parseRateLimitReset(res.status, res.headers, nowMs);
      return {
        ok: false,
        record: null,
        rateLimited: limited.rateLimited,
        resetAtMs: limited.resetAtMs,
      };
    }
    const rels = decodeReleases(body, project.id);
    const selection = selectRelease(rels, project.repo, nowNs, project.id);
    if (selection.chosen === null) {
      return { ok: true, record: null, rateLimited: false, resetAtMs: null };
    }
    if (!isFixedUtcDate(selection.chosen.published_at)) return failedProject();
    return {
      ok: true,
      record: {
        id: selection.chosen.id,
        tag: selection.chosen.tag,
        name: selection.chosen.name,
        published_at: selection.chosen.published_at,
        url: selection.chosen.url,
        prerelease: selection.chosen.prerelease,
      },
      rateLimited: false,
      resetAtMs: null,
    };
  } catch {
    return failedProject();
  }
}

/// One capped GitHub pass (one releases page per creator project).
export async function loadFromGithub(
  projects: Project[],
  onlyIds: string[] | null,
  fetchImpl: typeof fetch,
  nowMs: number,
  nowNs: bigint
): Promise<SlotLoad> {
  const wanted = onlyIds === null ? null : new Set(onlyIds);
  const targets = projects.filter(
    (p) => p.kind === "creator" && (wanted === null || wanted.has(p.id))
  );
  let calls = 0;
  const results: Record<string, SlotProjectResult> = {};
  await Promise.all(
    targets.map(async (project) => {
      if (calls >= SHOWCASE_MAX_REQUESTS_PER_REFRESH) {
        results[project.id] = failedProject();
        return;
      }
      calls += 1;
      results[project.id] = await fetchProjectReleases(project, fetchImpl, nowMs, nowNs);
    })
  );
  return { fetched_at: nowMs, projects: results };
}

function emptySlotLoad(nowMs: number): SlotLoad {
  return { fetched_at: nowMs, projects: {} };
}

/// Per-instance memory cache with the same keying as the Next data cache.
export function createMemorySlotCache(): SharedSlotCache {
  const memo = new Map<string, { slot: number; promise: Promise<SlotLoad> }>();
  function prune(currentSlot: number): void {
    for (const [key, entry] of memo) {
      if (entry.slot < currentSlot - 1) memo.delete(key);
    }
  }
  function run(
    key: string,
    slot: number,
    fn: () => Promise<SlotLoad>
  ): Promise<SlotLoad> {
    prune(slot);
    const existing = memo.get(key);
    if (existing) return existing.promise;
    const promise = Promise.resolve()
      .then(fn)
      .catch(() => emptySlotLoad(0));
    memo.set(key, { slot, promise });
    return promise;
  }
  return {
    loadSlot(slot, projects, fetchImpl, nowMs, nowNs) {
      return run(`s:${slot}`, slot, () =>
        loadFromGithub(projects, null, fetchImpl, nowMs, nowNs)
      );
    },
    retryFailed(subSlot, failedIds, projects, fetchImpl, nowMs, nowNs) {
      const ids = [...new Set(failedIds)].sort();
      const slot = Math.floor((subSlot * SUB_SLOT_MS) / SLOT_MS);
      return run(`r:${subSlot}:${ids.join(",")}`, slot, () =>
        loadFromGithub(projects, ids, fetchImpl, nowMs, nowNs)
      );
    },
    peekRetry(subSlot, failedIds) {
      const ids = [...new Set(failedIds)].sort();
      const entry = memo.get(`r:${subSlot}:${ids.join(",")}`);
      if (!entry) return Promise.resolve(null);
      return entry.promise.catch(() => null);
    },
    memoSize() {
      return memo.size;
    },
  };
}

function slotFetchedAt(
  load: SlotLoad,
  windowStartMs: number,
  windowEndMs: number,
  nowMs: number
): number | null {
  if (!isRecordObj(load) || !isRecordObj(load.projects)) return null;
  const fetched = load.fetched_at;
  if (
    typeof fetched !== "number" ||
    !Number.isFinite(fetched) ||
    fetched <= 0 ||
    fetched < windowStartMs ||
    fetched > windowEndMs + SLOT_FETCH_GRACE_MS ||
    fetched > nowMs + FUTURE_SKEW_MS
  ) {
    return null;
  }
  return fetched;
}

function readSlotProject(
  project: Project,
  load: SlotLoad,
  nowMs: number
): SlotProjectResult {
  if (!isRecordObj(load.projects)) return failedProject();
  const raw = load.projects[project.id];
  if (!isRecordObj(raw) || typeof raw.ok !== "boolean") return failedProject();
  if (raw.ok) {
    const release = validateReleaseObject(project, raw.record, nowMs);
    if (release === "invalid") return failedProject();
    return { ok: true, record: release, rateLimited: false, resetAtMs: null };
  }
  const rateLimited = raw.rateLimited === true;
  const resetAtMs =
    typeof raw.resetAtMs === "number" &&
    Number.isFinite(raw.resetAtMs) &&
    raw.resetAtMs > 0
      ? raw.resetAtMs
      : null;
  return { ok: false, record: null, rateLimited, resetAtMs };
}

function recordsSignature(
  snapshot: Showcase,
  records: Map<string, ReleaseRecord>
): string {
  const parts: string[] = [];
  for (const p of snapshot.projects) {
    if (p.kind !== "creator") continue;
    const record = records.get(p.id);
    parts.push(`${p.id}:${record ? canonicalRecord(record) : ""}`);
  }
  return parts.join("|");
}

function storedWrapper(
  snapshot: Showcase,
  records: Map<string, ReleaseRecord>
): { schema: 1; records: Record<string, ReleaseRecord> } {
  const out: Record<string, ReleaseRecord> = {};
  for (const p of snapshot.projects) {
    if (p.kind !== "creator") continue;
    const record = records.get(p.id);
    if (record) out[p.id] = cloneRecord(record);
  }
  return { schema: 1, records: out };
}

interface ProcessWriteQueue {
  running: boolean;
  pending: boolean;
  pendingAllowNull: boolean;
  nowMs: number;
  current: Promise<void> | null;
}

interface ProcessState {
  memory: Map<string, ReleaseRecord>;
  queue: ProcessWriteQueue;
  lastWrittenSignature: string | null;
}

const PROCESS_STATE_KEY = Symbol.for("colin.place.showcase.process-state.v1");
const storeIds = new WeakMap<object, number>();
let nextStoreId = 1;

function storeIdentity(store: LastGoodStore): string {
  const object = store as unknown as object;
  let id = storeIds.get(object);
  if (id === undefined) {
    id = nextStoreId;
    nextStoreId += 1;
    storeIds.set(object, id);
  }
  return `store:${id}`;
}

function processStates(): Map<string, ProcessState> {
  const holder = globalThis as unknown as Record<
    symbol,
    Map<string, ProcessState> | undefined
  >;
  if (!holder[PROCESS_STATE_KEY]) holder[PROCESS_STATE_KEY] = new Map();
  return holder[PROCESS_STATE_KEY] as Map<string, ProcessState>;
}

function processStateFor(key: string): ProcessState {
  const states = processStates();
  let state = states.get(key);
  if (!state) {
    state = {
      memory: new Map<string, ReleaseRecord>(),
      queue: {
        running: false,
        pending: false,
        pendingAllowNull: false,
        nowMs: 0,
        current: null,
      },
      lastWrittenSignature: null,
    };
    states.set(key, state);
  }
  return state;
}

/// Test helper: wait until all queued backup writes in this process settle.
export async function flushShowcaseWrites(): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    const states = [...processStates().values()];
    const active = states.filter((s) => s.queue.running || s.queue.pending);
    if (active.length === 0) return;
    await Promise.all(
      active.map(async (s) => {
        if (s.queue.current) await s.queue.current.catch(() => undefined);
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

export function createShowcaseReader(options: ShowcaseReaderOptions = {}): ShowcaseReader {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sharedCache = options.sharedCache ?? createMemorySlotCache();
  const lastGoodStore = options.lastGoodStore ?? null;
  const snapshot = options.snapshot ?? SHOWCASE_SNAPSHOT;
  const nowFn = options.now ?? (() => Date.now());
  const waitBudgetMs = options.waitBudgetMs ?? SHOWCASE_WAIT_BUDGET_MS;
  const scheduleBackground =
    options.scheduleBackground ??
    ((promise: Promise<unknown>) => {
      void promise.catch(() => undefined);
    });

  const baseline = new Map<string, ReleaseRecord>();
  // Process-wide memory when a store/state key exists (page and API bundles
  // share it); per-instance memory when there is no store.
  const stateKey =
    options.stateKey ??
    (lastGoodStore
      ? `${snapshot.refreshed_at}|${storeIdentity(lastGoodStore)}`
      : null);
  const processState = stateKey ? processStateFor(stateKey) : null;
  const memoryRecords = processState
    ? processState.memory
    : new Map<string, ReleaseRecord>();
  const projectById = new Map<string, Project>();
  const creators: Project[] = [];
  for (const p of snapshot.projects) {
    projectById.set(p.id, p);
    const record = snapshotRecord(snapshot, p);
    baseline.set(p.id, record);
    if (!memoryRecords.has(p.id)) memoryRecords.set(p.id, cloneRecord(record));
    if (p.kind === "creator") creators.push(p);
  }
  let rateLimitedSlot: number | null = null;

  function remember(id: string, record: ReleaseRecord): void {
    const existing = memoryRecords.get(id);
    if (existing === undefined) {
      memoryRecords.set(id, cloneRecord(record));
      return;
    }
    const merged = mergeKnownRecord(existing, record);
    memoryRecords.set(id, cloneRecord(merged));
  }

  function knownWithStored(
    stored: Map<string, ReleaseRecord>
  ): Map<string, ReleaseRecord> {
    const known = new Map<string, ReleaseRecord>();
    for (const p of snapshot.projects) {
      const memory = memoryRecords.get(p.id) ?? baseline.get(p.id);
      if (!memory) continue;
      const fromStore = stored.get(p.id);
      const merged = fromStore ? mergeKnownRecord(memory, fromStore) : memory;
      known.set(p.id, cloneRecord(merged));
      remember(p.id, merged);
    }
    return known;
  }

  function applySlotResult(
    known: Map<string, ReleaseRecord>,
    project: Project,
    result: SlotProjectResult,
    fetchedAt: number,
    nowNs: bigint
  ): void {
    if (!result.ok || result.record === null) return;
    const existing = known.get(project.id);
    if (!existing) return;
    const release = result.record;
    if (existing.release !== null) {
      if (existing.release.id === release.id) return;
      if (!releaseNewer(release, existing.release)) return;
    }
    const candidate: ReleaseRecord = {
      release: cloneRelease(release),
      previous_tag: existing.release ? existing.release.tag : null,
      highlight: highlightFor(release, nowNs),
      checked_at: fetchedAt,
    };
    const merged = mergeKnownRecord(existing, candidate);
    known.set(project.id, cloneRecord(merged));
    remember(project.id, merged);
  }

  async function readStoredRecords(
    deadline: number,
    nowMs: number
  ): Promise<{ ok: boolean; isNull: boolean; records: Map<string, ReleaseRecord> }> {
    if (!lastGoodStore) return { ok: false, isNull: true, records: new Map() };
    const timeout = Math.min(
      SHOWCASE_STORE_TIMEOUT_MS,
      Math.max(0, deadline - Date.now())
    );
    const reply = await withTimeout(
      Promise.resolve(lastGoodStore.read()).then(
        (value) => ({ ok: true as const, value }),
        () => ({ ok: false as const, value: null })
      ),
      timeout,
      { ok: false as const, value: null }
    );
    if (!reply.ok || reply.value === null || reply.value === undefined) {
      // kvGet returns null for both "empty" and "failed".
      return { ok: reply.ok, isNull: true, records: new Map() };
    }
    return {
      ok: true,
      isNull: false,
      records: validateStoredLastGood(reply.value, snapshot, nowMs),
    };
  }

  // Directly before writing, merge this instance's memory AND a fresh store
  // read (newest wins). Skip if nothing is newer; when the fresh read is null
  // (empty or failed kvGet), write only if every project loaded fine.
  async function runQueuedWrite(allowNull: boolean): Promise<void> {
    if (!lastGoodStore || !processState) return;
    const nowMs = processState.queue.nowMs;
    const fresh = await readStoredRecords(
      Date.now() + SHOWCASE_STORE_TIMEOUT_MS,
      nowMs
    );
    const merged = new Map<string, ReleaseRecord>();
    for (const p of snapshot.projects) {
      const memory = processState.memory.get(p.id) ?? baseline.get(p.id);
      if (!memory) continue;
      const fromStore = fresh.records.get(p.id);
      const newest = fromStore ? mergeKnownRecord(memory, fromStore) : memory;
      merged.set(p.id, cloneRecord(newest));
      remember(p.id, newest);
    }
    const mergedSig = recordsSignature(snapshot, merged);
    if (fresh.isNull) {
      if (!allowNull) return;
      if (mergedSig === processState.lastWrittenSignature) return;
    } else {
      const freshSig = recordsSignature(snapshot, fresh.records);
      if (mergedSig === freshSig) {
        processState.lastWrittenSignature = freshSig;
        return;
      }
    }
    // Await real settlement, but cap the wait so a store that ignores the
    // 5 s abort cannot block the queue forever; the queue then carries on with
    // the newest memory data.
    const writePromise = Promise.resolve(
      lastGoodStore.write(
        storedWrapper(snapshot, merged),
        SHOWCASE_BACKUP_WRITE_TIMEOUT_MS
      )
    ).then(
      (value) => value,
      () => false
    );
    const ok = await withTimeout(
      writePromise,
      SHOWCASE_BACKUP_QUEUE_WAIT_MS,
      false
    );
    if (ok) processState.lastWrittenSignature = mergedSig;
  }

  function scheduleQueuedWrite(
    allowNull: boolean,
    queueNowMs: number
  ): void {
    if (!processState || !lastGoodStore) return;
    const queue = processState.queue;
    queue.nowMs = Math.max(queue.nowMs, queueNowMs);
    queue.pending = true;
    if (allowNull) queue.pendingAllowNull = true;
    if (queue.running) return;
    queue.running = true;
    const loop = (async () => {
      try {
        while (queue.pending) {
          queue.pending = false;
          const allow = queue.pendingAllowNull;
          queue.pendingAllowNull = false;
          try {
            await runQueuedWrite(allow);
          } catch {
            // best-effort backup write
          }
        }
      } finally {
        queue.running = false;
        queue.current = null;
      }
    })();
    queue.current = loop;
    scheduleBackground(loop);
  }

  // Visitor answer: merge memory + fresh store read (newest wins); the actual
  // backup write is queued in the background after the response context.
  async function syncLastGood(
    deadline: number,
    known: Map<string, ReleaseRecord>,
    allProjectsOk: boolean
  ): Promise<Map<string, ReleaseRecord>> {
    const syncNowMs = Math.floor(nowFn() / 1000) * 1000;
    const fresh = lastGoodStore
      ? await readStoredRecords(deadline, syncNowMs)
      : { ok: false, isNull: true, records: new Map<string, ReleaseRecord>() };
    const merged = new Map<string, ReleaseRecord>();
    for (const p of snapshot.projects) {
      const fromKnown = known.get(p.id);
      const fromMemory = memoryRecords.get(p.id);
      let local =
        fromKnown && fromMemory
          ? mergeKnownRecord(fromKnown, fromMemory)
          : fromKnown ?? fromMemory ?? baseline.get(p.id);
      if (!local) continue;
      const fromStore = fresh.records.get(p.id);
      if (fromStore) local = mergeKnownRecord(local, fromStore);
      merged.set(p.id, cloneRecord(local));
      remember(p.id, local);
    }
    if (!lastGoodStore || !processState) return merged;
    const mergedSig = recordsSignature(snapshot, merged);
    if (fresh.isNull) {
      if (!allProjectsOk) return merged;
      if (mergedSig === processState.lastWrittenSignature) return merged;
    } else {
      const freshSig = recordsSignature(snapshot, fresh.records);
      if (mergedSig === freshSig) {
        processState.lastWrittenSignature = freshSig;
        return merged;
      }
    }
    scheduleQueuedWrite(allProjectsOk, syncNowMs);
    return merged;
  }

  async function getShowcase(): Promise<Showcase> {
    const started = Date.now();
    const deadline = started + waitBudgetMs;
    let known = knownWithStored(new Map());
    let nowText = snapshot.generated_at;
    try {
      const nowMs = Math.floor(nowFn() / 1000) * 1000;
      nowText = formatUtc(nowMs);
      const nowNs = parseUtcNs(nowText, "now");
      const slot = Math.floor(nowMs / SLOT_MS);
      const subSlot = Math.floor(nowMs / SUB_SLOT_MS);
      const slotStart = slot * SLOT_MS;
      const slotEnd = slotStart + SLOT_MS;
      const subStart = subSlot * SUB_SLOT_MS;
      const subEnd = subStart + SUB_SLOT_MS;

      const slotPromise = Promise.resolve()
        .then(() => sharedCache.loadSlot(slot, snapshot.projects, fetchImpl, nowMs, nowNs))
        .catch(() => emptySlotLoad(nowMs));
      const storedReply = await readStoredRecords(deadline, nowMs);
      known = knownWithStored(storedReply.records);

      const failures = new Set<string>();
      const retryable = new Set<string>();
      let anySuccess = false;
      let anyRateLimited = false;
      let mainFetchedAt: number | null = null;
      const slotLoad = await raceWithTimeout(slotPromise, deadline - Date.now());
      const mainTimedOut = slotLoad === null;
      if (mainTimedOut) {
        scheduleBackground(slotPromise);
      } else {
        const fetchedAt = slotFetchedAt(slotLoad, slotStart, slotEnd, nowMs);
        if (fetchedAt === null) {
          for (const p of creators) {
            failures.add(p.id);
            retryable.add(p.id);
          }
        } else {
          mainFetchedAt = fetchedAt;
          for (const p of creators) {
            const result = readSlotProject(p, slotLoad, nowMs);
            if (result.ok) {
              anySuccess = true;
              applySlotResult(known, p, result, fetchedAt, nowNs);
            } else {
              failures.add(p.id);
              if (result.rateLimited) anyRateLimited = true;
              else retryable.add(p.id);
            }
          }
        }
      }
      if (anyRateLimited) rateLimitedSlot = slot;

      let retryPending = false;
      let retryPeekPending = false;
      const fetchedSubSlot =
        mainFetchedAt === null ? null : Math.floor(mainFetchedAt / SUB_SLOT_MS);
      if (!mainTimedOut && retryable.size > 0 && fetchedSubSlot !== subSlot) {
        const ids = [...retryable].sort();
        let blockedByRateLimit = rateLimitedSlot === slot;
        if (!blockedByRateLimit && sharedCache.peekRetry) {
          const firstSubOfSlot = Math.floor((slot * SLOT_MS) / SUB_SLOT_MS);
          for (let s = firstSubOfSlot; s < subSlot; s += 1) {
            const peekPromise = Promise.resolve(
              sharedCache.peekRetry(s, ids)
            ).then(
              (earlier) => ({ earlier }),
              () => ({ earlier: null })
            );
            const peekResult = await raceWithTimeout(
              peekPromise,
              deadline - Date.now()
            );
            if (peekResult === null) {
              retryPeekPending = true;
              scheduleBackground(peekPromise);
              break;
            }
            const earlier = peekResult.earlier;
            if (
              earlier &&
              Object.values(earlier.projects).some(
                (r) => r !== undefined && r.rateLimited === true
              )
            ) {
              blockedByRateLimit = true;
              anyRateLimited = true;
              rateLimitedSlot = slot;
              break;
            }
          }
        }
        if (!blockedByRateLimit && !retryPeekPending) {
          const retryPromise = Promise.resolve()
            .then(() =>
              sharedCache.retryFailed(
                subSlot,
                ids,
                snapshot.projects,
                fetchImpl,
                nowMs,
                nowNs
              )
            )
            .catch(() => emptySlotLoad(nowMs));
          const retryLoad = await raceWithTimeout(retryPromise, deadline - Date.now());
          if (retryLoad === null) {
            retryPending = true;
            scheduleBackground(retryPromise);
          } else {
            const fetchedAt = slotFetchedAt(retryLoad, subStart, subEnd, nowMs);
            if (fetchedAt !== null) {
              for (const id of ids) {
                const project = projectById.get(id);
                if (!project) continue;
                const result = readSlotProject(project, retryLoad, nowMs);
                if (result.ok) {
                  anySuccess = true;
                  failures.delete(id);
                  applySlotResult(known, project, result, fetchedAt, nowNs);
                } else if (result.rateLimited) {
                  anyRateLimited = true;
                  rateLimitedSlot = slot;
                }
              }
            }
          }
        }
      }

      let stale = false;
      let reason: ShowcaseStaleReason | null = null;
      if (mainTimedOut) {
        stale = true;
        reason = "update-pending";
      } else if (failures.size > 0 || retryPending || retryPeekPending) {
        stale = true;
        if (anyRateLimited) reason = "rate-limited";
        else if (retryPeekPending) reason = "update-pending";
        else if (anySuccess) reason = "partial";
        else reason = "unavailable";
      }

      const allProjectsOk = !mainTimedOut && failures.size === 0;
      known = await syncLastGood(deadline, known, allProjectsOk);
      return publicShowcase(snapshot, known, nowText, stale, reason);
    } catch {
      return publicShowcase(snapshot, known, nowText, true, "unavailable");
    }
  }

  return { getShowcase };
}

export function showcaseResponse(data: Showcase): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
