import fs from "node:fs";
import path from "node:path";

export type Package = { name: string; version: string; dir: string };

const readJson = (file: string) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const list = (dir: string) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** The project folder and the folders of its workspaces: every folder with a package.json of its own. */
function projectFolders(root: string, depth = 0): string[] {
  const entries = list(root);
  const inner = entries.filter((e) => e.isDirectory() && e.name !== "node_modules" && e.name !== ".git");
  return [...(entries.some((e) => e.name === "package.json") ? [root] : []), ...(depth < 4 ? inner.flatMap((e) => projectFolders(path.join(root, e.name), depth + 1)) : [])];
}

/** Every installed copy of every package. Links are skipped: pnpm and bun keep the real folders under a dot folder. */
export function installed(root: string): Package[] {
  const found: Package[] = [];
  const add = (dir: string) => {
    const json = readJson(path.join(dir, "package.json"));
    if (json?.name && json.version) found.push({ name: json.name, version: json.version, dir });
    scan(path.join(dir, "node_modules"));
  };
  const scan = (folder: string) => {
    for (const e of list(folder)) {
      if (!e.isDirectory()) continue;
      const dir = path.join(folder, e.name);
      if (e.name === ".pnpm" || e.name === ".bun") for (const copy of list(dir)) scan(path.join(dir, copy.name, "node_modules"));
      else if (e.name.startsWith("@")) for (const inner of list(dir)) inner.isDirectory() && add(path.join(dir, inner.name));
      else if (!e.name.startsWith(".")) add(dir);
    }
  };
  for (const folder of projectFolders(root)) scan(path.join(folder, "node_modules"));
  return found;
}

/** Folders of the packages that the project itself needs, as opposed to its tools (devDependencies). */
export function shipped(root: string): { direct: Set<string>; all: Set<string> } {
  const direct = new Set<string>();
  const all = new Set<string>();
  const find = (name: string, from: string): string | null => {
    for (let dir = from; ; dir = path.dirname(dir)) {
      const candidate = path.join(dir, "node_modules", name);
      if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
      if (dir === path.dirname(dir)) return null;
    }
  };
  const follow = (from: string, top: boolean) => {
    const json = readJson(path.join(from, "package.json"));
    for (const name of Object.keys({ ...json?.dependencies, ...json?.optionalDependencies, ...json?.peerDependencies })) {
      const dir = find(name, from);
      if (!dir) continue;
      if (top) direct.add(dir);
      if (all.has(dir)) continue;
      all.add(dir);
      follow(dir, false);
    }
  };
  for (const folder of projectFolders(root)) follow(fs.realpathSync(folder), true);
  return { direct, all };
}

export type Pair = { name: string; before?: Package; after?: Package };

const byVersion = (a: Package, b: Package) => a.version.localeCompare(b.version, undefined, { numeric: true });

/** Which version was replaced by which. A project can hold several versions of one package at once. */
export function changedPairs(before: Package[], after: Package[]): Pair[] {
  const pairs: Pair[] = [];
  for (const name of new Set([...before, ...after].map((p) => p.name))) {
    const unique = (l: Package[]) => [...new Map(l.filter((p) => p.name === name).map((p) => [p.version, p])).values()].sort(byVersion);
    const [olds, news] = [unique(before), unique(after)];
    const gone = olds.filter((o) => !news.some((n) => n.version === o.version));
    const come = news.filter((n) => !olds.some((o) => o.version === n.version));
    for (let i = 1; i <= Math.max(gone.length, come.length); i++) {
      pairs.push({ name, before: gone.at(-i) ?? olds.at(-1), after: come.at(-i) ?? news.at(-1) });
    }
  }
  return pairs;
}
