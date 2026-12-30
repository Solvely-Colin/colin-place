"use client";

import { useEffect, useRef } from "react";
import { ENGINE_URL, MOTION_KEY, type Engine } from "./engine";
import type { Showcase } from "../../lib/showcase";

function motionStored(): boolean {
  try {
    return localStorage.getItem(MOTION_KEY) !== "off";
  } catch {
    return true;
  }
}

/**
 * Changes the section's height without moving what the visitor is looking at:
 * the text below once the picture is gone, the picture's lower edge while it is
 * leaving, otherwise the picture itself.
 */
function setMode(section: HTMLElement, stage: HTMLElement, mode: "live" | "still") {
  if (section.dataset.mode === mode) return;
  const { top, bottom } = stage.getBoundingClientRect();
  const hello = document.getElementById("hello");
  const place = () => {
    if (bottom <= 0 && hello) return hello.getBoundingClientRect().top;
    return top < -1 ? section.getBoundingClientRect().bottom : stage.getBoundingClientRect().top;
  };
  const before = place();
  section.dataset.mode = mode;
  if (mode === "still") delete section.dataset.ready;
  window.scrollBy({ top: place() - before, behavior: "instant" });
}

/**
 * Owns the life of the scene. Everything inside the root div belongs to the
 * scene; React renders it empty once and never looks inside again.
 */
export function SpaceMount({ data }: { data: Showcase }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const skipRef = useRef<HTMLAnchorElement>(null);
  const first = useRef(data);

  useEffect(() => {
    const root = rootRef.current;
    const button = buttonRef.current;
    const section = root?.closest<HTMLElement>(".space");
    const stage = root?.closest<HTMLElement>(".space-stage");
    if (!root || !button || !section || !stage) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let scene: { destroy(): void } | null = null;
    let run = 0; // a newer start or stop makes an older load give up
    let failed = false;

    const stop = () => {
      run += 1;
      scene?.destroy();
      scene = null;
      root.replaceChildren();
    };

    const fail = () => {
      failed = true;
      // The scene's own buttons and the switch are about to go: keep the
      // keyboard where it was, on the control that stays.
      const lost = root.contains(document.activeElement) || document.activeElement === button;
      stop();
      section.dataset.motion = "none";
      if (lost) skipRef.current?.focus({ preventScroll: true });
      setMode(section, stage, "still");
    };

    const start = async () => {
      const mine = ++run;
      setMode(section, stage, "live");
      try {
        const engine = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ ENGINE_URL!)) as Engine;
        if (mine !== run) return;
        const made = await engine.mount(root, {
          section,
          stage,
          data: first.current,
          onReady: () => {
            if (mine === run) section.dataset.ready = "";
          },
          onFail: () => {
            if (mine === run) fail();
          },
        });
        if (mine === run) scene = made;
        else made.destroy();
      } catch {
        if (mine === run) fail();
      }
    };

    const apply = () => {
      const able = ENGINE_URL !== null && !failed && !reduced.matches;
      const on = able && motionStored();
      section.dataset.motion = able ? (on ? "on" : "off") : "none";
      if (on) void start();
      else {
        stop();
        setMode(section, stage, "still");
      }
    };

    const toggle = () => {
      try {
        localStorage.setItem(MOTION_KEY, motionStored() ? "off" : "on");
      } catch {
        // Storage is blocked: nothing to remember, and nothing breaks.
      }
      apply();
    };

    // Jumping to #contact should not whirl all eight projects past.
    const html = document.documentElement;
    const seen = new IntersectionObserver(([entry]) => {
      html.style.scrollBehavior = entry.isIntersecting && section.dataset.mode === "live" ? "auto" : "";
    });
    seen.observe(section);

    reduced.addEventListener("change", apply);
    button.addEventListener("click", toggle);
    apply();

    return () => {
      seen.disconnect();
      html.style.scrollBehavior = "";
      reduced.removeEventListener("change", apply);
      button.removeEventListener("click", toggle);
      stop();
    };
  }, []);

  return (
    <>
      <div ref={rootRef} className="space-scene" />
      <div className="space-controls">
        <a ref={skipRef} href="#hello">
          Skip<span className="more"> projects</span>
        </a>
        <button ref={buttonRef} type="button">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
            <path className="is-on" d="M3 2h3.5v12H3zM9.5 2H13v12H9.5z" />
            <path className="is-off" d="M3.5 1.5 14 8 3.5 14.5z" />
          </svg>
          <span className="more is-on">Motion on</span>
          <span className="more is-off">Motion off</span>
        </button>
      </div>
    </>
  );
}
