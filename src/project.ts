import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const managers = {
  "package-lock.json": ["npm", "ci", "--no-audit", "--no-fund"],
  "npm-shrinkwrap.json": ["npm", "ci", "--no-audit", "--no-fund"],
  "pnpm-lock.yaml": ["pnpm", "install", "--frozen-lockfile"],
  "bun.lock": ["bun", "install", "--frozen-lockfile"],
  "yarn.lock": ["yarn", "install", "--frozen-lockfile"],
} as Record<string, string[]>;

export class Stop extends Error {}

const git = (cwd: string, args: string[], env = {}) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1e9, env: { ...process.env, ...env } }).trim();
const tryGit = (cwd: string, ...args: string[]) => {
  try {
    return git(cwd, args);
  } catch {
    return "";
  }
};

export type Project = { root: string; repo: string; lock: string; install: string[]; from: string; label: string };

/** Finds the lockfile and the commit that still has the old versions. */
export function findProject(cwd: string, from?: string): Project {
  const repo = tryGit(cwd, "rev-parse", "--show-toplevel");
  if (!repo) throw new Stop("This folder is not in a git repository. rundiff finds the old versions in git.");
  let root = fs.realpathSync(cwd);
  let lock: string | undefined;
  while (!(lock = Object.keys(managers).find((f) => fs.existsSync(path.join(root, f))))) {
    if (root === fs.realpathSync(repo) || root === path.dirname(root)) throw new Stop("No lockfile found. rundiff reads package-lock.json, pnpm-lock.yaml, yarn.lock or bun.lock.");
    root = path.dirname(root);
  }
  if (!fs.existsSync(path.join(root, "node_modules"))) throw new Stop(`Your packages are not installed. Run ${managers[lock]![0]} install first.`);
  const done = (commit: string, label: string) => ({ root, repo: fs.realpathSync(repo), lock: lock!, install: managers[lock!]!, from: commit, label });
  const differs = (commit: string) => commit && tryGit(root, "cat-file", "-t", `${commit}:./${lock}`) === "blob" && git(root, ["diff", "--name-only", commit, "--", lock!]) !== "";

  if (from) {
    const commit = tryGit(root, "rev-parse", "--verify", `${from}^{commit}`);
    if (!commit) throw new Stop(`git does not know "${from}".`);
    if (!differs(commit)) throw new Stop(`${lock} is the same as in ${from}, so no dependency changed.`);
    return done(commit, from);
  }
  if (differs("HEAD")) return done(tryGit(root, "rev-parse", "HEAD"), "your last commit");
  const main = [tryGit(root, "rev-parse", "--abbrev-ref", "origin/HEAD"), "origin/main", "origin/master", "main", "master"].find((b) => b && tryGit(root, "rev-parse", "--verify", b));
  const base = main && tryGit(root, "merge-base", "HEAD", main);
  if (base && differs(base)) return done(base, main!);
  const previous = tryGit(root, "log", "-1", "--format=%H", "--", lock);
  const parent = previous && tryGit(root, "rev-parse", "--verify", `${previous}^`);
  if (parent && differs(parent)) return done(parent, `the commit before "${tryGit(root, "log", "-1", "--format=%s", previous)}"`);
  throw new Stop(`${lock} has not changed. Update a dependency first, or name an older commit with --from.`);
}

/** Puts the project as it was, with its old packages, into an empty folder. Your own folder is not touched. */
export async function restore(project: Project, folder: string): Promise<string> {
  const index = path.join(folder, "index");
  const copy = path.join(folder, "project");
  git(project.repo, ["read-tree", project.from], { GIT_INDEX_FILE: index });
  git(project.repo, ["checkout-index", "--all", `--prefix=${copy}/`], { GIT_INDEX_FILE: index });
  const root = path.join(copy, path.relative(project.repo, project.root));
  // Tests often need the .env files that git does not keep.
  for (const file of tryGit(project.repo, "ls-files", "--others", "--", ":(glob)**/.env*", ":(exclude,glob)**/node_modules/**").split("\n")) {
    const target = path.join(copy, file);
    if (file && !fs.existsSync(target) && fs.existsSync(path.dirname(target))) fs.copyFileSync(path.join(project.repo, file), target);
  }
  const log = path.join(folder, "install.log");
  if (await run(project.install, root, log)) throw new Stop(`Could not install the old versions with "${project.install.join(" ")}":\n${tail(log)}`);
  return root;
}

export const tail = (file: string, lines = 25) => fs.readFileSync(file, "utf8").trimEnd().split("\n").slice(-lines).join("\n");

/** Runs a command to its end, or until you press Ctrl-C, and keeps what it printed. */
export function run(command: string[], cwd: string, log: string, env = {}, live = false): Promise<number> {
  return new Promise((resolve, reject) => {
    const out = fs.openSync(log, "w");
    const child = spawn(command[0]!, command.slice(1), { cwd, stdio: live ? "inherit" : ["ignore", out, out], env: { ...process.env, ...env }, shell: process.platform === "win32" });
    const wait = () => {}; // Ctrl-C reaches the command by itself. rundiff stays to show the result.
    process.on("SIGINT", wait);
    child.on("error", (e) => reject(new Stop(`Could not run "${command.join(" ")}": ${e.message}`)));
    child.on("close", (code, signal) => {
      process.off("SIGINT", wait);
      fs.closeSync(out);
      resolve(signal ? 0 : (code ?? 1));
    });
  });
}
