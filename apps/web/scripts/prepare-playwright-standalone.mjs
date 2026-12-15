import { cp, mkdir } from "node:fs/promises";

const standaloneRoot = ".next/standalone/apps/web";
await mkdir(`${standaloneRoot}/.next`, { recursive: true });
await cp(".next/static", `${standaloneRoot}/.next/static`, { recursive: true, force: true });
try {
  await cp("public", `${standaloneRoot}/public`, { recursive: true, force: true });
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}
