import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const [task, ...args] = process.argv.slice(2);
if (!task) {
  process.stderr.write("Usage: bun scripts/run-app-task.ts <turbo-task> [...args]\n");
  process.exit(2);
}

const appsDir = resolve(import.meta.dir, "..", "apps");
const hasApp =
  existsSync(appsDir) &&
  readdirSync(appsDir, { withFileTypes: true }).some(
    (entry) => entry.isDirectory() && existsSync(resolve(appsDir, entry.name, "package.json")),
  );

if (!hasApp) {
  process.stdout.write(`No app workspaces exist yet; skipping turbo task ${task}.\n`);
  process.exit(0);
}

const child = Bun.spawn(["bun", "x", "turbo", "run", task, ...args], {
  cwd: resolve(import.meta.dir, ".."),
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});

process.exit(await child.exited);
