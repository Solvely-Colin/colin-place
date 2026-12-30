import type { Showcase } from "../../lib/showcase";

export interface EngineOptions {
  section: HTMLElement;
  stage: HTMLElement;
  data: Showcase;
  /** Called once the first real frame is on screen. */
  onReady(): void;
  /** No WebGL, a failed load, or a lost context that did not come back. */
  onFail(reason: string): void;
}

export interface Engine {
  mount(root: HTMLElement, options: EngineOptions): Promise<{ destroy(): void }>;
}

/** The built scene (see blood/README.md). Null turns it off: the page then stays on its still version. */
export const ENGINE_URL: string | null = "/space/engine.js";

export const MOTION_KEY = "space:motion";
