// Pure contract for the colin.place showcase release reader.
//
// This is a TypeScript port of the Blood reader at showcase-feed (af08fd0):
// strict allowlist/previous-snapshot/release validation, repo + numeric
// release id identity, prerelease rules, link allowlist, rollback/outage
// guards, exclusions and the fixed orbit look. It has no imports so the
// parity test can run it directly under Node's test runner.

export interface Release {
  id: number;
  tag: string;
  name: string;
  published_at: string;
  url: string;
  prerelease: boolean;
}

export interface Orbit {
  ring: number;
  angle_deg: number;
  height: number;
  scale: number;
}

export interface Project {
  id: string;
  name: string;
  repo: string;
  kind: string;
  archived: boolean;
  tagline: string;
  status: string;
  source_url: string;
  home_url: string | null;
  release: Release | null;
  previous_tag: string | null;
  highlight: string;
  slot: number;
  orbit: Orbit;
}

export interface Showcase {
  schema: number;
  generated_at: string;
  refreshed_at: string;
  stale: boolean;
  stale_reason: string | null;
  projects: Project[];
}

export interface ExcludedEntry {
  id: string;
  reason: string;
}

export interface AllowEntry {
  id: string;
  name: string;
  repo: string;
  kind: string;
  tagline: string;
  status: string;
  home_url: string | null;
  slot: number;
  tagline_source: string;
}

export interface RawBundle {
  repos: Record<string, string>;
  releases: Record<string, string>;
  excluded: Record<string, string>;
  errors: Record<string, string>;
}

export type BuildOutcome =
  | { ok: true; excluded: ExcludedEntry[]; showcase: Showcase }
  | { ok: false; reason: string; failed_repo: string | null };

interface GhRepo {
  full_name: string;
  private: boolean;
  archived: boolean;
  html_url: string;
}

export interface GhRelease {
  id: number;
  tag_name: string;
  name: string | null;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  html_url: string;
}

export interface Candidate {
  id: number;
  tag: string;
  name: string;
  published_at: string;
  publishedNs: bigint;
  prerelease: boolean;
  url: string;
}

export interface Selection {
  chosen: Candidate | null;
  hasStable: boolean;
}

export type EntryOutcome =
  | { kind: "included"; project: Project }
  | { kind: "excluded"; reason: string };

export class FeedError extends Error {
  failed_repo: string | null;
  constructor(message: string, failed_repo: string | null = null) {
    super(message);
    this.name = "FeedError";
    this.failed_repo = failed_repo;
  }
}

export const SHOWCASE_SCHEMA = 1;
const NANOS_PER_SECOND = BigInt(1000000000);
export const DAY_NS = BigInt(24 * 60 * 60) * NANOS_PER_SECOND;
export const NEW_NS = BigInt(7) * DAY_NS;
export const RECENT_NS = BigInt(45) * DAY_NS;
export const U64_MAX = BigInt("18446744073709551615");

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function nonEmpty(value: string, line: number, what: string): string {
  if (value.trim() === "") {
    throw new FeedError(`allowlist line ${line}: ${what} must not be empty`);
  }
  return value;
}

function validId(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    const ok =
      (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 95;
    if (!ok) return false;
  }
  return true;
}

function validRepo(repo: string): boolean {
  if (repo.length === 0 || repo.includes(" ") || repo.includes("\t")) return false;
  const slash = repo.indexOf("/");
  if (slash <= 0 || slash === repo.length - 1) return false;
  if (repo.indexOf("/", slash + 1) !== -1) return false;
  return true;
}

function cmpBytes(a: string, b: string): number {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i += 1) {
    if (ab[i] !== bb[i]) return ab[i] < bb[i] ? -1 : 1;
  }
  if (ab.length === bb.length) return 0;
  return ab.length < bb.length ? -1 : 1;
}

