#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { comparePair } from "./compare.ts";
import { changedPairs, installed, shipped } from "./packages.ts";
import { print } from "./print.ts";
import { findProject, restore, run, Stop, tail } from "./project.ts";
import { whatRan } from "./ran.ts";

const help = `rundiff: updated your dependencies? See only the changed lines your project really runs.

  npx rundiff npm test            compare with the versions before the update
  npx rundiff node server.js      any command works; stop a server with Ctrl-C

  --from <commit>   where the old versions are (found by itself if you leave it out)
  --dev             also show the packages that only your tools use
  --md              print Markdown, for a pull request comment

It runs your command twice: here with the new versions, and in a temporary copy with the old ones.
Nothing in your project is changed.`;

async function main() {
  const args = process.argv.slice(2);
  const flags = { from: undefined as string | undefined, dev: false, md: false };
  while (args[0]?.startsWith("-")) {
    const flag = args.shift()!;
    if (flag === "--from" && args[0]) flags.from = args.shift();
    else if (flag === "--dev") flags.dev = true;
    else if (flag === "--md") flags.md = true;
    else if (flag === "--") break;
    else return void console.log(help), (process.exitCode = flag === "--help" || flag === "-h" ? 0 : 2);
  }
  if (!args.length) return void console.log(help), (process.exitCode = 2);

  const say = (text: string) => process.stderr.write(`${text}\n`);
  const here = fs.realpathSync(process.cwd());
  const project = findProject(here, flags.from);
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rundiff-")));
  process.on("exit", () => fs.rmSync(folder, { recursive: true, force: true }));
  for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(1));

  say(`Installing the old versions (${project.label}) in a temporary folder…`);
  const oldRoot = await restore(project, folder);
  const [olds, news] = [installed(oldRoot), installed(project.root)];
  const pairs = changedPairs(olds, news);
  if (!pairs.length) throw new Stop(`${project.lock} changed, but the installed packages are the same as before. Run ${project.install[0]} install first.`);

  const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), "hook.cjs");
  const record = async (name: string, cwd: string) => {
    const env = { NODE_V8_COVERAGE: path.join(folder, name), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${JSON.stringify(hook)}`.trim() };
    fs.mkdirSync(env.NODE_V8_COVERAGE);
    say(`Running "${args.join(" ")}" with the ${name} versions… (Ctrl-C ends it)`);
    const code = await run(args, cwd, path.join(folder, `${name}.log`), env);
    return { code, ran: whatRan(env.NODE_V8_COVERAGE, name === "old" ? olds : news) };
  };
  const before = await record("old", path.join(oldRoot, path.relative(project.root, here)));
  const after = await record("new", here);
  if (!before.ran.size && !after.ran.size) throw new Stop(`"${args.join(" ")}" ran no code from your packages. It has to run on Node, because Bun, Deno and other languages do not record what runs. Its last lines were:\n${tail(path.join(folder, "new.log"))}`);

  const key = (p?: { name: string; version: string }) => `${p?.name}@${p?.version}`;
  const results = pairs.filter((p) => p.after).map((p) => comparePair(p, before.ran.get(key(p.before)), after.ran.get(key(p.after)))).sort((a, b) => a.name.localeCompare(b.name));
  const needed = shipped(project.root);
  const folders = new Map<string, string[]>();
  for (const p of news) folders.set(key(p), [...(folders.get(key(p)) ?? []), fs.realpathSync(p.dir)]);
  const isIn = (set: Set<string>) => (p: (typeof results)[number]) => folders.get(key(p.after))!.some((dir) => set.has(dir));
  const direct = results.filter(isIn(needed.direct));
  const others = results.filter((p) => !direct.includes(p));
  // If only tools changed, the tools are what you want to read.
  const dev = flags.dev || !results.some(isIn(needed.all));
  const indirect = others.filter((p) => dev || isIn(needed.all)(p));
  const report = { label: project.label, command: args.join(" "), before: before.code, after: after.code, direct, indirect, tools: others.filter((p) => !indirect.includes(p)), gone: pairs.filter((p) => !p.after).map((p) => key(p.before)) };

  const text = print(report, flags.md ? "markdown" : process.stdout.isTTY ? "color" : "plain");
  if (before.code === 0 && after.code !== 0) {
    say(`\n${tail(path.join(folder, "new.log"))}\n`);
    process.exitCode = 1;
  }
  if (before.code !== 0) say(`\nWith the old versions, "${args.join(" ")}" ended with:\n${tail(path.join(folder, "old.log"))}\n`);
  const pager = process.stdout.isTTY && text.split("\n").length > process.stdout.rows && spawnSync("less", ["-RFX"], { input: text, stdio: ["pipe", "inherit", "inherit"] });
  if (!pager || pager.error) process.stdout.write(text);
}

main().catch((error) => {
  console.error(error instanceof Stop ? error.message : error);
  process.exitCode = 2;
});
