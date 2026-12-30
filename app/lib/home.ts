import { unstable_cache } from "next/cache";
import { loadAbout, regenerateAbout, type AboutInputs } from "./about";
import { fetchGithubActivity, type FeedItem } from "./activity";
import { DROPS } from "./drops";
import { fetchPulse } from "./pulse";
import { fetchRepos } from "./repos";

// The home page renders on every visit so its releases are never stale. These
// two run at most every twenty minutes, however many people visit: GitHub allows
// 60 calls an hour, the releases need up to 30 of them and one round of these
// needs 5. Each rewrite of the About also costs a model call.
const TWENTY_MINUTES = 1200;

type Feeds = [Awaited<ReturnType<typeof fetchPulse>>, FeedItem[], Awaited<ReturnType<typeof fetchRepos>>];

const RETRY_AFTER = 5 * 60 * 1000;
let failed: { at: number; feeds: Feeds } | null = null;

// Throws when GitHub refused, so the stored answer is always a complete one.
const goodFeeds = unstable_cache(
  async (): Promise<Feeds> => {
    if (failed && Date.now() - failed.at < RETRY_AFTER) throw new Error("GitHub feeds unavailable");
    const feeds: Feeds = await Promise.all([fetchPulse(), fetchGithubActivity(), fetchRepos()]);
    if (feeds[2].fallback || feeds[1].length === 0) {
      failed = { at: Date.now(), feeds };
      throw new Error("GitHub feeds unavailable");
    }
    failed = null;
    return feeds;
  },
  ["home-feeds-2"],
  { revalidate: TWENTY_MINUTES },
);

/** The last complete feeds, or the short built-in list if there has never been one. */
export async function loadFeeds(): Promise<Feeds> {
  try {
    return await goodFeeds();
  } catch (error) {
    if (failed) return failed.feeds;
    throw error;
  }
}

export function mergeEvents(github: FeedItem[]): FeedItem[] {
  return [...github, ...DROPS].sort((a, b) => b.at.localeCompare(a.at));
}

/** Rewrites the About if it is out of date. Does nothing if it ran in the last twenty minutes. */
export const rewriteAbout = unstable_cache(
  async () => {
    const [pulse, github, repos] = await loadFeeds();
    const inputs: AboutInputs = { pulse, events: mergeEvents(github), repos };
    const about = await loadAbout(inputs);
    if (about.stale && about.canRewrite) await regenerateAbout(inputs);
    return Date.now();
  },
  ["about-rewrite-1"],
  { revalidate: TWENTY_MINUTES },
);
