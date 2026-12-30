# Real release fixture: BloodDrop v0.28.0 -> v0.29.0

Adds to (never replaces) the synthetic `v0.30.0-rc.1` fixtures. Existing fixtures are byte-identical.

## Capture

Captured once from public GitHub with the existing unauthenticated `fetch.sh` (no sign-in, no tokens):

```sh
grep '^blooddrop	' showcase-feed/allowlist.tsv > blooddrop-allowlist.tsv
./showcase-feed/fetch.sh blooddrop-allowlist.tsv raw
```

- `raw/blooddrop.repo.json` — repo metadata as returned.
- `raw/blooddrop.releases.json` — release list as returned (2 releases):
  - `502896920` `v0.28.0`, stable (`prerelease: false`), published `2026-12-29T19:19:54Z`, author `Solvely-Colin`
  - `503010152` `v0.29.0`, stable (`prerelease: false`), published `2026-12-29T20:51:08Z`, author `github-actions[bot]`
- `raw-derived-before/blooddrop.releases.json` — **derived**, not fetched: the same real list with the `503010152` (`v0.29.0`) entry removed, leaving only `502896920` (`v0.28.0`).

The feed does not decode `author` (unknown fields are ignored), so the bot-published v0.29.0 counts the same as a human-published release.

## Fixtures and fixed times

Other projects use the offline `fixtures/base/raw` data; only BloodDrop's raw files are real.

- `real-before.json` — built with `--now 2026-12-29T20:00:00Z` (after v0.28.0 published `19:19:54Z`, before v0.29.0), derived-before raw, no previous file. BloodDrop current release: `502896920` `v0.28.0`, `previous_tag: null`, `highlight: "new"`.
- `real-after.json` — built with `--now 2026-12-29T21:30:00Z` (after v0.29.0 published `20:51:08Z`), real raw as returned, with `real-before.json` as previous. BloodDrop: `503010152` `v0.29.0`, `previous_tag: "v0.28.0"`, `highlight: "new"`.
- `real-before` -> `real-after` projects differ only in BloodDrop's `release` and `previous_tag` (highlight stays `"new"`; top-level `generated_at`/`refreshed_at` differ because each fixture has its own fixed `--now`). Every other project is identical.
- First run with no previous file and the real raw at `--now 2026-12-29T21:30:00Z` shows `v0.29.0` (`503010152`) as current with `previous_tag: null`.
- Identical second refresh: same release id, `previous_tag` stays `v0.28.0`, highlight unchanged, every project identical. At the same fixed `--now` the showcase bytes are identical; at a later fixed `--now` only top-level `generated_at`/`refreshed_at` bytes differ (status `updated_at` and `showcase_sha256` change with them).
