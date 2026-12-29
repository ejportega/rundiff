import fs from "node:fs";
import path from "node:path";
import { diffArrays } from "diff";
import { codeLines, isMinified, type Line, type Token } from "./lines.ts";
import type { Pair } from "./packages.ts";
import type { Ran } from "./ran.ts";

export type Shown = { sign: "+" | "-" | " "; number: number; text: string; gap?: boolean; where?: string };
export type FileResult = { file: string; was?: string; lines: Shown[]; count: number };
export type PairResult = Pair & { files: FileResult[]; changed: number; ran: number; loaded: boolean; scripts: string[]; hidden: string[] };

type Files = Map<string, Ran>;
type Entry = { sign: "+" | "-" | " "; line: Line; hunk: number; ran: boolean };

const silent = new Set(["{", "}", ",", ";"]);
const count = <T>(list: T[], test: (item: T) => unknown) => list.reduce((n, item) => n + (test(item) ? 1 : 0), 0);

export function comparePair(pair: Pair, before: Files = new Map(), after: Files = new Map()): PairResult {
  // A file that ran on one side only is still compared with its other version, so only real changes count.
  before = new Map([...asleep(pair.before, after, before), ...before]);
  after = new Map([...asleep(pair.after, before, after), ...after]);
  const files = matchFiles(before, after).map(([was, file]) => ({ was, file, entries: compareFile(before.get(was ?? ""), after.get(file ?? "")) }));
  hideMoved(files.flatMap((f) => f.entries));
  const results = files
    .map(({ was, file, entries }) => show(file ?? was!, was, entries, before.get(was ?? ""), after.get(file ?? "")))
    .filter((f) => f.count) as FileResult[];
  const loaded = before.size + after.size > 0;
  if (loaded) results.unshift(...entryPoints(pair));
  const { changed, hidden } = size(pair);
  return { ...pair, files: results, changed, hidden, ran: results.reduce((n, f) => n + (f.file === "package.json" ? 0 : f.count), 0), loaded, scripts: installScripts(pair) };
}

/** Files that ran in the other version, and are here too but did not run. */
function asleep(pack: Pair["before"], other: Files, own: Files): Files {
  const files = [...other.keys()].filter((f) => pack && !own.has(f) && fs.existsSync(path.join(pack.dir, f)));
  return new Map(files.map((f) => {
    const source = fs.readFileSync(path.join(pack!.dir, f), "utf8").replace(/^\uFEFF/, "");
    return [f, { source, chars: new Uint8Array(source.length), functions: [] }];
  }));
}

/** Pairs the files that ran, by path, then by how much code they share (bundlers put a hash in file names). */
function matchFiles(before: Files, after: Files): [string | undefined, string | undefined][] {
  const pairs: [string | undefined, string | undefined][] = [];
  const olds = new Map<string, Set<string>>();
  const keys = (ran: Ran) => new Set(codeLines(ran.source).map((l) => l.key).filter((k) => k.length > 12));
  for (const [file, ran] of before) after.has(file) ? pairs.push([file, file]) : olds.set(file, keys(ran));
  for (const [file, ran] of after) {
    if (before.has(file)) continue;
    const mine = keys(ran);
    let best: string | undefined;
    let most = 0.3;
    for (const [old, theirs] of olds) {
      const shared = count([...mine], (k) => theirs.has(k)) / Math.max(1, Math.min(mine.size, theirs.size));
      if (shared > most) (best = old), (most = shared);
    }
    if (best) olds.delete(best);
    pairs.push([best, file]);
  }
  for (const old of olds.keys()) pairs.push([old, undefined]);
  return pairs;
}

function compareFile(before?: Ran, after?: Ran): Entry[] {
  if (before && after && before.source === after.source) return [];
  const olds = before ? codeLines(before.source) : [];
  const news = after ? codeLines(after.source) : [];
  const parts = diffArrays(olds.map((l) => l.key), news.map((l) => l.key), { timeout: 5000 }) ?? [
    { removed: true, added: false, count: olds.length },
    { removed: false, added: true, count: news.length },
  ];
  const entries: Entry[] = [];
  let [i, j, hunk] = [0, 0, 0];
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p]!;
    if (!part.added && !part.removed) {
      for (let k = 0; k < part.count; k++) entries.push({ sign: " ", line: news[j + k]!, hunk: -1, ran: false });
      i += part.count;
      j += part.count;
      continue;
    }
    const pair = [part, parts[p + 1]?.added !== parts[p + 1]?.removed ? parts[++p]! : undefined];
    const gone = olds.slice(i, (i += pair.find((x) => x?.removed)?.count ?? 0));
    const come = news.slice(j, (j += pair.find((x) => x?.added)?.count ?? 0));
    const changed = changedTokens(gone, come);
    const ran = (line: Line, source?: Ran) => line.tokens.some((t) => changed.has(t) && !t.quiet && source!.chars[t.start]);
    for (const line of gone) entries.push({ sign: "-", line, hunk, ran: ran(line, before) });
    for (const line of come) entries.push({ sign: "+", line, hunk, ran: ran(line, after) });
    hunk++;
  }
  return entries;
}

