/**
 * 批次配發封測帳號。
 *
 *   在 artifacts/api-server 下：
 *     node ../../.tools/node-v24.21.0-win-x64/node.exe \
 *       ../../node_modules/.pnpm/tsx@*\/node_modules/tsx/dist/cli.mjs \
 *       src/scripts/pilot-users.ts
 *   或透過 package.json 的 script：pilot-users
 *
 * 必須用 .tools 裡的 Node 24 跑 —— node:sqlite 在系統的 Node 20 不存在。
 *
 * 為什麼是配發而不是讓同學自己註冊：
 *
 * 1. 自助註冊時，同學很可能輸入自己的常用密碼（lib/auth.ts 開頭那段註解
 *    點出的風險）。由我們產生隨機密碼，就不會有人把常用密碼交給一個學生
 *    自製的原型系統。
 * 2. 邀請碼制要碼表、要一次性失效、要前端欄位、要改 openapi；配發帳號
 *    只需要這一支 CLI 呼叫既有的 createUser()。
 * 3. 名冊固定可追溯。帳號與同學的對應只留在本機，資料庫裡只有代號，
 *    回報問題時可以說「ee-b07 第 3 題答錯」而不需要在 DB 裡放任何真名。
 *
 * displayName 也用代號，不要放真名 —— 否則「評估資料只使用去識別後的
 * 問題文字」這條會被自己的資料庫破壞。
 */
import { randomInt } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fromRepoRoot } from "../lib/paths";
import { UsernameTakenError, createUser } from "../lib/auth";

const ROSTER_PATH = fromRepoRoot(".data/pilot-roster.txt");
const OUTPUT_PATH = fromRepoRoot(".data/pilot-accounts.csv");

/**
 * 排除 0 O 1 l I。易混字元會變成支援成本：同學看著紙條打錯密碼，
 * 回報「登入不了」，而你沒有辦法從伺服器端分辨那是打錯還是真的壞了。
 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const PASSWORD_LENGTH = 12;

/** 帳號代號的格式，與 openapi 的 RegisterInput 一致。 */
const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,64}$/;

/**
 * 用 randomInt 而不是 randomBytes 取餘數。
 * 256 不是 57 的倍數，取餘數會讓前 28 個字元出現的機率高一截。
 */
function generatePassword(): string {
  let password = "";
  for (let index = 0; index < PASSWORD_LENGTH; index += 1) {
    password += ALPHABET[randomInt(ALPHABET.length)];
  }
  return password;
}

/** 名冊允許空行與 # 註解，方便把分組寫在檔案裡。 */
function readRoster(): string[] {
  if (!existsSync(ROSTER_PATH)) {
    throw new Error(
      `找不到名冊 ${ROSTER_PATH}。\n`
        + "請建立這個檔案，一行一個帳號代號（例如 ee-b01），空行與 # 開頭的行會略過。",
    );
  }

  const lines = readFileSync(ROSTER_PATH, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

  const seen = new Set<string>();
  const duplicates: string[] = [];
  const invalid: string[] = [];

  for (const line of lines) {
    if (!USERNAME_PATTERN.test(line)) invalid.push(line);
    else if (seen.has(line)) duplicates.push(line);
    else seen.add(line);
  }

  // 名冊有問題就整批不做。配發到一半才發現打錯字，比一次都沒跑還難收拾。
  if (invalid.length > 0) {
    throw new Error(
      `名冊裡有 ${invalid.length} 個代號不符合格式（3～64 字，限英數與 _ . -）：\n`
        + invalid.map((item) => `  ${item}`).join("\n"),
    );
  }
  if (duplicates.length > 0) {
    throw new Error(
      `名冊裡有重複的代號：\n` + [...new Set(duplicates)].map((item) => `  ${item}`).join("\n"),
    );
  }
  if (seen.size === 0) throw new Error(`${ROSTER_PATH} 裡沒有任何代號。`);

  return [...seen];
}

/** CSV 欄位可能含逗號或引號，一律加引號並跳脫。 */
function csvRow(values: string[]): string {
  return values.map((value) => `"${value.replace(/"/g, '""')}"`).join(",") + "\n";
}

async function main(): Promise<void> {
  const roster = readRoster();

  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  // 用附加而不是覆寫：重跑時覆寫會把上一批的密碼抹掉，而那些密碼
  // 只存在這個檔案裡 —— 資料庫存的是 scrypt 雜湊，救不回來。
  if (!existsSync(OUTPUT_PATH)) {
    appendFileSync(OUTPUT_PATH, csvRow(["username", "password", "createdAt"]), "utf8");
  }

  const created: string[] = [];
  const existing: string[] = [];

  for (const username of roster) {
    const password = generatePassword();
    try {
      const user = await createUser({ username, password, displayName: username });
      appendFileSync(OUTPUT_PATH, csvRow([user.username, password, user.createdAt]), "utf8");
      created.push(username);
    } catch (error) {
      // 已存在就跳過，不中斷整批 —— 這支要能重複執行。
      if (error instanceof UsernameTakenError) {
        existing.push(username);
        continue;
      }
      throw error;
    }
  }

  console.log(`名冊 ${roster.length} 個代號：新建 ${created.length}、已存在 ${existing.length}。`);
  if (existing.length > 0) {
    console.log(`已存在（密碼沒有重設，仍以先前配發的為準）：${existing.join("、")}`);
  }
  if (created.length > 0) {
    console.log(`\n密碼已附加到 ${OUTPUT_PATH}`);
    console.log("這個檔案在 .data/ 底下，不會進版控。配發時一人一組個別私訊，不要貼在群組。");
    console.log("訊息裡附一句：這組密碼是這次測試專用，請不要改成你在其他網站用的密碼。");
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
