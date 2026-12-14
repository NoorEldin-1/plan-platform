// Documentation check: every relative markdown link in README.md, CHANGELOG.md and docs/** must resolve to a file,
// and tracked docs must not reference local-only planning files. Run with `node scripts/check-docs.mjs`.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const files = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (name.endsWith('.md')) files.push(full);
  }
}
walk(join(root, 'docs'));
files.push(join(root, 'README.md'), join(root, 'CHANGELOG.md'));

const forbidden = [/PLAN\.md/, /docs\/plans\//, /docs\/acceptance\//, /Developer-Specification/];
const problems = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  const rel = file.slice(root.length + 1);
  for (const re of forbidden)
    if (re.test(text)) problems.push(`${rel}: references a local-only file (${re})`);
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = m[1].split('#')[0];
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    if (!existsSync(resolve(dirname(file), target))) problems.push(`${rel}: broken link ${m[1]}`);
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`docs ok (${files.length} files)`);
