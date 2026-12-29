import type { PairResult } from "./compare.ts";

export type Report = { label: string; command: string; before: number; after: number; direct: PairResult[]; indirect: PairResult[]; tools: PairResult[]; gone: string[] };

const plural = (n: number, word: string) => `${n.toLocaleString("en")} ${word}${n === 1 ? "" : "s"}`;
const version = (p: PairResult) => `${p.name} ${p.before ? p.before.version : "new"} → ${p.after?.version}`;

export function print(report: Report, style: "color" | "plain" | "markdown"): string {
  const paint = (code: number) => (text: string) => (style === "color" ? `\x1b[${code}m${text}\x1b[0m` : text);
  const [bold, dim, red, green, cyan, yellow] = [1, 2, 31, 32, 36, 33].map(paint) as [typeof String, ...any];
  const md = style === "markdown";
  const out: string[] = [];
  const all = [...report.direct, ...report.indirect];
  const shown = all.filter((p) => p.files.length || p.scripts.length);
  const total = (key: "ran" | "changed") => all.reduce((n, p) => n + p[key], 0);

  const packages = plural(all.length, "package");
  out.push(bold(`${packages} changed since ${report.label}: ${plural(total("changed"), "line")} of JavaScript.`));
  out.push(bold(total("ran") ? `"${report.command}" runs ${total("ran").toLocaleString("en")} of them, in ${plural(all.filter((p) => p.ran).length, "package")}.` : `"${report.command}" runs none of them.`));
  if (report.before === 0 && report.after !== 0) out.push("", red(`It worked with the old versions and fails with the new ones (exit code ${report.after}).`));
  if (report.before !== 0) out.push("", yellow(`It already failed with the old versions (exit code ${report.before}), so some code may not have run.`));

  for (const p of shown) {
    const title = `${version(p)}`;
    const note = `${plural(p.ran, "line")} of ${p.changed.toLocaleString("en")}${report.indirect.includes(p) ? ", not used by you directly" : ""}`;
    out.push("", md ? `<details><summary><b>${title}</b>: ${note}</summary>\n` : `${bold(title)}  ${dim(note)}`);
    if (md) out.push("```diff");
    for (const s of p.scripts) out.push(yellow(`! runs when installed: ${s}`));
    for (const f of p.files) {
      out.push(cyan(`${md ? "@@ " : "  "}${f.file}${f.was ? ` (was ${f.was})` : ""}${md ? " @@" : ""}`));
      const width = String(Math.max(...f.lines.map((l) => l.number))).length;
      f.lines.forEach((l, i) => {
        if (l.gap && (i || l.where)) out.push(dim(`${md ? "  " : "    "}${" ".repeat(width)} ${i ? "⋯ " : ""}${l.where ? `in ${l.where}` : ""}`));
        const number = String(l.number || "").padStart(width);
        const line = md ? `${l.sign} ${number} ${l.text}` : `    ${number} ${l.sign} ${l.text}`;
        out.push(l.sign === "+" ? green(line) : l.sign === "-" ? red(line) : dim(line));
      });
    }
    if (md) out.push("```", "</details>");
  }

  const rest = (title: string, items: string[]) => items.length && out.push("", `${bold(title)} ${dim(items.join(", "))}`);
  rest("Changed, but nothing you ran:", all.filter((p) => !shown.includes(p)).map(version));
  rest("Changed files that are not JavaScript, so rundiff cannot follow them:", all.filter((p) => p.hidden.length).map((p) => `${p.name} (${p.hidden.slice(0, 3).join(", ")}${p.hidden.length > 3 ? ", …" : ""})`));
  rest("No longer installed:", report.gone);
  rest("Only used by your tools (add --dev to read them):", report.tools.map((p) => `${version(p)}${p.ran ? ` (${plural(p.ran, "line")})` : ""}`));
  return out.join("\n") + "\n";
}
