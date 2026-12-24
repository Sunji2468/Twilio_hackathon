/* Temporary one-off codemod (deleted after use): propagates `await` and `async` through code that now calls the
 * asynchronous database executor. Type driven: any call expression whose type is a Promise and that is not already
 * awaited gets `await`; its enclosing function becomes async. Repeats until nothing changes. */
const { Project, SyntaxKind, Node } = require('ts-morph');

const project = new Project({ tsConfigFilePath: 'tsconfig.server.json' });
const files = () => project.getSourceFiles().filter((f) => /[\\/](server|tests)[\\/]/.test(f.getFilePath()) && !/generated/.test(f.getFilePath()));

const isPromise = (t) => {
  const sym = t.getSymbol();
  return !!sym && sym.getName() === 'Promise';
};

function enclosingFunction(node) {
  let p = node.getParent();
  while (p) {
    if (Node.isFunctionDeclaration(p) || Node.isFunctionExpression(p) || Node.isArrowFunction(p) || Node.isMethodDeclaration(p)) return p;
    if (Node.isGetAccessorDeclaration(p) || Node.isSetAccessorDeclaration(p) || Node.isConstructorDeclaration(p)) return null;
    p = p.getParent();
  }
  return null;
}

function shouldAwait(call) {
  const parent = call.getParent();
  if (!parent) return false;
  if (Node.isAwaitExpression(parent) || Node.isReturnStatement(parent) || Node.isVoidExpression(parent)) return false;
  if (Node.isArrowFunction(parent) && parent.getBody() === call) return false; // concise body returns the promise
  if (Node.isPropertyAccessExpression(parent) && ['then', 'catch', 'finally'].includes(parent.getName())) return false;
  // Promise.all([...]) / Promise.allSettled(...) arguments
  let up = parent;
  while (up && (Node.isArrayLiteralExpression(up) || Node.isParenthesizedExpression(up) || Node.isSpreadElement(up))) up = up.getParent();
  if (up && Node.isCallExpression(up) && /^Promise\.(all|allSettled|race|any)$/.test(up.getExpression().getText())) return false;
  return true;
}

let pass = 0;
let total = 0;
for (;;) {
  pass++;
  const edits = new Map(); // file -> [{pos, text}]
  const asyncFns = new Map(); // file -> Map(fn pos -> info)
  const warnings = [];
  for (const f of files()) {
    const list = [];
    const fnSet = new Map();
    for (const call of f.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      let t;
      try { t = call.getType(); } catch { continue; }
      if (!isPromise(t) || !shouldAwait(call)) continue;
      const parent = call.getParent();
      const needsParens = Node.isPropertyAccessExpression(parent) || Node.isElementAccessExpression(parent) || Node.isNonNullExpression(parent)
        || (Node.isCallExpression(parent) && parent.getExpression() === call) || Node.isTemplateSpan(parent) === false && false;
      if (needsParens) { list.push({ pos: call.getEnd(), text: ')' }); list.push({ pos: call.getStart(), text: '(await ' }); }
      else list.push({ pos: call.getStart(), text: 'await ' });
      const fn = enclosingFunction(call);
      if (!fn) warnings.push(`${f.getFilePath()}:${call.getStartLineNumber()} await at module level`);
      else if (!fn.isAsync()) fnSet.set(fn.getStart(), fn);
    }
    for (const fn of fnSet.values()) {
      if (Node.isFunctionDeclaration(fn) || Node.isFunctionExpression(fn)) {
        if (fn.isGenerator && fn.isGenerator()) { warnings.push(`${f.getFilePath()}:${fn.getStartLineNumber()} generator needs await`); continue; }
        const kw = fn.getFirstChildByKind(SyntaxKind.FunctionKeyword);
        list.push({ pos: kw.getStart(), text: 'async ' });
      } else if (Node.isArrowFunction(fn)) {
        list.push({ pos: fn.getStart(), text: 'async ' });
      } else if (Node.isMethodDeclaration(fn)) {
        list.push({ pos: fn.getNameNode().getStart(), text: 'async ' });
      }
      const rt = fn.getReturnTypeNode && fn.getReturnTypeNode();
      if (rt && !/^Promise</.test(rt.getText())) { list.push({ pos: rt.getEnd(), text: '>' }); list.push({ pos: rt.getStart(), text: 'Promise<' }); }
    }
    if (list.length) edits.set(f, list);
  }
  if (!edits.size) { console.log(`pass ${pass}: nothing to do`); warnings.forEach((w) => console.log('WARN', w)); break; }
  let n = 0;
  for (const [f, list] of edits) {
    // apply from the end of the file so earlier positions stay valid; at equal positions keep insertion order reversed
    const text = f.getFullText();
    const sorted = list.map((e, i) => ({ ...e, i })).sort((a, b) => (b.pos - a.pos) || (b.i - a.i));
    let out = text;
    const seen = new Set();
    for (const e of sorted) {
      const key = `${e.pos}:${e.text}`;
      if (seen.has(key)) continue; // same function flagged twice
      seen.add(key);
      out = out.slice(0, e.pos) + e.text + out.slice(e.pos);
      n++;
    }
    f.replaceWithText(out);
  }
  total += n;
  console.log(`pass ${pass}: ${n} insertions in ${edits.size} files`);
  if (pass >= 40) { console.log('stopping after 40 passes'); break; }
}
project.saveSync();
console.log(`done, ${total} insertions`);
