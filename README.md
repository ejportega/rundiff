# rundiff

**Updated your dependencies? See only the changed lines your project really runs.**

A dependency update changes hundreds or thousands of lines inside `node_modules`. Nobody reads them, so everybody merges and hopes. But your project uses a small part of each package, and only changes in that part can affect you.

```sh
npx rundiff npm test
```

Here is a real one. `qs` 6.14.1 looks like a harmless patch release. After it, a list with more than 20 items (`?id[]=1&id[]=2…`) stops being an array. The update changes 631 lines. The app runs 45 of them, and the reason is among them:

```
1 package changed since your last commit: 631 lines of JavaScript.
"node run.cjs" runs 45 of them, in 1 package.

qs 6.14.0 → 6.14.1  45 lines of 631
  lib/utils.js
        ⋯ in combine
    243 -     return [].concat(a, b);
    281 + var combine = function combine(a, b, arrayLimit, plainObjects) {
    ...
    290 +     var result = [].concat(a, b);
    291 +     if (result.length > arrayLimit) {
    292 +         return markOverflow(arrayToObject(result, { plainObjects: plainObjects }), result.length - 1);
```

(Shortened here. The code sample and every number on this page come from real runs.)

## How much is left to read

I took a sample API with 20 popular packages (express, zod, axios, knex, ws and others) and updated one package at a time, to each of its last three releases:

| 57 single updates | changed | you run |
|---|---|---|
| a typical one (median) | 83 lines | **3 lines** |
| all together | 217,388 lines | **1,305 lines** |

21 of the 57 changed nothing that the app runs. 45 of them left 30 lines or fewer. The largest left 191.

Four months of updates at once, 32 packages, went from 35,486 changed lines to 1,543. That took 7 seconds.

## How it works

1. It finds the old versions in git: your last commit, or where your branch left the main branch.
2. It puts the old project in a temporary folder and installs the old versions there.
3. It runs your command twice, with the old and with the new versions. Node itself records which code runs.
4. It compares the packages and shows the changed lines that ran.

It does not guess. If a line is shown, your project ran it. Reformatted code, comments, and code that only moved to another place are left out.

It also shows new install scripts, changes in how a package is loaded, and whether your command worked before the update and fails after it. Packages that only your tools use get one line each, and `--dev` shows them in full.

## Use it

| | |
|---|---|
| `npx rundiff npm test` | after an update, or on a Dependabot or Renovate branch |
| `npx rundiff node server.js` | any command that runs on Node. Use the app, stop it with Ctrl-C, then do the same for the old versions |
| `npx rundiff --from v1.4.0 npm test` | compare with an older commit or tag |
| `npx rundiff --md npm test` | Markdown, for a pull request |

On every pull request that touches the lockfile, with GitHub Actions:

```yaml
on:
  pull_request:
    paths: [package-lock.json]
jobs:
  rundiff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: actions/setup-node@v4
      - run: npm ci
      - run: npx rundiff --md npm test >> "$GITHUB_STEP_SUMMARY"
```

Works with npm, pnpm, yarn and bun lockfiles, workspaces, and Vitest, Jest, Mocha or `node --test`. If your tests need a build, put both in one command: `npx rundiff sh -c "npm run build && npm test"`.

## What it cannot do

- **It only knows what your command ran.** Code that your tests never reach is not shown. "Runs none of them" means your tests do not touch the change, not that the update is safe.
- **It is not a malware scanner.** The new version is already installed when you run it. To look before anything runs, install with `--ignore-scripts` first.
- **Your command runs twice.** If it writes to a real database, it writes twice.
- **It needs Node.** Code that runs in a browser or in Bun is not recorded, and neither is a package that was bundled into your own build.
- Yarn Plug'n'Play has no `node_modules`, so it does not work there.

Nothing in your project is changed, nothing is sent anywhere, and rundiff has no dependencies of its own.

## License

MIT
