// Shared offline GitHub mock for the showcase reader tests. No network.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAllowlist, type Showcase } from "../../app/lib/showcaseRules";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(HERE, "fixtures");
export const BASE_RAW = path.join(FIXTURES, "base", "raw");

export function readFixture(rel: string): string {
  return fs.readFileSync(path.join(FIXTURES, rel), "utf-8");
}

export const BASE_ALLOW = readFixture("base/allowlist.tsv");
export const BASE_PREV = JSON.parse(readFixture("base/prev.json")) as Showcase;
export const REAL_AFTER = JSON.parse(readFixture("real/real-after.json")) as Showcase;
export const REAL_BEFORE_RAW = readFixture("real/raw-derived-before/blooddrop.releases.json");
export const REAL_BLOODDROP_REPO = readFixture("real/raw/blooddrop.repo.json");
export const REAL_BLOODDROP_RELEASES = readFixture("real/raw/blooddrop.releases.json");

export function at(iso: string): number {
  return Date.parse(iso);
}

export interface MockResp {
  status?: number;
  body?: string;
  link?: string | null;
  headers?: Record<string, string>;
  fail?: string;
}

export type Overrides = Record<string, MockResp | undefined>;

export function makeFixturesFetch(opts: {
  allowText: string;
  baseDir?: string;
  overrides?: Overrides;
  delayMs?: number;
  calls?: string[];
  headers?: HeadersInit[];
}): typeof fetch {
  const entries = parseAllowlist(opts.allowText);
  const overrides = opts.overrides ?? {};
  const baseDir = opts.baseDir ?? BASE_RAW;

  function resolve(
    url: string
  ): { kind: "repo" | "releases"; id: string; page: number } | null {
    const mRepo = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/.exec(url);
    if (mRepo) {
      const e = entries.find((x) => x.repo === mRepo[1]);
      return e ? { kind: "repo", id: e.id, page: 0 } : null;
    }
    const mRel =
      /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\?per_page=100&page=(\d+)$/.exec(
        url
      );
    if (mRel) {
      const e = entries.find((x) => x.repo === mRel[1]);
      return e ? { kind: "releases", id: e.id, page: Number(mRel[2]) } : null;
    }
    return null;
  }

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    opts.calls?.push(url);
    if (init?.headers) opts.headers?.push(init.headers);
    const resolved = resolve(url);
    if (resolved === null) throw new Error(`unexpected mock request ${url}`);

    const pageKey = `${resolved.kind}:${resolved.id}:${resolved.page}`;
    const shortKey = `${resolved.kind}:${resolved.id}`;
    const mock =
      overrides[pageKey] !== undefined
        ? overrides[pageKey]
        : overrides[shortKey] !== undefined
          ? overrides[shortKey]
          : overrides[resolved.kind === "repo" ? `repo:${resolved.id}` : `releases:${resolved.id}`];

    if (mock?.fail !== undefined) throw new Error(mock.fail);
    if (opts.delayMs !== undefined && opts.delayMs > 0) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, opts.delayMs));
    }

    let status = mock?.status ?? 200;
    let body: string;
    if (mock?.body !== undefined) {
      body = mock.body;
    } else if (resolved.kind === "repo") {
      body = fs.readFileSync(path.join(baseDir, `${resolved.id}.repo.json`), "utf-8");
    } else if (resolved.page === 1) {
      body = fs.readFileSync(path.join(baseDir, `${resolved.id}.releases.json`), "utf-8");
    } else {
      body = "[]";
    }
    if (mock?.status === 302 && mock.body === undefined) {
      status = 302;
      body = "";
    }
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(mock?.headers ?? {}),
    };
    if (mock?.link !== undefined && mock.link !== null) headers.link = mock.link;
    if (status === 302) headers.location = "https://example.com/redirect";
    return new Response(body, { status, headers });
  }) as typeof fetch;
}
