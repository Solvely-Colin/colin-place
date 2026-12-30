#!/usr/bin/env python3
"""Fail the build if invented test-fixture release data reaches shipped files (visual-fix-1 item 8).

The committed snapshot (showcase.sample.json) is the only release truth:
Quorum v0.13.0, SpecIt v0.1.2, BloodDrop v0.29.0, Tidebroker v1.1.4; no release for
ClawDeck / The Brass Lantern / ClawOS / aidnd-blood; OpenClaw is ongoing.

Banned fixture signatures (the old dev fixture had invented Quorum v0.2.0 and SpecIt v1.0.0):
  "Quorum 0.2.0", "Quorum v0.2.0", "Quorum/releases/tag/v0.2.0", "Quorum 0.2.0"
  "SpecIt 1.0.0", "SpecIt v1.0.0", "SpecIt/releases/tag/v1.0.0", "SpecIt 1.0.0 RC"
Also: any JSON shipped as a snapshot must match the committed tag per project.
Scans every file under the given directories (default dist/space, deliver/public, public).
Exit 0 = clean, 1 = violations."""
import json
import os
import sys

ENG = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BANNED = [b"Quorum 0.2.0", b"Quorum v0.2.0", b"Quorum/releases/tag/v0.2.0",
          b"SpecIt 1.0.0", b"SpecIt v1.0.0", b"SpecIt/releases/tag/v1.0.0", b"SpecIt 1.0.0 RC",
          b'"tag":"v0.2.0"', b'"tag": "v0.2.0"', b'"tag":"v1.0.0"', b'"tag": "v1.0.0"']
EXPECT = {"blooddrop": "v0.29.0", "tidebroker": "v1.1.4", "quorum": "v0.13.0", "specit": "v0.1.2",
          "clawdeck": None, "aidnd-blood": None, "clawos": None, "openclaw": None}


def scan_file(path, bad):
    data = open(path, "rb").read()
    for b in BANNED:
        if b in data:
            bad.append(f"{path}: contains fixture signature {b.decode()!r}")
    if path.endswith(".json"):
        try:
            d = json.loads(data.decode("utf-8"))
        except Exception:
            return
        if isinstance(d, dict) and isinstance(d.get("projects"), list):
            for p in d["projects"]:
                pid = p.get("id")
                if pid in EXPECT:
                    got = (p.get("release") or {}).get("tag")
                    if got != EXPECT[pid]:
                        bad.append(f"{path}: {pid} release tag {got!r} != snapshot {EXPECT[pid]!r}")
    if path.endswith(".js") and b"No release yet" in data:
        # the string itself is fine (ClawDeck/Lantern/ClawOS), but flag if paired with openclaw nearby
        i = 0
        while True:
            i = data.find(b"No release yet", i)
            if i < 0:
                break
            if b"openclaw" in data[max(0, i - 400): i + 400].lower():
                bad.append(f"{path}: 'No release yet' near openclaw (should be 'Volunteer maintainer')")
            i += 13


def main():
    dirs = sys.argv[1:] or [os.path.join(ENG, "dist", "space"), os.path.join(ENG, "dev"),
                            os.path.join(ENG, "..", "public", "space")]
    bad = []
    n = 0
    for root in dirs:
        if not os.path.isdir(root):
            continue
        for dp, _, fns in os.walk(root):
            for fn in fns:
                p = os.path.join(dp, fn)
                scan_file(p, bad)
                n += 1
    if bad:
        print(f"FAIL: {len(bad)} shipped-file fixture violations")
        for b in bad[:20]:
            print("  -", b)
        sys.exit(1)
    print(f"OK: {n} shipped files carry no fixture release tags (snapshot tags only)")


if __name__ == "__main__":
    main()
