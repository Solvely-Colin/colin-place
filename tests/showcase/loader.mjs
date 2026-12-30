// Node test resolver hook: lets tests import the app's TypeScript modules
// using the same extensionless relative specifiers the Next build uses, plus
// Next's cache entry point.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/cache" || specifier === "next/server") {
      try {
        return nextResolve(`${specifier}.js`, context);
      } catch {
        // fall through
      }
    }
    if (context.parentURL && (specifier.startsWith("./") || specifier.startsWith("../"))) {
      for (const suffix of [".ts", "/index.ts"]) {
        try {
          const candidate = new URL(specifier + suffix, context.parentURL);
          if (existsSync(fileURLToPath(candidate))) {
            return { url: candidate.href, shortCircuit: true };
          }
        } catch {
          // try the next suffix
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
