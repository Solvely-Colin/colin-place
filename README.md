# colin.place

Colin Johnson's personal site and playground. He builds in the open.

The home page opens with a portrait of Colin and eight projects around it.
Horizontal swipes, drags and arrow controls move the projects past, one at a time, each with its newest release. A new
release on GitHub shows up without a redeploy, and that project reacts once. The scene
is written in Blood and compiled to WebAssembly; `blood/README.md` says what is Blood,
what is TypeScript and how the pictures were made. Without JavaScript or WebGL, with
reduced motion, or with Motion off, it is a still picture and a plain list.

Vertical scrolling takes you to the release history and a short introduction.
More work, open pull requests, activity, milestones and links are available
in native disclosure panels. The page reads saved highlights without
triggering model calls. The earlier experimental About and Whisper APIs
remain available separately.

## Env vars

- `OLLAMA_API_KEY` — an Ollama Cloud key (ollama.com/settings/keys). Powers the
  About and the wrongness.
- `OLLAMA_MODEL` — defaults to `glm-5.3-flash:cloud`; `glm-5.3:cloud` for the full model.
- `TOWN_ADMIN_TOKEN` — the admin token (name kept from an earlier feature). Forces
  an About rewrite via `POST /api/about`.
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` — caches for generated text and presence.

## Routes

- `/` — the site
- `/apps/agent` — a public snapshot of the automation fleet
- `/api/feed`, `/api/pulse`, `/api/repos` — live GitHub telemetry (cached 10–60 min)
- `/api/showcase` — the eight projects with their newest releases (looked up on GitHub every half hour)
- `/api/about` — the self-writing About
- `/api/whisper` — a band of wrongness for a visitor
- `/api/presence` — shared presence (needs Upstash Redis env vars)

## Working on it

The repo is github.com/Solvely-Colin/colin-place. Pushes to `main` deploy to
colin.place through Vercel's GitHub integration.

```bash
npm install
npm run dev
```

`npm run build` checks the scene files against `blood/MANIFEST.sha256`, snapshots
automation status into `public/agent-ops.json`, then builds. `npm test` runs the
release reader's tests. Claims that are not live signals live in `app/lib/profile.ts` so they
are one file to audit.

Next.js 16 with the App Router, Tailwind v4, Framer Motion, and `next/font`
(Instrument Sans, Fragment Mono, Gabarito).
