/**
 * 一律以 repo 根目錄解析路徑。
 *
 * 原本 agent-engine 寫的是 resolve(".data/…")，也就是相對於 cwd：
 *   node artifacts/api-server/dist/index.mjs  （從根目錄跑）→ ./.data/
 *   pnpm --filter @workspace/api-server dev   （cwd 是套件目錄）→ artifacts/api-server/.data/
 * 兩種啟動方式會用到不同的資料庫檔。用 pnpm-workspace.yaml 當錨點就不會漂移。
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

function findRepoRoot(start: string): string | null {
  let current = resolve(start);

  for (;;) {
    if (existsSync(resolve(current, "pnpm-workspace.yaml"))) return current;

    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export const repoRoot: string =
  findRepoRoot(process.cwd()) ?? findRepoRoot(dirname(new URL(import.meta.url).pathname)) ?? process.cwd();

export const fromRepoRoot = (...segments: string[]): string => resolve(repoRoot, ...segments);
