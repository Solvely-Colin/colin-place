import type { Project } from "../../lib/showcase";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "29 December" this year, "29 Dec 2026" in any other. Always UTC, so server and browser agree. */
export function releaseDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const month = MONTHS[d.getUTCMonth()];
  return d.getUTCFullYear() === now.getUTCFullYear()
    ? `${d.getUTCDate()} ${month}`
    : `${d.getUTCDate()} ${month.slice(0, 3)} ${d.getUTCFullYear()}`;
}

/** Projects Colin only helps maintain say so here: the feed does not follow their releases. */
export function releaseText(project: Project, now?: Date): string {
  const r = project.release;
  if (!r) return project.kind === "maintainer" ? "Volunteer maintainer" : "No release yet";
  return `${r.tag}, ${r.prerelease ? "pre-release" : "released"} ${releaseDate(r.published_at, now)}`;
}

/** Null when the release line already says it. */
export function statusText(project: Project): string | null {
  if (project.kind === "maintainer" || (project.status === "released" && project.release)) return null;
  return project.status.charAt(0).toUpperCase() + project.status.slice(1);
}

export function hostOf(url: string): string {
  return new URL(url).host.replace(/^www\./, "");
}
