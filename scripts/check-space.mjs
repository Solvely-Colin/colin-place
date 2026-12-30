// Runs before every build. Stops it when the scene in public/space is not the
// one listed in blood/MANIFEST.sha256, or when a release that only exists in
// test data has reached a shipped file.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "../..");
const TEST_ONLY = ["Quorum v0.2.0", "SpecIt v1.0.0"];

const list = (dir) =>
  readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name !== ".DS_Store")
    .map((f) => relative(root, join(f.parentPath, f.name)));

const problems = [];

const tags = [...new Set(TEST_ONLY.map((name) => name.split(" ")[1]))];
for (const file of [...list("public/space"), "app/lib/showcaseSnapshot.ts"]) {
  const text = readFileSync(join(root, file), "latin1");
  for (const tag of tags) {
    if (text.includes(tag)) problems.push(`${file}: contains ${tag}, a release made up for tests (${TEST_ONLY.join(", ")})`);
  }
}

const manifest = "blood/MANIFEST.sha256";
if (existsSync(join(root, manifest))) {
  const wanted = new Map(
    readFileSync(join(root, manifest), "utf8")
      .trim()
      .split("\n")
      .map((line) => [line.slice(66), line.slice(0, 64)])
  );
  for (const file of list("public/space")) {
    if (!wanted.has(file)) problems.push(`${file}: not in ${manifest}`);
  }
  for (const [file, sum] of wanted) {
    const path = join(root, file);
    if (!existsSync(path)) problems.push(`${file}: missing`);
    else if (createHash("sha256").update(readFileSync(path)).digest("hex") !== sum) problems.push(`${file}: differs from ${manifest}`);
  }
} else problems.push(`${manifest}: missing`);

if (problems.length) {
  console.error(`Scene check failed:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log("Scene check passed.");
