# Showcase reader tests

One command, no new dependencies:

```sh
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import ./tests/showcase/loader.mjs --test tests/showcase/*.test.ts
```

## Design covered

- Shared answer is Next's data cache keyed by a 30-minute time slot: one
  `load(slot)` does 7 GitHub GETs once and returns per-project `{ok, record}`
  plus `fetched_at`; failure values are cached too. Failed projects get one
  retry per 10-minute sub-slot (cached by sub-slot and failed ids), skipped in
  the sub-slot that already ran the slot load. Rate-limited failures do not
  retry. Each GitHub pass is capped at 20 GETs.
- Metadata always comes from the committed snapshot. Records from the store,
  cache or GitHub are validated strictly on every read; bad links, extra
  fields or future-dated values (more than 5 minutes ahead) are ignored, and
  the next good write replaces the whole last-good record.
- Merge: newest wins by release `published_at` then numeric id; an equal
  release id never changes anything already known. Everything read/served goes
  into instance memory first, so one instance never returns an older release.
- Last good is snapshot + memory + one plain `kvGet`/`kvSet` key (best effort,
  own 400 ms limit, no lock). Directly before writing, memory and a fresh store
  read are merged (newest wins); a null read (empty or failed) writes only if
  every project loaded fine. Writes happen only when the merged result changed.
  Accepted limitations: (a) a brand-new instance can see older data only while
  both GitHub/shared cache and the store fail; it heals by itself; (b) two
  server processes that both start cold in the same second may each fetch once
  (14 GETs in that slot). Within one process, page and API share one global
  in-flight slot load.
- The Next cache callback has a constant `toString` ("showcase-slot" /
  "showcase-retry") so the page and API bundles share one data-cache key.
  Memos keep only the current and previous slot; cached fetch times must lie in
  their own slot/sub-slot window plus the 2.5 s budget and background limit.
  Once any answer in a slot is 403/429, retries in that slot stop (shared cache
  peek + instance memory); the peek is raced against the request deadline.
- Every wait inside getShowcase is bounded by the single 2.2 s inner deadline
  (plus 400 ms store-call limits) so the whole answer stays under 2.5 s.
- Backup writes run in one process-wide queue on globalThis (shared by the page
  and API bundles through one state key). Process-wide memory feeds the queue;
  the next write starts only after the previous store write really settles and
  builds the newest of memory + a fresh store read; waiting writes collapse to
  one. Visitors never wait for the queue (it runs through Next `after`).
- Public `stale_reason` is only one of the fixed words.

## Files

- `parity.test.ts`: replays `recorded/parity.json`, the outputs recorded from
  the Blood reader at `showcase-feed` commit `af08fd0`, for all 30 synthetic
  and real fixture scenarios.
- `rules.test.ts`: pure contract checks (unchanged Blood rules and snapshot).
- `reader.test.ts`: slot sharing, sub-slot retries, simulated-hour call
  budgets, memory-first no-regression, poisoned store/cache, equal-id merge,
  time limits, fixed stale words and request cap.
- `mockFetch.ts` / `mockCache.ts`: offline GitHub, shared slot cache and
  last-good key fakes.
- `route.test.ts`: `GET /api/showcase` returns the same object as server render
  with `Cache-Control: no-store` and ignores fixture-looking queries.
- `fixtures/`: test-only fixtures copied from `showcase-feed/fixtures` plus
  extra previous-snapshot/allowlist cases.

Tests use only injected fake fetches/caches/stores; they never contact GitHub
or write a real store.
