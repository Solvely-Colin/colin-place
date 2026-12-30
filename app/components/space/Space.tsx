import type { CSSProperties } from "react";
import "./space.css";
import { ENGINE_URL, MOTION_KEY } from "./engine";
import { spaceFont } from "./font";
import { HERO_ID, NAME_AT } from "./frame";
import type { Showcase, Project } from "../../lib/showcase";
import { SpaceMount } from "./SpaceMount";
import { hostOf, releaseText, statusText } from "./text";

// Runs while the page is still being parsed, so the section has its final
// height before first paint. Without JavaScript, WebGL or motion it never
// becomes tall. SpaceMount makes the same decision after hydration. Opening the
// page at #contact jumps there at once instead of flying through the scene.
const DECIDE = `(function(s){try{document.documentElement.style.scrollBehavior="auto";if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;var off=false;try{off=localStorage.getItem("${MOTION_KEY}")==="off"}catch(e){}if(!off&&window.WebGLRenderingContext)s.dataset.mode="live";s.dataset.motion=off?"off":"on"}catch(e){}})(document.currentScript.parentElement)`;

// Reveal animations start hidden, the bar follows the scroll and the loop is
// drawn by script. Without JavaScript they would hide text or leave a blank box.
const NO_SCRIPT = `[style*="opacity:0"]{opacity:1!important;transform:none!important;filter:none!important}.site-nav{position:absolute!important}#loop{display:none!important}`;

function StillName({ project }: { project: Project }) {
  const at = NAME_AT[project.id];
  if (!at) return null;
  const hero = project.id === HERO_ID;
  const style = { "--x": at[0], "--y": at[1], "--tx": at[2], "--ty": at[3] } as CSSProperties;
  return (
    <li className={hero ? "is-hero" : undefined} style={style}>
      <a href={`#project-${project.id}`}>
        <span className="name">{project.name}</span>
        {hero && (
          <>
            <span className="tagline">{project.tagline}</span>
            <span className="release">{releaseText(project)}</span>
          </>
        )}
      </a>
    </li>
  );
}

function ProjectRow({ project }: { project: Project }) {
  const text = releaseText(project);
  const status = statusText(project);
  return (
    <li id={`project-${project.id}`}>
      <h3>{project.name}</h3>
      <div>
        <p className="tagline">{project.tagline}</p>
        <p className="facts">
          {status && <span>{status}</span>}
          {project.release ? (
            <a className="release" href={project.release.url} target="_blank" rel="noopener noreferrer">
              {text}
            </a>
          ) : (
            <span>{text}</span>
          )}
        </p>
        <p className="links">
          <a href={project.source_url} target="_blank" rel="noopener noreferrer" aria-label={`${project.name} source on GitHub`}>
            Source on GitHub
          </a>
          {project.home_url && (
            <a href={project.home_url} target="_blank" rel="noopener noreferrer">
              {hostOf(project.home_url)}
            </a>
          )}
        </p>
      </div>
    </li>
  );
}

const WIDE = "calc(2400 * max(min(100vw / 1600, 100vh / 1000), 100vw / 2400, 100vh / 1400))";
const TALL = "calc(1380 * max(min(100vw / 780, 100vh / 1688), 100vw / 1380, 100vh / 1888))";

/** The opening: Colin's portrait with eight projects floating around it. */
export function Space({ data }: { data: Showcase }) {
  return (
    <>
      {ENGINE_URL && <link rel="stylesheet" href="/space/space.css" precedence="default" />}
      <noscript>
        <style dangerouslySetInnerHTML={{ __html: NO_SCRIPT }} />
      </noscript>
      <section
        id="space"
        className={`space ${spaceFont.variable}`}
        data-mode="still"
        data-motion="none"
        aria-label="Colin and the projects"
        suppressHydrationWarning
      >
        {ENGINE_URL && <script dangerouslySetInnerHTML={{ __html: DECIDE }} />}
        <div className="space-stage">
          <div className="space-frame">
            <picture className="space-still">
              <source
                media="(min-aspect-ratio: 1/1)"
                type="image/webp"
                srcSet="/space/still-wide.webp 2400w, /space/still-wide-2x.webp 3600w"
                sizes={WIDE}
                width={2400}
                height={1400}
              />
              <img
                src="/space/still-tall.webp"
                srcSet="/space/still-tall.webp 1380w, /space/still-tall-2x.webp 2070w"
                sizes={TALL}
                width={1380}
                height={1888}
                fetchPriority="high"
                alt="Colin Johnson, with a moustache and two-tone glasses, surrounded by floating objects for eight projects: a red drop carrying a parcel, a pocket computer, a brass lantern, a terminal with claws, a padlock, speech bubbles, a microphone wrapped in paper and a lobster claw."
              />
            </picture>
            <ul className="space-names">
              {data.projects.map((p) => (
                <StillName key={p.id} project={p} />
              ))}
            </ul>
            <SpaceMount data={data} />
          </div>
        </div>
      </section>
      <section id="projects" className={`space-list ${spaceFont.variable}`} aria-labelledby="projects-title">
        <h2 id="projects-title">Projects</h2>
        <ol>
          {data.projects.map((p) => (
            <ProjectRow key={p.id} project={p} />
          ))}
        </ol>
      </section>
    </>
  );
}
