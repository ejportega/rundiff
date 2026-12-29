import * as acorn from "acorn";

export type Token = { text: string; start: number; end: number; quiet?: boolean };
/** One line of code without its comments and spacing. `key` is what two lines are compared by. */
export type Line = { number: number; text: string; key: string; tokens: Token[] };

export const isMinified = (source: string) => source.length / source.split("\n").length > 200;

const options = { ecmaVersion: "latest", allowReturnOutsideFunction: true, allowHashBang: true, allowAwaitOutsideFunction: true } as const;

/**
 * Splits a file into lines of code. Two lines that differ only in spacing, comments, quotes or semicolons
 * get the same key, so reformatting never counts as a change.
 */
export function codeLines(source: string): Line[] {
  const found = tokenize(source);
  // Minified files hold everything on one line, so break them up at each statement.
  const minified = isMinified(source);
  const lines: Line[] = [];
  let number = 1;
  let at = 0;
  let fresh = true;
  for (const [i, token] of found.entries()) {
    for (; at < token.start; at++) if (source[at] === "\n") (number++, (fresh = true));
    if (fresh) lines.push({ number, text: "", key: "", tokens: [] });
    fresh = minified && (token.text === ";" || token.text === "{" || token.text === "}");
    const next = found[i + 1]?.text;
    const closes = next === ")" || next === "]" || next === "}";
    if (token.text === ";" || (token.text === "," && closes)) continue;
    lines.at(-1)!.tokens.push(token);
  }
  const texts = source.split("\n");
  return lines
    .filter((l) => l.tokens.length)
    .map((l) => ({ ...l, key: l.tokens.map((t) => t.text).join(" "), text: minified ? source.slice(l.tokens[0]!.start, l.tokens.at(-1)!.end) : texts[l.number - 1]!.replace(/\r$/, "") }));
}

function tokenize(source: string): Token[] {
  for (const sourceType of ["module", "script"] as const) {
    const raw: acorn.Token[] = [];
    try {
      const program = acorn.parse(source, { ...options, sourceType, onToken: raw });
      const wiring = program.body.filter(isWiring);
      let w = 0;
      return raw
        .filter((t) => t.type !== acorn.tokTypes.eof)
        .map((t) => {
          while (wiring[w] && wiring[w]!.end <= t.start) w++;
          return { text: textOf(source, t), start: t.start, end: t.end, quiet: !!wiring[w] && wiring[w]!.start <= t.start };
        })
        .filter((t, i, all) => !(t.text === "(" && all[i + 2]?.text === ")" && all[i + 3]?.text === "=>") && !(t.text === ")" && all[i - 2]?.text === "(" && all[i + 1]?.text === "=>"));
    } catch {}
  }
  return [...source.matchAll(/[\w$]+|"[^"\n]*"|'[^'\n]*'|[^\s\w$]/g)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
}

function textOf(source: string, token: acorn.Token) {
  if (token.type === acorn.tokTypes.string) return JSON.stringify((token as acorn.Token & { value: string }).value);
  // Bundlers number repeated names (isArray$1), and the numbers shift with every release.
  if (token.type === acorn.tokTypes.name) return source.slice(token.start, token.end).replace(/(?<=.)\$\d+$/, "");
  return source.slice(token.start, token.end);
}

/** Lines that only connect the package's own files. If the code behind them runs, that code is shown itself. */
function isWiring(node: acorn.Statement | acorn.ModuleDeclaration): boolean {
  const own = (e: any) => typeof e?.value === "string" && e.value.startsWith(".");
  const ownRequire = (e: any): boolean => (e?.type === "MemberExpression" ? ownRequire(e.object) : e?.type === "CallExpression" && e.callee.name === "require" && own(e.arguments[0]));
  if (node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration") return own(node.source);
  if (node.type === "ExportNamedDeclaration") return !node.declaration && (!node.source || own(node.source));
  if (node.type === "ExportDefaultDeclaration") return node.declaration.type === "Identifier";
  if (node.type === "VariableDeclaration") return node.declarations.every((d) => ownRequire(d.init));
  if (node.type !== "ExpressionStatement" || node.expression.type !== "AssignmentExpression") return false;
  let value: any = node.expression;
  while (value.type === "AssignmentExpression") {
    if (value.left.type !== "MemberExpression" || value.left.object.name !== "exports") return false;
    value = value.right;
  }
  return value.type === "Identifier" || (value.type === "UnaryExpression" && value.operator === "void");
}
