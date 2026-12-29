import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Package } from "./packages.ts";

export type Ran = {
  source: string;
  /** 1 for every character that ran. */
  chars: Uint8Array;
  /** Named functions, outermost first. */
  functions: { name: string; start: number; end: number }[];
};
type Script = { url: string; functions: { functionName: string; ranges: { startOffset: number; endOffset: number; count: number }[] }[] };

/** What ran in each file of each package, from the files that Node wrote: "name@version" to file to what ran. */
export function whatRan(folder: string, packages: Package[]): Map<string, Map<string, Ran>> {
  const owners = new Map(packages.map((p) => [fs.realpathSync(p.dir), p]));
  const result = new Map<string, Map<string, Ran>>();
  for (const file of fs.readdirSync(folder)) {
    let scripts: Script[];
    try {
      scripts = JSON.parse(fs.readFileSync(path.join(folder, file), "utf8")).result;
    } catch {
      continue; // cut off because its process was killed while writing
    }
    for (const script of scripts) {
      const cut = script.url.lastIndexOf("/node_modules/");
      if (cut < 0) continue;
      let full: string;
      try {
        full = script.url.startsWith("file:") ? fileURLToPath(script.url.replace(/[?#].*$/, "")) : script.url;
      } catch {
        continue;
      }
      let dir = path.dirname(full);
      while (!owners.has(dir) && path.basename(dir) !== "node_modules" && dir !== path.dirname(dir)) dir = path.dirname(dir);
      const owner = owners.get(dir);
      if (!owner) continue;
      const key = `${owner.name}@${owner.version}`;
      const files = result.get(key) ?? result.set(key, new Map()).get(key)!;
      const inner = path.relative(dir, full).replaceAll("\\", "/");
      let ran = files.get(inner);
      if (!ran) {
        const source = fs.readFileSync(full, "utf8").replace(/^\uFEFF/, "");
        files.set(inner, (ran = { source, chars: new Uint8Array(source.length), functions: script.functions.filter((f) => f.functionName).map((f) => ({ name: f.functionName, start: f.ranges[0]!.startOffset, end: f.ranges[0]!.endOffset })) }));
      }
      const here = new Uint8Array(ran.source.length);
      for (const f of script.functions) for (const r of f.ranges) here.fill(r.count ? 1 : 0, r.startOffset, r.endOffset);
      for (let i = 0; i < here.length; i++) ran.chars[i]! |= here[i]!;
    }
  }
  return result;
}
