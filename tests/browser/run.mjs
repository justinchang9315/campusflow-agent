/**
 * 一條指令跑完整個前端回歸測試。封測待辦清單第 1 項。
 *
 *   node tests/browser/run.mjs
 *
 * 它會自己準備一整套乾淨環境再拆掉：
 *   1. 建一顆空的測試資料庫（**不碰 .data/campus-agent.sqlite**）
 *   2. 建前端與後端
 *   3. 起一個 API 行程，由它同網域供應前端（跟正式上線同一條路徑）
 *   4. 塞進三則固定狀態的 run，給徽章測試用
 *   5. 跑 smoke.py
 *   6. 收掉行程，刪掉測試資料庫
 *
 * 測試環境刻意跟正式不同的三件事，每一件都有理由：
 *   ALLOW_SELF_REGISTER=true  測試要走完整的註冊流程。正式是 false。
 *   AGENT_MODE=disabled       不呼叫模型。這份測試驗的是介面，
 *                             不是答案品質 —— 那是 evaluate.ts 的工作。
 *                             每跑一次就付一次錢的測試沒有人會跑。
 *   SEED_DEMO_USERS=false     測試自己建帳號，不要固定密碼的示範帳號。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env["BROWSER_TEST_PORT"] ?? 5180);
const baseUrl = `http://127.0.0.1:${port}`;

const workdir = mkdtempSync(join(tmpdir(), "campusflow-browser-"));
const databasePath = join(workdir, "test.sqlite");

const badgeUser = "badge-check";
const badgePassword = "Badge-Check-Test-Only-123";

let api = null;

function log(message) {
  console.log(`[browser-test] ${message}`);
}

function run(label, command, args, options = {}) {
  log(label);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: false,
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${label} 失敗（離開碼 ${result.status}）`);
  }
}

async function waitForServer(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (api?.exitCode !== null && api?.exitCode !== undefined) {
      throw new Error(`API 行程提前結束（離開碼 ${api.exitCode}）`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/healthz`);
      if (response.ok) return;
    } catch {
      // 還沒起來，繼續等
    }
    await new Promise((done) => setTimeout(done, 400));
  }
  throw new Error(`等了 ${timeoutMs / 1000} 秒，API 仍未就緒`);
}

function cleanup() {
  if (api && api.exitCode === null) {
    log("停掉 API");
    api.kill();
  }
  try {
    rmSync(workdir, { recursive: true, force: true });
  } catch {
    // Windows 上偶爾會因為檔案還被鎖住而刪不掉。測試檔案在系統暫存區，
    // 留著不影響任何東西，不值得讓測試因為清不乾淨而失敗。
  }
}

process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});

try {
  // 前端先建，因為 API 啟動時會檢查 dist/public 在不在
  // 直接叫 vite，不走 pnpm run：這個 repo 的套件腳本只要內部再鏈一次
  // pnpm 就會失敗（見 README「起不來時先檢查」）。
  const web = join(root, "artifacts/campus-agent");
  run("建前端", process.execPath, [
    join(web, "node_modules/vite/bin/vite.js"),
    "build",
    "--config",
    "vite.config.ts",
  ], { cwd: web });

  run("建後端", process.execPath, ["./build.mjs"], {
    cwd: join(root, "artifacts/api-server"),
  });

  log(`起 API（port ${port}，資料庫 ${databasePath}）`);
  api = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
    cwd: join(root, "artifacts/api-server"),
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      CAMPUSFLOW_DB_PATH: databasePath,
      ALLOW_SELF_REGISTER: "true",
      AGENT_MODE: "disabled",
      FREE_TEXT_MODE: "disabled",
      SEED_DEMO_USERS: "false",
      // 測試會連續送出很多請求，速率限制在這裡只會製造假失敗
      AUTH_RATE_LIMIT_PER_10MIN: "0",
      MODEL_RATE_LIMIT_PER_MINUTE: "0",
    },
  });

  await waitForServer();
  log("API 就緒");

  // 建表是在 API 啟動時做的，所以下面兩步一定要等到這之後。

  /**
   * 排課需要真的有課可以排。沒有這一步，規劃器會算出零個方案，
   * 而畫面只會停在「規劃條件」—— 看起來像前端壞了，其實是沒有資料。
   *
   * ingest-courses 不呼叫模型、不花額度（見 build.mjs 的註解），
   * 所以放進每次都要跑的測試裡是安全的。
   */
  const semester = process.env["BROWSER_TEST_SEMESTER"] ?? "115-2";
  run("匯入課表", process.execPath, ["--enable-source-maps", "./dist/ingest-courses.mjs", "--", semester], {
    cwd: join(root, "artifacts/api-server"),
    env: { ...process.env, CAMPUSFLOW_DB_PATH: databasePath },
  });

  run("塞入徽章測試資料", process.execPath, [
    join(here, "seed.mjs"),
    databasePath,
    badgeUser,
    badgePassword,
  ]);

  const python = process.env["PYTHON"] ?? "python";
  run("跑瀏覽器測試", python, [join(here, "smoke.py")], {
    cwd: here,
    env: {
      ...process.env,
      PYTHONUTF8: "1",
      BROWSER_TEST_BASE_URL: baseUrl,
      BROWSER_TEST_BADGE_USER: badgeUser,
      BROWSER_TEST_BADGE_PASSWORD: badgePassword,
      BROWSER_TEST_OUTPUT: process.env["BROWSER_TEST_OUTPUT"] ?? join(root, ".runtime/browser-test"),
    },
  });

  log("全部通過");
} finally {
  cleanup();
}
