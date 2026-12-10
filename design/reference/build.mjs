// Assembles src/ + parts/ into a single self-contained plan-reference.html
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const r = (p) => readFileSync(join(here, p), 'utf8');
const parts = existsSync(join(here, 'parts')) ? readdirSync(join(here, 'parts')).sort() : [];
const css = [r('src/base.css'), ...parts.filter((f) => f.endsWith('.css')).map((f) => `/* ${f} */\n` + r('parts/' + f))].join('\n');
const js = [r('src/core.js'), r('src/data.js'), ...parts.filter((f) => f.endsWith('.js')).map((f) => `/* ${f} */\n;(function(){\n` + r('parts/' + f) + '\n})();')].join('\n');
const html = `<!doctype html>
<html lang="en" dir="ltr" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>PLAN — Frontend Design Reference</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%23111'/%3E%3Cpath d='M16 7 26 12 16 17 6 12z' fill='none' stroke='%23fff' stroke-width='2' stroke-linejoin='round'/%3E%3Cpath d='M6 17l10 5 10-5M6 22l10 5 10-5' fill='none' stroke='%23fff' stroke-width='2' stroke-linejoin='round' opacity='.6'/%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
${css}
</style>
</head>
<body>
<a href="#main" class="sr-only">Skip to content</a>
<div id="app"></div>
<script>
${js}
PLAN.boot();
</script>
</body>
</html>
`;
writeFileSync(join(here, 'plan-reference.html'), html);
console.log('built plan-reference.html', (html.length / 1024).toFixed(0) + ' KB', parts.length + ' parts');