/// Parse and validate the curated allowlist TSV (same rules/messages as Blood).
export function parseAllowlist(text: string): AllowEntry[] {
  const entries: AllowEntry[] = [];
  const seenIds = new Set<string>();
  const seenRepos = new Set<string>();
  const seenSlots = new Set<number>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const line = lines[i].replace(/\r/g, "");
    if (line === "" || line.startsWith("#")) continue;
    const f = line.split("\t");
    if (f.length !== 9) {
      throw new FeedError(
        `allowlist line ${lineNo}: expected 9 tab-separated fields, got ${f.length}`
      );
    }
    const id = nonEmpty(f[0], lineNo, "id");
    if (!validId(id)) {
      throw new FeedError(`allowlist line ${lineNo}: id must use a-z, 0-9, '-' or '_'`);
    }
    const name = nonEmpty(f[1], lineNo, "name");
    const repo = nonEmpty(f[2], lineNo, "repo");
    if (!validRepo(repo)) {
      throw new FeedError(`allowlist line ${lineNo}: repo must be owner/name`);
    }
    const kind = nonEmpty(f[3], lineNo, "kind");
    if (!(kind === "creator" || kind === "maintainer")) {
      throw new FeedError(`allowlist line ${lineNo}: kind must be creator or maintainer`);
    }
    const tagline = nonEmpty(f[4], lineNo, "tagline");
    const status = nonEmpty(f[5], lineNo, "status");
    if (
      !(
        status === "released" ||
        status === "experimental" ||
        status === "unreleased" ||
        status === "ongoing"
      )
    ) {
      throw new FeedError(`allowlist line ${lineNo}: invalid status ${status}`);
    }
    const homeRaw = nonEmpty(f[6], lineNo, "home_url");
    let homeUrl: string | null;
    if (homeRaw === "-") homeUrl = null;
    else if (homeRaw.startsWith("https://")) homeUrl = homeRaw;
    else throw new FeedError(`allowlist line ${lineNo}: home_url must be https:// or -`);
    if (!/^\d+$/.test(f[7])) {
      throw new FeedError(`allowlist line ${lineNo}: slot must be a whole number`);
    }
    const slotBig = BigInt(f[7]);
    if (slotBig > U64_MAX) {
      throw new FeedError(`allowlist line ${lineNo}: slot is too large`);
    }
    if (slotBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new FeedError(`allowlist line ${lineNo}: slot is too large`);
    }
    const slot = Number(slotBig);
    const taglineSource = nonEmpty(f[8], lineNo, "tagline_source");
    if (seenIds.has(id)) throw new FeedError(`allowlist line ${lineNo}: duplicate id ${id}`);
    if (seenRepos.has(repo)) {
      throw new FeedError(`allowlist line ${lineNo}: duplicate repo ${repo}`);
    }
    if (seenSlots.has(slot)) {
      throw new FeedError(`allowlist line ${lineNo}: duplicate slot ${slot}`);
    }
    seenIds.add(id);
    seenRepos.add(repo);
    seenSlots.add(slot);
    entries.push({
      id,
      name,
      repo,
      kind,
      tagline,
      status,
      home_url: homeUrl,
      slot,
      tagline_source: taglineSource,
    });
  }
  if (entries.length === 0) {
    throw new FeedError("allowlist has no entries");
  }
  return entries;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

