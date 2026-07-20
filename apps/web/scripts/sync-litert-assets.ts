import { access, cp, mkdir, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";

const appRoot = resolve(import.meta.dir, "..");
const source = resolve(appRoot, "node_modules/@litertjs/core/wasm");
const packageJson = resolve(appRoot, "node_modules/@litertjs/core/package.json");
const target = resolve(appRoot, "public/litert/wasm");
const marker = resolve(appRoot, "public/litert/.source-version");
const lock = resolve(appRoot, "public/litert/.sync-lock");
const LOCK_RETRY_MS = 25;
const LOCK_ATTEMPTS = 200;

const PackageMetadataSchema = z.object({ version: z.string().min(1) });
const { version } = PackageMetadataSchema.parse(await Bun.file(packageJson).json());

async function acquireLock(): Promise<void> {
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
    try {
      await mkdir(lock);
      return;
    } catch (error) {
      try {
        await access(lock);
      } catch {
        throw error;
      }
      await Bun.sleep(LOCK_RETRY_MS);
    }
  }
  throw new Error("Timed out waiting for the LiteRT.js asset-sync lock.");
}

async function assetsAreCurrent(): Promise<boolean> {
  try {
    const [syncedVersion, files] = await Promise.all([Bun.file(marker).text(), readdir(target)]);
    return syncedVersion === version && files.length > 0;
  } catch {
    return false;
  }
}

await mkdir(resolve(target, ".."), { recursive: true });
await acquireLock();
try {
  if (!(await assetsAreCurrent())) {
    await rm(target, { force: true, recursive: true });
    await cp(source, target, { recursive: true });
    await Bun.write(marker, version);
  }
} finally {
  await rm(lock, { force: true, recursive: true });
}
