import { registerHooks } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "../src");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/app/api/utils/sql" || specifier.endsWith("/api/utils/sql")) {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export default async function sql(){return [];}",
      };
    }

    let candidateBase = null;
    if (specifier.startsWith("@/")) {
      candidateBase = path.join(srcRoot, specifier.slice(2));
    } else if (specifier.startsWith(".") && context.parentURL?.startsWith("file://")) {
      const parentPath = new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1");
      candidateBase = path.resolve(path.dirname(parentPath), specifier);
    }

    if (candidateBase) {
      for (const ext of ["", ".ts", ".mts", ".js", ".mjs"]) {
        const full = candidateBase + ext;
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return { shortCircuit: true, url: pathToFileURL(full).href };
        }
      }
    }

    return nextResolve(specifier, context);
  },
});
