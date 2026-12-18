// Fails when vendor or platform code leaks inward. core/ is pure (Zod only); http/ adds Hono.
// Platform code lives in src/adapters/* and src/entry/* only.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const RULES = [
  { dir: "src/core", allow: [/^zod$/, /^\.\.?\//], deny: [/\/(adapters|entry|http)\//] },
  { dir: "src/http", allow: [/^zod$/, /^hono(\/|$)/, /^\.\.?\//], deny: [/\/(adapters|entry)\//] },
  { dir: "src/adapters/sql", allow: [/^\.\.?\//], deny: [/\/(cloudflare|node|memory)\//, /\/(entry|http)\//] },
  // The runner talks to Dalang over HTTP only: it never imports the API side (http/, sql, cloudflare).
  { dir: "src/runner", allow: [/^\.\.?\//], deny: [/\/(adapters|entry|http)\//] },
];

const files = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });

const IMPORT = /(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
const problems = [];
for (const rule of RULES) {
  for (const file of files(join(root, rule.dir))) {
    for (const m of readFileSync(file, "utf8").matchAll(IMPORT)) {
      const spec = m[1] ?? m[2];
      const ok = rule.allow.some((re) => re.test(spec)) && !rule.deny.some((re) => re.test(spec));
      if (!ok) problems.push(`${relative(root, file)}: "${spec}" is not allowed in ${rule.dir}`);
    }
  }
}
// Vendor product names stay out of core and http (ports are named after needs, not products).
for (const dir of ["src/core", "src/http"]) {
  for (const file of files(join(root, dir))) {
    const src = readFileSync(file, "utf8");
    for (const word of ["D1Database", "DurableObject", "R2Bucket", "KVNamespace", "cloudflare:"]) {
      if (src.includes(word)) problems.push(`${relative(root, file)}: mentions ${word}`);
    }
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("imports ok");
