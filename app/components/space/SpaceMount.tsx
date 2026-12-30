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

function setMode(section: HTMLElement, mode: "live" | "still") {
  section.dataset.mode = mode;
  if (mode === "still") delete section.dataset.ready;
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
    let enabled = motionStored();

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
      setMode(section, "still");
    };

    const start = async () => {
      const mine = ++run;
      setMode(section, "live");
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
      const on = able && enabled;
      section.dataset.motion = able ? (on ? "on" : "off") : "none";
      button.setAttribute("aria-pressed", String(on));
      if (on) void start();
      else {
        stop();
        setMode(section, "still");
      }
    };

    const toggle = () => {
      enabled = !enabled;
      try {
        localStorage.setItem(MOTION_KEY, enabled ? "on" : "off");
      } catch {
        // Keep the choice for this visit if persistence is unavailable.
      }
      apply();
    };

    reduced.addEventListener("change", apply);
    button.addEventListener("click", toggle);
    apply();

    return () => {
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
          Releases
        </a>
        <button ref={buttonRef} aria-label="Toggle motion" type="button">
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