/// Parse a UTC RFC3339 timestamp ending in Z, returning nanoseconds since the
/// Unix epoch (same comparisons as Blood's std.time.parse_rfc3339).
export function parseUtcNs(text: string, what: string): bigint {
  if (!text.endsWith("Z")) {
    throw new FeedError(`${what} must be UTC ISO-8601 ending in Z: ${text}`);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(text);
  if (!m) {
    throw new FeedError(`${what} is not a valid ISO-8601 timestamp: ${text}`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new FeedError(`${what} is not a valid ISO-8601 timestamp: ${text}`);
  }
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, second, 0);
  const sec = Math.floor(d.getTime() / 1000);
  const frac = m[7] === undefined ? "000000000" : (m[7] + "000000000").slice(0, 9);
  return BigInt(sec) * NANOS_PER_SECOND + BigInt(frac);
}

export function parseUtcMs(text: string, what: string): number {
  return Number(parseUtcNs(text, what) / BigInt(1000000));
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

function tagByteUnreserved(b: number): boolean {
  return (
    (b >= 65 && b <= 90) ||
    (b >= 97 && b <= 122) ||
    (b >= 48 && b <= 57) ||
    b === 45 ||
    b === 46 ||
    b === 95 ||
    b === 126
  );
}

/// Percent-encode a tag for a single release URL path segment (UTF-8 bytes,
/// uppercase hex). Dot segments and slashes are rejected outright.
export function encodeTag(tag: string): string {
  if (!tagValid(tag)) {
    throw new FeedError(`invalid release tag (empty, dot segment or slash): ${tag}`);
  }
  const bytes = new TextEncoder().encode(tag);
  let out = "";
  for (const b of bytes) {
    if (b < 128 && tagByteUnreserved(b)) {
      out += String.fromCharCode(b);
    } else {
      out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

/// Release URL must equal the repo release prefix plus the encoded tag.
export function validateReleaseUrl(repo: string, tag: string, url: string): void {
  const encoded = encodeTag(tag);
  const expected = `https://github.com/${repo}/releases/tag/${encoded}`;
  if (url !== expected) {
    throw new FeedError(`release URL mismatch for ${repo} tag ${tag}: expected ${expected}`);
  }
}

/// Validate a decoded previous showcase document.
export function decodeShowcase(value: unknown): Showcase {
  const invalid = () => new FeedError("previous showcase.json is not valid showcase JSON");
  if (!isRecord(value)) throw invalid();
  if (
    typeof value.schema !== "number" ||
    !Number.isInteger(value.schema) ||
    value.schema < 0 ||
    typeof value.generated_at !== "string" ||
    typeof value.refreshed_at !== "string"
  ) {
    throw invalid();
  }
  if (typeof value.stale !== "boolean") throw invalid();
  if (!(value.stale_reason === null || typeof value.stale_reason === "string")) {
    throw invalid();
  }
  if (!Array.isArray(value.projects)) throw invalid();
  const projects: Project[] = [];
  for (const item of value.projects) {
    if (!isRecord(item)) throw invalid();
    const p = item;
    if (
      typeof p.id !== "string" ||
      typeof p.name !== "string" ||
      typeof p.repo !== "string" ||
      typeof p.kind !== "string" ||
      typeof p.archived !== "boolean" ||
      typeof p.tagline !== "string" ||
      typeof p.status !== "string" ||
      typeof p.source_url !== "string" ||
      !(p.home_url === null || typeof p.home_url === "string") ||
      !(p.previous_tag === null || typeof p.previous_tag === "string") ||
      typeof p.highlight !== "string" ||
      typeof p.slot !== "number" ||
      !Number.isInteger(p.slot) ||
      p.slot < 0 ||
      !isRecord(p.orbit)
    ) {
      throw invalid();
    }
    const o = p.orbit;
    if (
      typeof o.ring !== "number" ||
      !Number.isInteger(o.ring) ||
      o.ring < 0 ||
      typeof o.angle_deg !== "number" ||
      typeof o.height !== "number" ||
      typeof o.scale !== "number"
    ) {
      throw invalid();
    }
    let release: Release | null = null;
    if (p.release !== null) {
      if (!isRecord(p.release)) throw invalid();
      const r = p.release;
      if (
        typeof r.id !== "number" ||
        !Number.isInteger(r.id) ||
        r.id < 0 ||
        typeof r.tag !== "string" ||
        typeof r.name !== "string" ||
        typeof r.published_at !== "string" ||
        typeof r.url !== "string" ||
        typeof r.prerelease !== "boolean"
      ) {
        throw invalid();
      }
      release = {
        id: r.id,
        tag: r.tag,
        name: r.name,
        published_at: r.published_at,
        url: r.url,
        prerelease: r.prerelease,
      };
    }
    projects.push({
      id: p.id,
      name: p.name,
      repo: p.repo,
      kind: p.kind,
      archived: p.archived,
      tagline: p.tagline,
      status: p.status,
      source_url: p.source_url,
      home_url: p.home_url,
      release,
      previous_tag: p.previous_tag,
      highlight: p.highlight,
      slot: p.slot,
      orbit: {
        ring: o.ring,
        angle_deg: o.angle_deg,
        height: o.height,
        scale: o.scale,
      },
    });
  }
  return {
    schema: value.schema,
    generated_at: value.generated_at,
    refreshed_at: value.refreshed_at,
    stale: value.stale,
    stale_reason: value.stale_reason,
    projects,
  };
}

/// Validate a previous snapshot before it can guide the next refresh.
export function validatePrev(show: Showcase, entries: AllowEntry[], nowNs: bigint): void {
  if (show.schema !== SHOWCASE_SCHEMA) {
    throw new FeedError(`previous showcase.json has unsupported schema ${show.schema}`);
  }
  parseUtcNs(show.generated_at, "previous generated_at");
  const refreshedNs = parseUtcNs(show.refreshed_at, "previous refreshed_at");
  if (refreshedNs > nowNs) {
    throw new FeedError("previous refreshed_at is later than --now");
  }
  const ids = new Set<string>();
  const slots = new Set<number>();
  for (const p of show.projects) {
    if (!validId(p.id)) {
      throw new FeedError(`previous project id is invalid: ${p.id}`);
    }
    if (ids.has(p.id)) {
      throw new FeedError(`previous snapshot has duplicate project id: ${p.id}`);
    }
    if (slots.has(p.slot)) {
      throw new FeedError(`previous snapshot has duplicate slot: ${p.slot}`);
    }
    ids.add(p.id);
    slots.add(p.slot);
    if (p.name.trim() === "" || p.tagline.trim() === "") {
      throw new FeedError(`previous project ${p.id} has empty name or tagline`);
    }
    if (!validRepo(p.repo)) {
      throw new FeedError(`previous project ${p.id} has invalid repo`);
    }
    for (const e of entries) {
      if (e.id === p.id && p.repo !== e.repo) {
        throw new FeedError(
          `previous snapshot repo mismatch for ${p.id}: allowlist ${e.repo}, snapshot ${p.repo}`
        );
      }
    }
    if (!(p.kind === "creator" || p.kind === "maintainer")) {
      throw new FeedError(`previous project ${p.id} has invalid kind`);
    }
    if (
      !(
        p.status === "released" ||
        p.status === "experimental" ||
        p.status === "unreleased" ||
        p.status === "ongoing"
      )
    ) {
      throw new FeedError(`previous project ${p.id} has invalid status`);
    }
    if (!(p.highlight === "new" || p.highlight === "recent" || p.highlight === "none")) {
      throw new FeedError(`previous project ${p.id} has invalid highlight`);
    }
    const expectedSource = `https://github.com/${p.repo}`;
    if (p.source_url !== expectedSource) {
      throw new FeedError(`previous project ${p.id} source_url is invalid`);
    }
    if (p.home_url !== null && !p.home_url.startsWith("https://")) {
      throw new FeedError(`previous project ${p.id} home_url must be https://`);
    }
    if (p.kind === "maintainer" && p.release !== null) {
      throw new FeedError(`previous maintainer project ${p.id} must have null release`);
    }
    if (p.release !== null) {
      if (p.release.id === 0 || p.release.name.trim() === "") {
        throw new FeedError(`previous project ${p.id} release is invalid`);
      }
      validateReleaseUrl(p.repo, p.release.tag, p.release.url);
      const publishedNs = parseUtcNs(
        p.release.published_at,
        `previous release published_at for ${p.id}`
      );
      if (publishedNs > nowNs) {
        throw new FeedError(`previous release published_at for ${p.id} is later than --now`);
      }
    }
    if (p.previous_tag !== null && !tagValid(p.previous_tag)) {
      throw new FeedError(`previous project ${p.id} previous_tag is invalid`);
    }
  }
}

export function baseScale(ring: number): number {
  return 1.0 + ring * 0.125;
}

export function baseAngle(slot: number): number {
  return (slot * 137) % 360;
}

export function baseHeight(slot: number): number {
  const r = slot % 5;
  if (r === 0) return -0.5;
  if (r === 1) return -0.25;
  if (r === 2) return 0.0;
  if (r === 3) return 0.25;
  return 0.5;
}

function sameOptStr(a: string | null, b: string | null): boolean {
  return a === b;
}

function sameReleaseRecord(a: GhRelease, b: GhRelease): boolean {
  return (
    a.id === b.id &&
    a.tag_name === b.tag_name &&
    a.draft === b.draft &&
    a.prerelease === b.prerelease &&
    a.html_url === b.html_url &&
    sameOptStr(a.name, b.name) &&
    sameOptStr(a.published_at, b.published_at)
  );
}

function betterCandidate(a: Candidate, b: Candidate): boolean {
  if (a.publishedNs !== b.publishedNs) return a.publishedNs > b.publishedNs;
  const t = cmpBytes(a.tag, b.tag);
  if (t !== 0) return t < 0;
  return a.id < b.id;
}

/// Validate all records (exact duplicates by numeric id collapse; conflicting
/// fields for the same id fail), then pick the newest non-draft, published,
/// non-future release by published_at.
export function selectRelease(
  rels: GhRelease[],
  repo: string,
  nowNs: bigint,
  id: string
): Selection {
  const unique: GhRelease[] = [];
  for (const r of rels) {
    if (r.id === 0) {
      throw new FeedError(`release ${r.tag_name} for ${id} has invalid id 0`);
    }
    const at = unique.findIndex((x) => x.id === r.id);
    if (at >= 0) {
      if (!sameReleaseRecord(unique[at], r)) {
        throw new FeedError(`conflicting duplicate release id ${r.id} for ${id}`);
      }
    } else {
      unique.push(r);
    }
  }
  const candidates: Candidate[] = [];
  let hasStable = false;
  for (const r of unique) {
    if (r.draft) continue;
    if (r.published_at === null) {
      throw new FeedError(`release ${r.tag_name} for ${id} has no published_at`);
    }
    const pubText = r.published_at;
    const pubNs = parseUtcNs(pubText, `release published_at for ${id}`);
    if (pubNs > nowNs) continue;
    validateReleaseUrl(repo, r.tag_name, r.html_url);
    const name = r.name !== null && r.name.trim() !== "" ? r.name : r.tag_name;
    if (!r.prerelease) hasStable = true;
    candidates.push({
      id: r.id,
      tag: r.tag_name,
      name,
      published_at: pubText,
      publishedNs: pubNs,
      prerelease: r.prerelease,
      url: r.html_url,
    });
  }
  let best: Candidate | null = null;
  for (const c of candidates) {
    if (best === null || betterCandidate(c, best)) best = c;
  }
  return { chosen: best, hasStable };
}

function decodeRepo(text: string, id: string): GhRepo {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new FeedError(`repo metadata for ${id} is malformed JSON`);
  }
  if (
    !isRecord(v) ||
    typeof v.full_name !== "string" ||
    typeof v.private !== "boolean" ||
    typeof v.archived !== "boolean" ||
    typeof v.html_url !== "string"
  ) {
    throw new FeedError(`repo metadata for ${id} is malformed JSON`);
  }
  return {
    full_name: v.full_name,
    private: v.private,
    archived: v.archived,
    html_url: v.html_url,
  };
}

/// Strict decode of one GitHub releases page body (array of release records).
export function decodeReleases(text: string, id: string): GhRelease[] {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new FeedError(`releases JSON for ${id} is malformed`);
  }
  if (!Array.isArray(v)) {
    throw new FeedError(`releases JSON for ${id} is malformed`);
  }
  const out: GhRelease[] = [];
  for (const item of v) {
    if (!isRecord(item)) throw new FeedError(`releases JSON for ${id} is malformed`);
    const rid = item.id;
    if (typeof rid !== "number" || !Number.isInteger(rid) || rid < 0) {
      throw new FeedError(`releases JSON for ${id} is malformed`);
    }
    if (
      typeof item.tag_name !== "string" ||
      typeof item.draft !== "boolean" ||
      typeof item.prerelease !== "boolean" ||
      typeof item.html_url !== "string"
    ) {
      throw new FeedError(`releases JSON for ${id} is malformed`);
    }
    const name = item.name === undefined ? null : item.name;
    if (name !== null && typeof name !== "string") {
      throw new FeedError(`releases JSON for ${id} is malformed`);
    }
    const published = item.published_at === undefined ? null : item.published_at;
    if (published !== null && typeof published !== "string") {
      throw new FeedError(`releases JSON for ${id} is malformed`);
    }
    out.push({
      id: rid,
      tag_name: item.tag_name,
      name,
      draft: item.draft,
      prerelease: item.prerelease,
      published_at: published,
      html_url: item.html_url,
    });
  }
  return out;
}

function makeProject(
  a: AllowEntry,
  archived: boolean,
  sourceUrl: string,
  release: Release | null,
  previousTag: string | null,
  highlight: string,
  status: string,
  slot: number,
  ring: number,
  angle: number,
  height: number,
  scale: number
): Project {
  return {
    id: a.id,
    name: a.name,
    repo: a.repo,
    kind: a.kind,
    archived,
    tagline: a.tagline,
    status,
    source_url: sourceUrl,
    home_url: a.home_url,
    release,
    previous_tag: previousTag,
    highlight,
    slot,
    orbit: { ring, angle_deg: angle, height, scale },
  };
}

function tryProcess(
  entry: AllowEntry,
  raw: RawBundle,
  prev: Project | null,
  nowNs: bigint
): EntryOutcome {
  if (Object.prototype.hasOwnProperty.call(raw.excluded, entry.id)) {
    return { kind: "excluded", reason: raw.excluded[entry.id] };
  }
  const repoText = raw.repos[entry.id];
  if (repoText === undefined) {
    const reason = raw.errors[entry.id] ?? "missing repo metadata";
    throw new FeedError(reason);
  }
  const repo = decodeRepo(repoText, entry.id);
  if (repo.private) return { kind: "excluded", reason: "private repo" };
  if (repo.full_name !== entry.repo) {
    return { kind: "excluded", reason: `renamed to ${repo.full_name}` };
  }
  if (Object.prototype.hasOwnProperty.call(raw.errors, entry.id)) {
    throw new FeedError(raw.errors[entry.id]);
  }
  const sourceUrl = `https://github.com/${entry.repo}`;
  if (repo.html_url !== sourceUrl) {
    throw new FeedError(`repo html_url mismatch for ${entry.id}`);
  }
  const archived = repo.archived;
  const slot = prev ? prev.slot : entry.slot;
  const ring = prev ? prev.orbit.ring : slot % 3;
  const angle = prev ? prev.orbit.angle_deg : baseAngle(slot);
  const height = prev ? prev.orbit.height : baseHeight(slot);
  const scale = baseScale(ring);

  if (entry.kind === "maintainer") {
    return {
      kind: "included",
      project: makeProject(
        entry,
        archived,
        sourceUrl,
        null,
        null,
        "none",
        entry.status,
        slot,
        ring,
        angle,
        height,
        scale
      ),
    };
  }

  const relText = raw.releases[entry.id];
  if (relText === undefined) {
    throw new FeedError(`missing releases data for ${entry.id}`);
  }
  const rels = decodeReleases(relText, entry.id);
  const selection = selectRelease(rels, entry.repo, nowNs, entry.id);

  const prevRelease = prev ? prev.release : null;
  const prevReleaseId = prevRelease ? prevRelease.id : null;
  const prevReleaseTag = prevRelease ? prevRelease.tag : null;
  const prevReleasePublishedNs = prevRelease
    ? parseUtcNs(prevRelease.published_at, "previous release published_at")
    : null;
  const prevPrevious = prev ? prev.previous_tag : null;

  const status = selection.hasStable ? "released" : entry.status;
  if (selection.chosen === null) {
    return {
      kind: "included",
      project: makeProject(
        entry,
        archived,
        sourceUrl,
        null,
        null,
        "none",
        status,
        slot,
        ring,
        angle,
        height,
        scale
      ),
    };
  }
  const c = selection.chosen;
  if (prevReleasePublishedNs !== null && c.publishedNs < prevReleasePublishedNs) {
    const oldId = prevReleaseId === null ? 0 : prevReleaseId;
    const oldPresent = rels.some((r) => r.id === oldId);
    if (oldPresent) {
      throw new FeedError(
        `rollback refused: selected release ${c.tag} is older than current release and old release id ${oldId} is still listed`
      );
    }
  }
  let previousTag: string | null;
  if (prevReleaseId !== null) {
    previousTag = prevReleaseId !== c.id ? prevReleaseTag : prevPrevious;
  } else {
    previousTag = null;
  }
  const ageNs = nowNs - c.publishedNs;
  const highlight = ageNs <= NEW_NS ? "new" : ageNs <= RECENT_NS ? "recent" : "none";
  const rel: Release = {
    id: c.id,
    tag: c.tag,
    name: c.name,
    published_at: c.published_at,
    url: c.url,
    prerelease: c.prerelease,
  };
  return {
    kind: "included",
    project: makeProject(
      entry,
      archived,
      sourceUrl,
      rel,
      previousTag,
      highlight,
      status,
      slot,
      ring,
      angle,
      height,
      scale
    ),
  };
}

/// Evaluate one allowlisted entry against the raw bundle. Errors carry the
/// entry id prefix and failed_repo, exactly like Blood's process_entry.
export function processEntry(
  entry: AllowEntry,
  raw: RawBundle,
  prev: Project | null,
  nowNs: bigint
): EntryOutcome {
  try {
    return tryProcess(entry, raw, prev, nowNs);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new FeedError(`${entry.id}: ${message}`, entry.id);
  }
}

export function sortProjects(projects: Project[]): Project[] {
  return projects.slice().sort((a, b) => {
    if (a.slot !== b.slot) return a.slot - b.slot;
    return cmpBytes(a.id, b.id);
  });
}

/// Pure builder with the same rules and outcomes as the Blood reader.
export function buildShowcase(
  allowText: string,
  raw: RawBundle,
  prevValue: unknown,
  nowText: string
): BuildOutcome {
  try {
    const nowNs = parseUtcNs(nowText, "--now");
    const entries = parseAllowlist(allowText);
    let prev: Showcase | null = null;
    if (prevValue !== null && prevValue !== undefined) {
      prev = decodeShowcase(prevValue);
      validatePrev(prev, entries, nowNs);
      const retainedSlots = new Set<number>();
      const retainedIds = new Set<string>();
      for (const p of prev.projects) {
        retainedSlots.add(p.slot);
        retainedIds.add(p.id);
      }
      for (const e of entries) {
        if (!retainedIds.has(e.id) && retainedSlots.has(e.slot)) {
          throw new FeedError(
            `allowlist slot collision: new project ${e.id} uses retained slot ${e.slot}`
          );
        }
      }
    }
    const projects: Project[] = [];
    const excluded: ExcludedEntry[] = [];
    for (const entry of entries) {
      const prevProject = prev
        ? prev.projects.find((p) => p.id === entry.id) ?? null
        : null;
      const outcome = processEntry(entry, raw, prevProject, nowNs);
      if (outcome.kind === "included") projects.push(outcome.project);
      else excluded.push({ id: entry.id, reason: outcome.reason });
    }
    const sorted = sortProjects(projects);
    if (excluded.length > 1) {
      throw new FeedError(
        `outage guard: ${excluded.length} projects excluded in one refresh (max 1)`
      );
    }
    if (sorted.length === 0) {
      throw new FeedError("outage guard: refresh produced no projects");
    }
    return {
      ok: true,
      excluded,
      showcase: {
        schema: SHOWCASE_SCHEMA,
        generated_at: nowText,
        refreshed_at: nowText,
        stale: false,
        stale_reason: null,
        projects: sorted,
      },
    };
  } catch (e) {
    if (e instanceof FeedError) {
      return { ok: false, reason: e.message, failed_repo: e.failed_repo };
    }
    return {
      ok: false,
      reason: e instanceof Error ? e.message : String(e),
      failed_repo: null,
    };
  }
}
