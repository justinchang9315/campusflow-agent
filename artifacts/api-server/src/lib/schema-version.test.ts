/**
 * 結構版本記錄的行為。封測待辦清單第 3 項。
 *
 * 用自己開的暫存資料庫，不碰共用連線 —— 這幾項要改 user_version，
 * 在共用連線上改會影響同一個行程裡的其他測試。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  SCHEMA_VERSION,
  SchemaTooNewError,
  assertSchemaNotTooNew,
  listTables,
  stampSchemaVersion,
} from "./schema-version";

function freshDatabase(): DatabaseSync {
  return new DatabaseSync(":memory:");
}

test("全新的資料庫是版本 0，可以開，蓋章後變成目前版本", () => {
  const database = freshDatabase();
  try {
    assertSchemaNotTooNew(database);
    assert.equal(stampSchemaVersion(database), 0);

    const row = database.prepare("PRAGMA user_version").get() as {
      user_version: number;
    };
    assert.equal(row.user_version, SCHEMA_VERSION);
  } finally {
    database.close();
  }
});

test("記錄出現之前的舊資料庫走同一條路：也是 0，也照常升上來", () => {
  const database = freshDatabase();
  try {
    // 舊檔案的特徵就是「有表、但 user_version 還是 0」。
    database.exec("CREATE TABLE users (id TEXT PRIMARY KEY)");
    assert.equal((database.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 0);

    assertSchemaNotTooNew(database);
    assert.equal(stampSchemaVersion(database), 0);
    assert.equal(
      (database.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
      SCHEMA_VERSION,
    );
    // 升級不該動到既有的表。
    assert.deepEqual(listTables(database), ["users"]);
  } finally {
    database.close();
  }
});

test("同版本重開不做任何事", () => {
  const database = freshDatabase();
  try {
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    assert.equal(stampSchemaVersion(database), SCHEMA_VERSION);
  } finally {
    database.close();
  }
});

test("太新的資料庫直接拒絕，而且是在碰它之前", () => {
  const database = freshDatabase();
  try {
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);

    assert.throws(() => assertSchemaNotTooNew(database), (error: unknown) => {
      assert.ok(error instanceof SchemaTooNewError);
      assert.equal(error.fileVersion, SCHEMA_VERSION + 1);
      assert.equal(error.codeVersion, SCHEMA_VERSION);
      // 訊息要講得出下一步，不然看到的人只會再跑一次
      assert.match(error.message, /備份|舊版/);
      return true;
    });

    // 檢查本身不能改檔案 —— 它的整個價值就在於「還沒動過」。
    assert.equal(
      (database.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
      SCHEMA_VERSION + 1,
    );
  } finally {
    database.close();
  }
});

test("listTables 不回報 SQLite 自己的內部表", () => {
  const database = freshDatabase();
  try {
    database.exec("CREATE TABLE b (id INTEGER PRIMARY KEY AUTOINCREMENT)");
    database.exec("CREATE TABLE a (id TEXT)");

    const tables = listTables(database);
    assert.deepEqual(tables, ["a", "b"]);
    assert.ok(!tables.some((name) => name.startsWith("sqlite_")));
  } finally {
    database.close();
  }
});
