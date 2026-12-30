// Committed snapshot and allowlist for the colin.place showcase reader.
//
// The snapshot is the last-good fallback when GitHub cannot be reached or a
// stored last-good record is unusable. It follows showcase.sample.json:
// schema 1, the same 8 ids in slot order, fixed orbit layout.

import type { Showcase } from "./showcaseRules";

export const SHOWCASE_ALLOWLIST_TSV = `# showcase-feed allowlist (curated; public repos only)
# columns: id	name	repo	kind	tagline	status	home_url	slot	tagline_source
# taglines are quoted from each repo's public README.md; source notes record repo/blob sha (fetched 2026-12-29).
# status is the fallback when no non-draft GitHub release is selected; release status overrides it.
# home_url '-' means null.
blooddrop	BloodDrop	Solvely-Colin/blooddrop	creator	Move files directly between two browsers, or send them from a phone to a Linux inbox.	experimental	https://blooddrop.app	0	https://github.com/Solvely-Colin/blooddrop/blob/88b5310494842f718ac536b6126148827eb268c0/README.md (blob sha 88b5310..., fetched 2026-12-29)
clawdeck	ClawDeck	Solvely-Colin/clawdeck	creator	A focused pocket device for your OpenClaw gateway, built for the LilyGO T-Deck Plus.	experimental	-	1	https://github.com/Solvely-Colin/clawdeck/blob/d2da0ffa0382b785ea09fd676017fe8b9eed95bc/README.md (blob sha d2da0ff..., fetched 2026-12-29)
aidnd-blood	The Brass Lantern	Solvely-Colin/aidnd-blood	creator	A deterministic RPG rules engine written in Blood 0.0.25 and compiled to zero-import WASM.	experimental	https://solvely.net	2	https://github.com/Solvely-Colin/aidnd-blood/blob/3cd6bb2e014d483ce34afc0ec587c20cd730c5fd/README.md (blob sha 3cd6bb2..., fetched 2026-12-29)
clawos	ClawOS	Solvely-Colin/ClawOS	creator	An experimental Arch-based OS with OpenClaw as its primary agent interface.	unreleased	-	3	https://github.com/Solvely-Colin/ClawOS/blob/16d24ef5c24d65ccf217e344e18432c6b9988646/README.md (blob sha 16d24ef..., fetched 2026-12-29)
tidebroker	Tidebroker	Solvelyllc/Tidebroker	creator	Tidebroker connects OpenClaw to user-owned provider accounts without exposing credentials to the model.	released	-	4	https://github.com/Solvelyllc/Tidebroker/blob/bc5f86ee99fccdf90f4d2fbb4b248d49b0507e13/README.md (blob sha bc5f86e..., fetched 2026-12-29)
quorum	Quorum	Solvely-Colin/Quorum	creator	Multi-AI deliberation framework — diverge, challenge, converge.	released	-	5	https://github.com/Solvely-Colin/Quorum/blob/f8613df9f274f6e9a63c3af3e570767ae0d54c2c/README.md (blob sha f8613df..., fetched 2026-12-29)
specit	SpecIt	Solvely-Colin/SpecIt	creator	One interview. One spec. Every AI tool.	released	https://www.npmjs.com/package/specit-cli	6	https://github.com/Solvely-Colin/SpecIt/blob/f7d754af7b4712d644adc02537ad7f39c102331a/README.md (blob sha f7d754a..., fetched 2026-12-29)
openclaw	OpenClaw	openclaw/openclaw	maintainer	Your assistant, on your devices, in your chats.	ongoing	https://openclaw.ai	7	https://github.com/openclaw/openclaw/blob/263de0e0c59d978dfaaaa038ce39649c8ec71ac2/README.md (blob sha 263de0e..., fetched 2026-12-29)
`;

