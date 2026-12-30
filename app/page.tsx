import { connection } from "next/server";
import { ArrowUpRight } from "lucide-react";
import { Space } from "./components/space/Space";
import { spaceFont } from "./components/space/font";
import { releaseDate } from "./components/space/text";
import { getShowcase } from "./lib/showcase";
import { loadAbout } from "./lib/about";
import { loadFeeds, mergeEvents } from "./lib/home";
import { CONTACT_LINKS, JOURNEY, ECOSYSTEMS, BIG_NUMBERS } from "./lib/profile";
import "./portfolio.css";

export const metadata = {
  description: "Colin Johnson’s open-source projects, releases and work as a volunteer maintainer in Indiana.",
};

export default async function Home() {
  await connection();
  const [showcase, [pulse, events, repos]] = await Promise.all([getShowcase(), loadFeeds()]);
  const activity = mergeEvents(events);
  const { record } = await loadAbout({ pulse, events: activity, repos });
  const releases = showcase.projects.flatMap(p => p.release ? [{ ...p, release: p.release }] : [])
    .sort((a, b) => b.release.published_at.localeCompare(a.release.published_at));
  const work = new Map([...repos.featured, ...repos.hacking].map(r => [r.url, r]));
  return (
    <main className={`portfolio ${spaceFont.variable}`}>
      <Space data={showcase} />
      <div className="journal" id="hello">
        <section id="now">
          <h2>Releases</h2>
          {releases.map(({ name, release, tagline }, i) => (
            <a key={release.id} href={release.url} className="shipment">
              <div><strong>{name}</strong> <span>{release.tag}{release.prerelease && " preview"}</span></div>
              <time dateTime={release.published_at}>{releaseDate(release.published_at)}</time>
              <ArrowUpRight aria-hidden />
              {!i && <p>{tagline}</p>}
            </a>
          ))}
          {!releases.length && <p>No published releases yet.</p>}
        </section>
        <section id="about">
          <h2>About me</h2>
          <p>I’m Colin Johnson, a CRM architect in Indiana. I build open-source tools at Solvely and volunteer as an OpenClaw maintainer, reviewing changes and helping new contributors land their first pull requests.</p>
          <nav id="contact" aria-label="Contact">{CONTACT_LINKS.map(l => <a key={l.href} href={l.href}>{l.label} ↗</a>)}</nav>
        </section>
        <details id="work">
          <summary>More work</summary>
          {ECOSYSTEMS.map(e => <a key={e.href} href={e.href}>{e.name} · {e.role} ↗</a>)}
          {[...work.values()].map(r => <a key={r.url} href={r.url}>{r.name} · {r.description} ↗</a>)}
          {record.narrative.highlights.map(h => <a key={h.url+h.title} href={h.url}>{h.title} · {h.detail} ↗</a>)}
          <a href="/apps/agent">Agent operations ↗</a>
          <a href="/clickclack">ClickClack ↗</a>
        </details>
        <details id="loop">
          <summary>Activity</summary>
          {pulse.openPrs.slice(0, 6).map(pr => (
            <a key={pr.url} href={pr.url}>{pr.repo} #{pr.number} · {pr.title} ↗</a>
          ))}
          {activity.slice(0,30).map(e => <a key={e.id} href={e.url}>{releaseDate(e.at)} · {e.text}</a>)}
        </details>
        <details id="path">
          <summary>My path</summary>
          {JOURNEY.map(j => <p key={j.when}>{j.when} · {j.title}, {j.org}</p>)}
        </details>
        <details id="numbers">
          <summary>By the numbers</summary>
          {BIG_NUMBERS.map(n => <a key={n.label} href={n.href}>{n.value}{n.suffix} {n.label} · {n.note}</a>)}
        </details>
        <footer><a href="#space">Back to projects ↑</a></footer>
      </div>
    </main>
  );
}