/** The words that really differ between the lines taken out and the lines put in. */
function changedTokens(gone: Line[], come: Line[]): Set<Token> {
  const [olds, news] = [gone.flatMap((l) => l.tokens), come.flatMap((l) => l.tokens)];
  const changed: Token[] = [];
  const parts = diffArrays(olds.map((t) => t.text), news.map((t) => t.text), { timeout: 1000 });
  if (!parts) changed.push(...olds, ...news);
  let [i, j] = [0, 0];
  for (const part of parts ?? []) {
    if (part.removed) changed.push(...olds.slice(i, i + part.count));
    if (part.added) changed.push(...news.slice(j, j + part.count));
    if (!part.added) i += part.count;
    if (!part.removed) j += part.count;
  }
  const loud = changed.filter((t) => !silent.has(t.text) && t.text !== "(" && t.text !== ")");
  return new Set(loud.length ? loud : changed.filter((t) => !silent.has(t.text)));
}

/** Three or more lines in a row that were taken out in one place and put back in another have only moved. */
function hideMoved(entries: Entry[]) {
  const runs = (sign: "+" | "-") => {
    const list = entries.filter((e) => e.sign === sign);
    const map = new Map<string, Entry[]>();
    for (let i = 0; i + 2 < list.length; i++) {
      const three = list.slice(i, i + 3);
      const key = three.map((e) => e.line.key).join("\n");
      if (three.reduce((n, e) => n + e.line.tokens.length, 0) >= 10) map.set(key, [...(map.get(key) ?? []), ...three]);
    }
    return map;
  };
  const [gone, come] = [runs("-"), runs("+")];
  for (const [key, list] of gone) for (const e of come.has(key) ? [...list, ...come.get(key)!] : []) e.ran = false;
}

function show(file: string, was: string | undefined, entries: Entry[], before?: Ran, after?: Ran): FileResult {
  const lines: Shown[] = [];
  // Two unchanged lines on each side, for orientation.
  const near = new Set<number>();
  entries.forEach((e, i) => {
    if (!e.ran) return;
    near.add(i);
    for (const step of [-1, 1]) for (let n = i + step; Math.abs(n - i) < 3 && entries[n]?.sign === " "; n += step) near.add(n);
  });
  let last = -2;
  entries.forEach((e, i) => {
    if (!near.has(i)) return;
    const gap = i > last + 1;
    lines.push({ sign: e.sign, number: e.line.number, text: e.line.text.slice(0, 240), gap, where: gap ? inside(e.sign === "-" ? before : after, e.line) : undefined });
    last = i;
  });
  return { file, was: was !== file ? was : undefined, lines, count: count(entries, (e) => e.ran) };
}

/** The function that a line belongs to. */
const inside = (ran: Ran | undefined, line: Line) => ran?.functions.filter((f) => f.start < line.tokens[0]!.start && f.end > line.tokens[0]!.start).sort((a, b) => a.end - a.start - (b.end - b.start))[0]?.name;

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []));

/** How many lines of JavaScript changed in the whole package, and which files cannot be read as code. */
function size({ before, after }: Pair) {
  const files = (dir?: string) => new Map(dir ? walk(dir).map((f) => [path.relative(dir, f), f]) : []);
  const [olds, news] = [files(before?.dir), files(after?.dir)];
  let changed = 0;
  const hidden: string[] = [];
  for (const file of new Set([...olds.keys(), ...news.keys()])) {
    const read = (f?: string) => (f ? fs.readFileSync(f) : Buffer.alloc(0));
    if (/\.(node|wasm)$/.test(file) && !read(olds.get(file)).equals(read(news.get(file)))) hidden.push(file);
    if (!/\.[cm]?js$/.test(file)) continue;
    const tally = new Map<string, number>();
    const [x, y] = [read(olds.get(file)).toString(), read(news.get(file)).toString()];
    if (x === y) continue;
    const split = (code: string) => (isMinified(code) ? codeLines(code).map((l) => l.key) : code.split(/\r?\n/).filter((l) => l.trim()));
    for (const l of split(y)) tally.set(l, (tally.get(l) ?? 0) + 1);
    for (const l of split(x)) tally.set(l, (tally.get(l) ?? 0) - 1);
    for (const n of tally.values()) changed += Math.abs(n);
  }
  return { changed, hidden };
}

const manifest = (pack: Pair["before"]) => (pack ? JSON.parse(fs.readFileSync(path.join(pack.dir, "package.json"), "utf8")) : {});

/** The part of package.json that decides which file you get. New entries next to the old ones change nothing for you. */
function entryPoints({ before, after }: Pair): FileResult[] {
  if (!before || !after) return [];
  const [olds, news] = [manifest(before), manifest(after)];
  const lines = ["type", "main", "exports"].flatMap((key): Shown[] => {
    const write = (value: unknown) => (value === undefined ? [] : `${JSON.stringify(key)}: ${JSON.stringify(value, null, 2)}`.split("\n"));
    const parts = diffArrays(write(olds[key]), write(news[key]));
    if (key in olds && !parts.some((p) => p.removed)) return [];
    return parts.flatMap((p) => (p.added || p.removed ? p.value.map((text): Shown => ({ sign: p.added ? "+" : "-", number: 0, text })) : []));
  });
  return lines.length ? [{ file: "package.json", lines: lines.slice(0, 20), count: lines.length }] : [];
}

/** Scripts that run on your machine when the package is installed. */
function installScripts({ before, after }: Pair): string[] {
  const [olds, news] = [manifest(before).scripts ?? {}, manifest(after).scripts ?? {}];
  return ["preinstall", "install", "postinstall"].filter((s) => news[s] && news[s] !== olds[s]).map((s) => `"${s}": ${JSON.stringify(news[s])}`);
}