export const SHOWCASE_SNAPSHOT: Showcase = {
  "schema": 1,
  "generated_at": "2026-12-30T00:28:51Z",
  "refreshed_at": "2026-12-30T00:28:51Z",
  "stale": false,
  "stale_reason": null,
  "projects": [
    {
      "id": "blooddrop",
      "name": "BloodDrop",
      "repo": "Solvely-Colin/blooddrop",
      "kind": "creator",
      "archived": false,
      "tagline": "Move files directly between two browsers, or send them from a phone to a Linux inbox.",
      "status": "released",
      "source_url": "https://github.com/Solvely-Colin/blooddrop",
      "home_url": "https://blooddrop.app",
      "release": {
        "id": 503010152,
        "tag": "v0.29.0",
        "name": "BloodDrop Community 0.29.0",
        "published_at": "2026-12-29T20:51:08Z",
        "url": "https://github.com/Solvely-Colin/blooddrop/releases/tag/v0.29.0",
        "prerelease": false
      },
      "previous_tag": null,
      "highlight": "new",
      "slot": 0,
      "orbit": {
        "ring": 0,
        "angle_deg": 0.0,
        "height": -0.5,
        "scale": 1.0
      }
    },
    {
      "id": "clawdeck",
      "name": "ClawDeck",
      "repo": "Solvely-Colin/clawdeck",
      "kind": "creator",
      "archived": false,
      "tagline": "A focused pocket device for your OpenClaw gateway, built for the LilyGO T-Deck Plus.",
      "status": "experimental",
      "source_url": "https://github.com/Solvely-Colin/clawdeck",
      "home_url": null,
      "release": null,
      "previous_tag": null,
      "highlight": "none",
      "slot": 1,
      "orbit": {
        "ring": 1,
        "angle_deg": 137.0,
        "height": -0.25,
        "scale": 1.125
      }
    },
    {
      "id": "aidnd-blood",
      "name": "The Brass Lantern",
      "repo": "Solvely-Colin/aidnd-blood",
      "kind": "creator",
      "archived": false,
      "tagline": "A deterministic RPG rules engine written in Blood 0.0.25 and compiled to zero-import WASM.",
      "status": "experimental",
      "source_url": "https://github.com/Solvely-Colin/aidnd-blood",
      "home_url": "https://solvely.net",
      "release": null,
      "previous_tag": null,
      "highlight": "none",
      "slot": 2,
      "orbit": {
        "ring": 2,
        "angle_deg": 274.0,
        "height": 0.0,
        "scale": 1.25
      }
    },
    {
      "id": "clawos",
      "name": "ClawOS",
      "repo": "Solvely-Colin/ClawOS",
      "kind": "creator",
      "archived": false,
      "tagline": "An experimental Arch-based OS with OpenClaw as its primary agent interface.",
      "status": "unreleased",
      "source_url": "https://github.com/Solvely-Colin/ClawOS",
      "home_url": null,
      "release": null,
      "previous_tag": null,
      "highlight": "none",
      "slot": 3,
      "orbit": {
        "ring": 0,
        "angle_deg": 51.0,
        "height": 0.25,
        "scale": 1.0
      }
    },
    {
      "id": "tidebroker",
      "name": "Tidebroker",
      "repo": "Solvelyllc/Tidebroker",
      "kind": "creator",
      "archived": false,
      "tagline": "Tidebroker connects OpenClaw to user-owned provider accounts without exposing credentials to the model.",
      "status": "released",
      "source_url": "https://github.com/Solvelyllc/Tidebroker",
      "home_url": null,
      "release": {
        "id": 371954117,
        "tag": "v1.1.4",
        "name": "Tidebroker v1.1.4",
        "published_at": "2026-08-17T21:11:40Z",
        "url": "https://github.com/Solvelyllc/Tidebroker/releases/tag/v1.1.4",
        "prerelease": false
      },
      "previous_tag": null,
      "highlight": "none",
      "slot": 4,
      "orbit": {
        "ring": 1,
        "angle_deg": 188.0,
        "height": 0.5,
        "scale": 1.125
      }
    },
    {
      "id": "quorum",
      "name": "Quorum",
      "repo": "Solvely-Colin/Quorum",
      "kind": "creator",
      "archived": false,
      "tagline": "Multi-AI deliberation framework — diverge, challenge, converge.",
      "status": "released",
      "source_url": "https://github.com/Solvely-Colin/Quorum",
      "home_url": null,
      "release": {
        "id": 287404631,
        "tag": "v0.13.0",
        "name": "v0.13.0 — Public API",
        "published_at": "2026-02-17T20:12:30Z",
        "url": "https://github.com/Solvely-Colin/Quorum/releases/tag/v0.13.0",
        "prerelease": false
      },
      "previous_tag": null,
      "highlight": "none",
      "slot": 5,
      "orbit": {
        "ring": 2,
        "angle_deg": 325.0,
        "height": -0.5,
        "scale": 1.25
      }
    },
    {
      "id": "specit",
      "name": "SpecIt",
      "repo": "Solvely-Colin/SpecIt",
      "kind": "creator",
      "archived": false,
      "tagline": "One interview. One spec. Every AI tool.",
      "status": "released",
      "source_url": "https://github.com/Solvely-Colin/SpecIt",
      "home_url": "https://www.npmjs.com/package/specit-cli",
      "release": {
        "id": 297255797,
        "tag": "v0.1.2",
        "name": "v0.1.2",
        "published_at": "2026-03-16T00:10:58Z",
        "url": "https://github.com/Solvely-Colin/SpecIt/releases/tag/v0.1.2",
        "prerelease": false
      },
      "previous_tag": null,
      "highlight": "none",
      "slot": 6,
      "orbit": {
        "ring": 0,
        "angle_deg": 102.0,
        "height": -0.25,
        "scale": 1.0
      }
    },
    {
      "id": "openclaw",
      "name": "OpenClaw",
      "repo": "openclaw/openclaw",
      "kind": "maintainer",
      "archived": false,
      "tagline": "Your assistant, on your devices, in your chats.",
      "status": "ongoing",
      "source_url": "https://github.com/openclaw/openclaw",
      "home_url": "https://openclaw.ai",
      "release": null,
      "previous_tag": null,
      "highlight": "none",
      "slot": 7,
      "orbit": {
        "ring": 1,
        "angle_deg": 239.0,
        "height": 0.0,
        "scale": 1.125
      }
    }
  ]
};
