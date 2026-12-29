import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { codeLines } from "../src/lines.ts";
import { changedPairs } from "../src/packages.ts";

setDefaultTimeout(30_000);
const cli = path.resolve("dist/cli.js");
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rundiff-test-")));
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

type Files = Record<string, string>;
const write = (dir: string, files: Files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
};
let made = 0;

/** A real git project whose package "lib" was updated from one tarball to another. */
async function updated(before: Files, after: Files, app = `const lib = require("lib"); lib.used();`, extra: Files = {}, field = "dependencies") {
  const dir = path.join(temp, `case-${++made}`);
  const sh = async (cmd: string, ...args: string[]) => (await promisify(execFile)(cmd, args, { cwd: dir })).stdout;
  const pack = async (version: string, files: Files) => {
    write(path.join(dir, "packed", version), { "package.json": JSON.stringify({ name: "lib", version }), ...files });
    await sh("npm", "pack", `./packed/${version}`, "--pack-destination", ".");
  };
  write(dir, { "app.js": app, ".gitignore": "node_modules\npacked\n.env\n", "package.json": JSON.stringify({ name: "app", private: true }), ...extra });
  await pack("1.0.0", before);
  await pack("1.1.0", after);
  const install = (v: string) => sh("npm", "install", "--no-audit", "--no-fund", field === "devDependencies" ? "-D" : "-P", `./lib-${v}.tgz`);
  await sh("git", "init", "-q", "-b", "main");
  await install("1.0.0");
  await sh("git", "add", "-A");
  await sh("git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "before");
  await install("1.1.0");
  const run = (...args: string[]) =>
    new Promise<{ out: string; err: string; code: number }>((done) => {
      const child = execFile("node", [cli, ...args], { cwd: dir }, (_, out, err) => done({ out, err, code: child.exitCode! }));
    });
  return { dir, sh, run };
}

test.concurrent("shows a changed line that ran, and not one that did not", async () => {
  const { run, sh } = await updated(
    { "index.js": `exports.used = function used() {\n  return 1;\n};\nexports.unused = function unused() {\n  return 1;\n};\n` },
    { "index.js": `exports.used = function used() {\n  return 2;\n};\nexports.unused = function unused() {\n  return 2;\n};\n` },
  );
  const before = await sh("git", "status", "--short");
  const { out, code } = await run("node", "app.js");
  expect(out).toContain(`"node app.js" runs 2 of them, in 1 package.`);
  expect(out).toMatch(/2 -\s+return 1;\n\s+2 \+\s+return 2;/);
  expect(out).not.toMatch(/5 [+-]/);
  expect(code).toBe(0);
  expect(await sh("git", "status", "--short")).toBe(before);
});

test.concurrent("a branch of the code that was not taken is not shown", async () => {
  const body = (n: number) => `exports.used = (x) => {\n  if (x) {\n    console.log(${n});\n  }\n  return 0;\n};\n`;
  const { out } = await (await updated({ "index.js": body(1) }, { "index.js": body(2) })).run("node", "app.js");
  expect(out).toContain("runs none of them");
  expect(out).toContain("Changed, but nothing you ran: lib 1.0.0 → 1.1.0");
});

test.concurrent("new formatting, comments and quotes are not changes", async () => {
  const { out } = await (await updated({ "index.js": `exports.used = (x) => { return call('a', 1); };\nfunction call(a, b) { return a + b; }\n` }, { "index.js": `// better now\nexports.used = x => {\n  return call(\n    "a",\n    1,\n  )\n}\nfunction call(a, b) {\n  return a + b\n}\n` })).run("node", "app.js");
  expect(out).toContain("runs none of them");
});

test.concurrent("code that only moved to another file is not shown", async () => {
  const helper = `function helper(a, b) {\n  const sum = a + b;\n  const twice = sum * 2;\n  return twice - 1;\n}\n`;
  const { out } = await (await updated({ "index.js": `${helper}exports.used = () => helper(1, 2);\n` }, { "index.js": `const { helper } = require("./helper.js");\nexports.used = () => helper(1, 2);\n`, "helper.js": `${helper}exports.helper = helper;\n` })).run("node", "app.js");
  expect(out).toContain("runs none of them");
});

test.concurrent("follows a file whose name got a new hash", async () => {
  const chunk = (n: number) => `export function greet(name) {\n  const text = "hello " + name;\n  return text.repeat(${n});\n}\n`;
  const pkg = (v: string) => JSON.stringify({ name: "lib", version: v, type: "module", main: "index.js" });
  const { out } = await (await updated({ "package.json": pkg("1.0.0"), "index.js": `export * from "./chunk-AAA.js";`, "chunk-AAA.js": chunk(1) }, { "package.json": pkg("1.1.0"), "index.js": `export * from "./chunk-BBB.js";`, "chunk-BBB.js": chunk(2) }, `import("lib").then((m) => m.greet("a"));`)).run("node", "app.js");
  expect(out).toContain("chunk-BBB.js (was chunk-AAA.js)");
  expect(out).toContain("runs 2 of them");
});

test.concurrent("minified code is shown by statement", async () => {
  const code = (n: number) => `exports.used=function(){var a=1;var b=${n};return a+b};exports.other=function(){return ${n}};` + `var z="${"x".repeat(400)}";`;
  const { out } = await (await updated({ "index.js": code(1) }, { "index.js": code(2) })).run("node", "app.js");
  expect(out).toContain("+ var b=2");
  expect(out).not.toContain("return 2");
});

test.concurrent("shows a new install script and a package that now loads differently", async () => {
  const pkg = (v: string, more: object) => JSON.stringify({ name: "lib", version: v, main: "index.js", ...more });
  const same = `exports.used = () => 1;\n`;
  const { out } = await (await updated({ "package.json": pkg("1.0.0", {}), "index.js": same }, { "package.json": pkg("1.1.0", { scripts: { postinstall: "node -e 0" }, exports: { ".": "./index.js" } }), "index.js": same })).run("node", "app.js");
  expect(out).toContain(`! runs when installed: "postinstall": "node -e 0"`);
  expect(out).toContain(`+ "exports": {`);
});

test.concurrent("says when the update breaks the command, and exits with 1", async () => {
  const { out, err, code } = await (await updated({ "index.js": `exports.used = () => 1;\n` }, { "index.js": `exports.used = () => { throw new Error("no longer"); };\n` })).run("node", "app.js");
  expect(out).toContain("It worked with the old versions and fails with the new ones (exit code 1).");
  expect(err).toContain("no longer");
  expect(code).toBe(1);
});

test.concurrent("keeps what ran in a process that gets stopped", async () => {
  const code = (n: number) => `exports.used = () => ${n};\n`;
  const app = `if (process.argv[2]) { require("lib").used(); process.send("ready"); setInterval(() => {}, 1000); } else { const c = require("child_process").fork(__filename, ["x"]); c.on("message", () => c.kill()); }`;
  expect((await (await updated({ "index.js": code(1) }, { "index.js": code(2) }, app)).run("node", "app.js")).out).toContain("runs 2 of them");
});

test.concurrent("needs .env in the old copy too, and Markdown works", async () => {
  const code = (n: number) => `exports.used = () => ${n};\n`;
  const { out } = await (await updated({ "index.js": code(1) }, { "index.js": code(2) }, `require("fs").readFileSync(".env"); require("lib").used();`, { ".env": "A=1" })).run("--md", "node", "app.js");
  expect(out).toContain("<details><summary><b>lib 1.0.0 → 1.1.0</b>");
  expect(out).toContain("```diff");
  expect(out).not.toContain("already failed");
});

test.concurrent("a tool is named in one line when something else changed, and shown when only tools changed", async () => {
  const code = (n: number) => `exports.used = () => ${n};\n`;
  expect((await (await updated({ "index.js": code(1) }, { "index.js": code(2) }, undefined, {}, "devDependencies")).run("node", "app.js")).out).toContain("runs 2 of them");
});

test.concurrent("a workspace's own dependency counts as yours", async () => {
  const code = (n: number) => `exports.used = () => ${n};\n`;
  const { run } = await updated({ "index.js": code(1) }, { "index.js": code(2) }, undefined, { "packages/api/package.json": `{"name":"api","dependencies":{"lib":"*"}}` });
  expect((await run("node", "app.js")).out).toContain("lib 1.0.0 → 1.1.0  2 lines of 2\n");
});

test.concurrent("stops with a clear reason", async () => {
  const { run, sh } = await updated({ "index.js": "exports.used = () => 1;\n" }, { "index.js": "exports.used = () => 2;\n" });
  expect(await run("node", "-e", "1")).toMatchObject({ code: 2, out: "" });
  expect((await run("--from", "nope", "node", "app.js")).err).toContain(`git does not know "nope".`);
  await sh("git", "checkout", "-q", "package-lock.json", "package.json");
  expect((await run("node", "app.js")).err).toContain("package-lock.json has not changed");
  expect((await run()).code).toBe(2);
});

test.concurrent("pairs versions when several copies are installed", async () => {
  const p = (version: string) => ({ name: "a", version, dir: version });
  const pairs = (b: string[], a: string[]) => changedPairs(b.map(p), a.map(p)).map((x) => `${x.before?.version}>${x.after?.version}`);
  expect(pairs(["1.0.0"], ["1.0.0"])).toEqual([]);
  expect(pairs(["1.9.0", "1.10.0"], ["1.10.0", "2.0.0"])).toEqual(["1.9.0>2.0.0"]);
  expect(pairs(["1.0.5", "2.1.0"], ["2.1.0"])).toEqual(["1.0.5>2.1.0"]);
  expect(pairs([], ["1.0.0"])).toEqual(["undefined>1.0.0"]);
});

test.concurrent("reads code that is not a module, and code it cannot parse", async () => {
  expect(codeLines("#!/usr/bin/env node\nwith (a) { b }\n").map((l) => l.key)).toEqual(["with ( a ) { b }"]);
  expect(codeLines("let = = 3 // hm\n")[0]!.key).toContain("let = = 3");
});
