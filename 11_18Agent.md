# 11/18 學生專屬選課 Agent 實作規格

日期：2026-11-18  
文件目的：把學生專屬 Agent、多使用者隔離、工作階段延長及互動式選課 UI 的討論整理成可執行規格。

## 1. 產品目標

學生上傳並確認修課紀錄後，系統建立一個只屬於該學生的 `Agent Workspace`，協助學生：

- 分析已修課程與畢業缺口。
- 收集目標學期、發展方向與時間限制。
- 從當學期實際開課中產生候選課程。
- 檢查重複修課、學分上下限、衝堂、先修與限修。
- 產生可以比較及修改的 Plan A／Plan B。
- 以週課表、進度與警告等 UI 直觀呈現。
- 透過對話持續調整，直到學生完成規劃。

本功能提供規劃參考，不取代校方選課系統、系辦認定或正式畢業資格審查。

## 2. 核心設計決策

### 2.1 不為每個學生啟動一套 LLM

所有使用者共用同一套 Agent 與 LLM 服務，但每個 Workspace 的狀態完全隔離：

```text
共用部分
├── LLM provider
├── 公開規章 RAG
├── 公開課程目錄
└── 確定性規劃與驗證程式

私人部分
└── Agent Workspace
    ├── owner user id
    ├── 登入 session
    ├── 修課摘要
    ├── 規劃偏好
    ├── 課表版本
    ├── 對話狀態
    └── 到期時間
```

### 2.2 LLM 不直接產生或執行網頁程式碼

LLM 可以理解學生需求並提出規劃，但不能回傳任意 React、HTML 或 JavaScript 交給瀏覽器執行。

正確做法：

```text
LLM／規劃器產生符合 CoursePlan Schema 的 JSON
→ 後端驗證 JSON 與課程資料
→ 前端以固定元件渲染課表 UI
```

### 2.3 硬限制由程式判定

LLM 不負責心算或猜測以下內容：

- 已取得與尚缺學分。
- 課程是否實際開設。
- 課程是否已修過。
- 課表是否衝堂。
- 是否超過修課上下限。
- 先修、擋修與限修是否滿足。
- Plan 中的課號、班別、學分與時間是否存在。

LLM 只負責理解自然語言、補問偏好、解釋推薦原因及選擇軟性排序策略。

## 3. 目前基礎與主要缺口

### 已完成

- 帳號登入及對話隔離。
- PDF 上傳、解析、預覽與確認。
- 姓名、學號及數值成績不進 LLM。
- 程式計算學分、重修、停修、未通過及畢業缺口。
- 私人摘要以登入 session token 隔離。
- 私人摘要有專屬引用編號 `MY-RECORD#1`。
- 公開 RAG 與私人資料分層。
- 預覽 15 分鐘、已確認摘要 2 小時後自動清除。

### 尚未完成

- Workspace 實體與任務狀態。
- 結構化課程目錄資料庫。
- 課程學分及正式先修、擋修、限修資料。
- 時間代碼轉換與衝堂檢查。
- 規劃偏好表單。
- 確定性的選課規劃器。
- Plan A／Plan B 產生與版本管理。
- 互動式週課表及候選課程 UI。
- 到期通知及每次延長一小時。
- 經學生選擇的跨工作階段保存。
- 個人化選課完整評測集。

## 4. 整體系統流程

```mermaid
flowchart TD
    A[學生登入] --> B[建立或進入 Agent Workspace]
    B --> C[閱讀告知並上傳 PDF]
    C --> D[後端解析及去識別化]
    D --> E[學生預覽並確認]
    E --> F[建立私人修課摘要]
    F --> G[收集規劃偏好]
    G --> H[讀取結構化開課資料]
    H --> I[產生候選課程]
    I --> J[驗證學分／衝堂／先修／重複]
    J --> K[產生 Plan A／Plan B]
    K --> L[CoursePlan JSON Schema 驗證]
    L --> M[前端週課表與候選課程 UI]
    M --> N{學生是否調整}
    N -->|是| O[對話或點擊修改條件]
    O --> I
    N -->|否| P[完成規劃]
    P --> Q[清除私人資料或經同意保存方案]
```

## 5. 多使用者 Agent Workspace

### 5.1 Workspace 定義

上傳確認後建立 Workspace，前端導向：

```text
/workspace/{workspaceId}
```

每個 Workspace 必須同時綁定：

- `user_id`：資料擁有者。
- `auth_session_id`：建立它的登入工作階段。
- `status`：目前任務狀態。
- `expires_at`：私人資料失效時間。
- `plan_version`：目前課表版本。

### 5.2 建議狀態

```text
CREATED
→ WAITING_FOR_RECORD
→ RECORD_PREVIEW
→ COLLECTING_PREFERENCES
→ PLANNING
→ REVIEWING_PLAN
→ COMPLETED

任一 active 狀態皆可轉：
→ EXPIRED
→ CANCELLED
```

### 5.3 權限規則

所有 Workspace API 都必須檢查：

```text
workspace.id = 路徑中的 workspaceId
AND workspace.user_id = req.user.id
AND workspace.auth_session_id = 目前登入 session
AND workspace.status 可執行目前操作
AND workspace.expires_at > server current time
```

不屬於目前使用者的 Workspace 一律回 `404`，避免用錯誤碼列舉他人資料。

### 5.4 同時多使用者的處理

- 公開 RAG 與課程資料可共用。
- 私人資料不得放進全站向量索引。
- 不使用全域「目前學生」變數。
- 快取 key 必須包含 `workspaceId` 或 session hash。
- 更新課表時使用 `version` 做樂觀鎖，防止兩個分頁互相覆寫。
- 同一帳號不同瀏覽器預設建立不同 Workspace。
- 如果未來部署多台 API，不能繼續只使用 process 內的 `Map`；應改用 Redis 或加密資料庫。

## 6. 資料模型

以下為概念欄位，實作時可使用 SQLite 開發、PostgreSQL 上線。

### 6.1 agent_workspaces

```sql
CREATE TABLE agent_workspaces (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  auth_session_id TEXT NOT NULL,
  status          TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  plan_version    INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  completed_at    TEXT
);
```

### 6.2 student_profiles

```sql
CREATE TABLE student_profiles (
  workspace_id      TEXT PRIMARY KEY,
  encrypted_profile TEXT NOT NULL,
  consent_json      TEXT NOT NULL,
  consent_at        TEXT NOT NULL,
  expires_at        TEXT NOT NULL
);
```

第一階段也可以繼續只放 Redis／記憶體，但介面應先以 Repository 抽象，避免規劃器直接依賴 `Map`。

### 6.3 planning_preferences

```sql
CREATE TABLE planning_preferences (
  workspace_id       TEXT PRIMARY KEY,
  target_semester    TEXT NOT NULL,
  career_goal        TEXT,
  desired_credits    REAL,
  workload_preference TEXT,
  unavailable_slots  TEXT,
  preferred_courses  TEXT,
  avoided_courses    TEXT,
  updated_at         TEXT NOT NULL
);
```

### 6.4 course_offerings

```sql
CREATE TABLE course_offerings (
  id              TEXT PRIMARY KEY,
  semester        TEXT NOT NULL,
  department_code TEXT NOT NULL,
  course_code     TEXT NOT NULL,
  class_code      TEXT NOT NULL,
  course_name     TEXT NOT NULL,
  credits         REAL,
  course_type     TEXT,
  grade_limit     TEXT,
  instructor      TEXT,
  source_url      TEXT,
  fetched_at      TEXT NOT NULL
);
```

### 6.5 course_meetings

```sql
CREATE TABLE course_meetings (
  offering_id TEXT NOT NULL,
  weekday     INTEGER NOT NULL,
  period      INTEGER NOT NULL,
  classroom   TEXT,
  PRIMARY KEY (offering_id, weekday, period)
);
```

### 6.6 prerequisite_rules

```sql
CREATE TABLE prerequisite_rules (
  id                 TEXT PRIMARY KEY,
  target_course_code TEXT NOT NULL,
  required_course_code TEXT NOT NULL,
  rule_type          TEXT NOT NULL,
  effective_year     TEXT,
  source_url         TEXT NOT NULL,
  reviewed_at        TEXT
);
```

### 6.7 course_plans

```sql
CREATE TABLE course_plans (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  version      INTEGER NOT NULL,
  label        TEXT NOT NULL,
  plan_json    TEXT NOT NULL,
  status       TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
```

## 7. 兩小時期限、通知與延長

### 7.1 原則

- Workspace 建立並確認私人摘要後，預設有效 2 小時。
- 伺服器的 `expires_at` 是唯一時間依據。
- 瀏覽器倒數只負責顯示，不能決定資料是否有效。
- 不因持續聊天自動延長。
- 每次必須由使用者主動延長 1 小時。
- 可以多次延長，直到使用者完成或取消任務。

### 7.2 通知時機

- 剩餘 15 分鐘：頁面頂端顯示黃色通知列。
- 剩餘 5 分鐘：顯示對話框並提供延長按鈕。
- 到期：Workspace 轉為 `EXPIRED`，私人摘要停止進入 LLM。
- 到期後一般公開問答仍可使用，但個人化規劃必須重新上傳或依規則恢復 Workspace。

### 7.3 顯示方式

```text
私人 Agent 工作階段剩餘 14:32
[延長 1 小時] [完成規劃並清除資料]
```

### 7.4 延長 API

```http
POST /api/agent-workspaces/{workspaceId}/extend
Content-Type: application/json

{
  "hours": 1,
  "expectedVersion": 3
}
```

回應：

```json
{
  "workspaceId": "ws_xxx",
  "status": "REVIEWING_PLAN",
  "expiresAt": "2026-11-18T17:30:00+08:00",
  "extendedHours": 1,
  "version": 4
}
```

伺服器計算：

```text
newExpiresAt = max(currentExpiresAt, serverNow) + 1 hour
```

### 7.5 完成與清除

```http
POST /api/agent-workspaces/{workspaceId}/complete
```

完成時提供兩種選項：

1. 清除修課摘要、偏好及課表，只保留一般對話。
2. 經學生另行同意，加密保存最終課表與偏好，但不保存原始 PDF。

### 7.6 前端計時注意事項

- 每次載入 Workspace 都從 API 重新取得 `expiresAt`。
- 使用 `setTimeout` 顯示 15 分鐘及 5 分鐘提醒。
- 每 60 秒校正一次伺服器狀態。
- 多分頁可使用 `BroadcastChannel` 同步延長及完成事件。
- 延長按鈕需防止重複點擊。
- 到期瞬間已有 LLM 請求執行時，以請求開始時取得的短期 context lease 完成本次回答，之後不得再讀取私人摘要。

## 8. 規劃偏好收集

學生確認修課紀錄後，不直接回到一般聊天，而是先完成簡短設定：

### 必填

- 目標學期。
- 目前年級或當期身分。
- 希望的總學分或負荷程度。

### 選填

- 發展方向：軟體、AI、通訊、IC、嵌入式、研究所等。
- 不可上課時段。
- 希望保留的空堂。
- 必選課程。
- 不想選的課程。
- 是否需要兼顧實習、專題、雙主修或輔系。
- 對早八、晚間課及密集課表的接受程度。

自然語言也可轉成結構化條件，例如：

```text
學生：星期五不要排課，我想走軟體方向，最多 19 學分。

轉換後：
{
  "unavailableWeekdays": [5],
  "careerGoal": "software",
  "maxCredits": 19
}
```

轉換結果必須顯示給學生確認，不能由 LLM 靜默修改規劃條件。

## 9. 選課規劃器

### 9.1 輸入

```text
StudentAcademicProfile
CreditSummary
PlanningPreferences
CourseOffering[]
PrerequisiteRule[]
GraduationRequirements
```

### 9.2 候選課程產生

1. 只選目標學期實際開設的課程。
2. 排除已通過且不能重複採計的課程。
3. 標記正在修、未通過、停修及必修未修課程。
4. 優先處理畢業缺口與未修必修。
5. 再依發展方向及學程標籤增加軟性分數。
6. 缺少正式先修規則時必須標記 `RULES_UNAVAILABLE`，不得當作已通過。

### 9.3 硬限制

- 課程及班別存在於目標學期。
- 不與已選課程衝堂。
- 不超過學分上限，也不低於使用者要求的最低負荷。
- 已完成課程不重複採計。
- 正式先修、擋修與限修符合規定。
- 班別年級及系所限制符合學生身分。

### 9.4 軟性排序

- 畢業急迫性。
- 必修優先程度。
- 發展方向符合程度。
- 學程完成貢獻。
- 課表空堂及集中程度。
- 使用者偏好時段。
- 工作量分散程度。

### 9.5 輸出

- Plan A：優先補足畢業條件。
- Plan B：兼顧發展方向與畢業進度。
- Plan C：較低負荷或特定時段限制方案，可選擇性提供。

每個方案必須再次通過 `validateCoursePlan()`，驗證失敗不得送到前端。

## 10. Agent 工具介面

建議將規劃器拆成受控工具：

```text
get_student_profile(workspaceId)
get_degree_gaps(workspaceId)
get_planning_preferences(workspaceId)
list_course_offerings(semester, filters)
check_prerequisites(student, courses)
detect_schedule_conflicts(courses)
calculate_planned_credits(courses)
generate_course_plans(input)
validate_course_plan(plan)
save_course_plan(workspaceId, plan, expectedVersion)
```

Agent 執行順序：

```text
理解學生需求
→ 取得私人摘要及偏好
→ 查詢候選課程
→ 呼叫確定性規劃器
→ 驗證方案
→ 產生解釋
→ 回傳 CoursePlan JSON
```

工具只能接受伺服器產生的 Workspace context，不能接受 LLM 自行編造的 `userId` 或 session token。

## 11. CoursePlan JSON Schema

以下是第一版建議形狀：

```ts
type CoursePlan = {
  planId: string;
  workspaceId: string;
  version: number;
  targetSemester: string;
  label: string;
  strategy: "graduation-first" | "career-balanced" | "lighter-load";
  totalCredits: number;
  courses: PlannedCourse[];
  warnings: PlanWarning[];
  missingData: string[];
  sources: PlanSource[];
  validation: {
    passed: boolean;
    checkedAt: string;
    rulesVersion: string;
  };
};

type PlannedCourse = {
  offeringId: string;
  courseCode: string;
  classCode: string;
  courseName: string;
  credits: number;
  meetings: Array<{
    weekday: number;
    period: number;
    classroom: string | null;
  }>;
  requirementTags: string[];
  reason: string;
  warnings: string[];
  locked: boolean;
};

type PlanWarning = {
  code: string;
  severity: "info" | "warning" | "blocking";
  message: string;
  courseCodes: string[];
};

type PlanSource = {
  id: string;
  title: string;
  effectiveYear: string;
  url: string | null;
};
```

安全規則：

- 所有 `offeringId` 必須存在於結構化課程目錄。
- 學分、課名、班別與時間由後端覆寫，不信任 LLM 值。
- JSON 必須通過 Zod／JSON Schema 驗證。
- 前端只渲染已驗證欄位，不使用 `dangerouslySetInnerHTML`。

## 12. 前端 Workspace UI

### 12.1 建議版面

```text
┌────────────────────────────────────────────────────────┐
│ CampusFlow 專屬 Agent │ 剩餘 1:42:30 │ 延長 │ 完成規劃 │
├──────────────┬────────────────────────┬────────────────┤
│ 畢業進度      │ 互動式週課表            │ Agent 對話      │
│              │                        │                │
│ 必修缺口      │ 一 二 三 四 五          │ 幫我空出週五    │
│ 選修缺口      │ □ □ 課 □ □            │ 降到 16 學分    │
│ 待人工確認    │ □ 課 課 □ □            │ 換掉早八        │
├──────────────┴────────────────────────┴────────────────┤
│ Plan A │ Plan B │ 候選課程 │ 警告 │ 來源               │
└────────────────────────────────────────────────────────┘
```

### 12.2 互動功能

- 切換 Plan A／Plan B。
- 點擊課程查看推薦原因、來源與警告。
- 鎖定不希望被 Agent 替換的課。
- 移除課程。
- 從候選清單加入或替換課程。
- 調整最大學分與不可上課時段。
- 透過聊天下達「星期五不要排課」等調整。
- 每次變更後顯示重新驗證結果。
- 匯出最終方案，但不得直接代替學生送出選課。

### 12.3 UI 狀態

```text
loading_profile
collecting_preferences
generating_plan
reviewing_plan
revalidating
expiring_soon
expired
completed
error
```

## 13. 建議 API

### Workspace

```http
POST   /api/agent-workspaces
GET    /api/agent-workspaces/{id}
POST   /api/agent-workspaces/{id}/extend
POST   /api/agent-workspaces/{id}/complete
DELETE /api/agent-workspaces/{id}
```

### 偏好

```http
GET  /api/agent-workspaces/{id}/preferences
PUT  /api/agent-workspaces/{id}/preferences
```

### 規劃

```http
POST /api/agent-workspaces/{id}/plans/generate
GET  /api/agent-workspaces/{id}/plans
GET  /api/agent-workspaces/{id}/plans/{planId}
POST /api/agent-workspaces/{id}/plans/{planId}/modify
POST /api/agent-workspaces/{id}/plans/{planId}/confirm
```

### 課程目錄

```http
GET /api/course-offerings?semester=115-2
GET /api/course-offerings/{offeringId}
```

所有寫入 API 建議帶 `expectedVersion`，版本不符回 `409 Conflict`，前端重新整理後再操作。

## 14. 隱私與安全

- 原始 PDF 仍不永久保存。
- 私人資料不進公開 RAG 或全站向量索引。
- Workspace id 必須使用不可猜測的 UUID。
- 私人資料持久化時必須加密。
- session token 不得寫入日誌或傳給 LLM。
- LLM 只能看到完成任務必要的摘要。
- 課表 JSON 不包含姓名、學號及數值成績。
- 延長、完成、刪除及保存同意要寫入稽核事件，但不記錄課程內容。
- Workspace 過期後應由背景清掃確實刪除，而非等下一次讀取。
- 對話內已產生的個人化回答可能含學分數字，必須持續告知學生：刪除摘要不等於刪除對話。
- 正式上線必須使用 HTTPS、限制 CORS、加入速率限制與邀請制註冊。

## 15. 實作階段

### Phase 1：Workspace 與期限管理

- [x] 建立 `agent_workspaces` Repository 與資料表。
- [x] 將現有修課摘要綁定 `workspaceId`。
- [x] 所有私人資料 API 加入 ownership 驗證。
- [x] 新增 Workspace 狀態機。
- [x] 新增 `expiresAt` 查詢、15／5 分鐘提醒。
- [x] 新增每次延長 1 小時 API。
- [x] 新增完成及取消任務 API。
- [x] 加入多分頁版本衝突處理。

### Phase 2：結構化課程資料

- [x] 修改課程爬蟲，同時輸出／匯入結構化資料。
- [x] 建立 `course_offerings` 與 `course_meetings`。
- [x] 解析時間代碼成星期與節次。
- [x] 補齊課程學分。
- [x] 建立更新時間、來源 hash 與失效標記。
- [ ] 收集正式先修、擋修與限修資料。
- [x] 缺資料時保持明確的 `unknown`，不得推測。

### Phase 3：確定性規劃器

- [ ] 建立候選課程產生器。
- [ ] 排除不可重複採計的已修課程。
- [ ] 實作學分上下限檢查。
- [ ] 實作衝堂檢查。
- [ ] 接入 `checkPrerequisites()`。
- [ ] 建立畢業缺口與課程對應。
- [ ] 建立軟性評分與 Plan A／Plan B。
- [ ] 實作 `validateCoursePlan()`。
- [ ] 建立規劃器單元測試。

### Phase 4：互動式 UI

- [ ] 建立 `/workspace/:id` 頁面。
- [ ] 建立偏好設定步驟。
- [ ] 建立畢業進度面板。
- [ ] 建立週課表元件。
- [ ] 建立候選課程清單。
- [ ] 建立 Plan A／Plan B 切換。
- [ ] 加入鎖定、移除、替換與重新驗證。
- [ ] 顯示警告、缺資料與來源。
- [ ] 加入倒數、延長及完成按鈕。

### Phase 5：Agent 工具與評測

- [ ] 把規劃器封裝為受控 Agent 工具。
- [ ] LLM 只產生規劃條件與解釋，不直接控制 UI。
- [ ] 建立個人化選課評測資料。
- [ ] 測試多年度、重修、停修、轉系與特殊學籍。
- [ ] 測試不存在課程、衝堂、超修與缺少先修資料。
- [ ] 邀請少量學生進行實際操作測試。

## 16. 驗收標準

### 多使用者

- [ ] 學生 A 不能讀取、延長、修改或刪除學生 B 的 Workspace。
- [ ] 同時 20 個 Workspace 不會混用私人摘要或課表版本。
- [ ] 同一帳號兩個分頁同時修改時，不會靜默覆寫。
- [ ] 多台 API 部署時私人資料仍可正確取得與過期。

### 期限

- [ ] 建立後預設有效 2 小時。
- [ ] 剩餘 15 及 5 分鐘會通知。
- [ ] 每次延長恰好增加 1 小時。
- [ ] 未經點擊不會自動延長。
- [ ] 過期後私人摘要不能再進 LLM。
- [ ] 完成或取消後私人資料立即失效。

### 規劃正確性

- [ ] 方案中的每門課都在目標學期實際開設。
- [ ] 不重複推薦不可重複採計的已完成課程。
- [ ] 總學分計算正確。
- [ ] 課表沒有衝堂。
- [ ] 有正式規則時正確檢查先修與限修。
- [ ] 沒有正式規則時顯示無法確認，不宣稱已滿足。
- [ ] Plan A／Plan B 都通過後端驗證。
- [ ] LLM 無法新增資料庫不存在的課程或班別。

### UI

- [ ] 學生能看懂每門推薦課的時間、學分、用途及原因。
- [ ] 學生可以鎖定、移除與替換課程。
- [ ] 修改條件後會產生新版本並重新驗證。
- [ ] 手機與桌面都能操作課表與 Agent 對話。

### 隱私

- [ ] 原始 PDF 不寫入硬碟、RAG、對話或日誌。
- [ ] session token、姓名、學號與數值成績不進 LLM。
- [ ] 過期資料由背景工作實際刪除。
- [ ] 清除摘要與刪除對話的差異有明確告知。

## 17. 建議第一個可交付版本

第一版先不要追求完全自動排出所有最佳課表，建議範圍：

1. 支援 115-2 電機乙組課程。
2. 學生上傳並確認修課紀錄。
3. 收集目標學分、發展方向及不可上課時段。
4. 排除已修課程並依畢業缺口產生候選清單。
5. 檢查衝堂與總學分。
6. 產生 Plan A／Plan B。
7. 用固定週課表元件顯示。
8. 學生可以移除、鎖定及要求重新規劃。
9. Workspace 預設兩小時，支援每次延長一小時。
10. 正式先修資料不足時一律顯示「尚待人工確認」。

這個版本完成後，產品就會從「讀取學生資料的校務問答」進入「能產生、驗證並互動調整課表的學生專屬 Agent」。

## 18. 實作前仍需決定的事項

1. Workspace 是否只綁登入 session，或允許同帳號跨裝置接續。
2. 最終課表是否允許加密保存到帳號。
3. 延長是否完全不限次數，或設定單次任務最長期限。
4. 115-2 課程學分的正式資料來源。
5. 課程時間代碼的正式星期／節次對照表。
6. 先修、擋修與限修規則的權威來源及更新責任。
7. Plan A／Plan B 的評分權重由誰設定及如何向學生解釋。
8. 課程名額無法從公開訪客頁取得時，要只顯示未知，還是讓學生自行輸入 Portal 狀態。
9. 任務完成後，對話、課表、偏好與私人摘要各自的保存策略。

## 19. 實作紀錄（2026-11-20）

Phase 1 已完成，Phase 2 除「正式先修／擋修／限修資料」外已完成。
驗證：132 項單元測試、四個套件的 typecheck、前後端 production build，
以及 36 項實機端點測試（獨立埠與獨立資料庫）。

### 19.1 §18 的決定

| # | 問題 | 決定 |
| --- | --- | --- |
| 1 | Workspace 綁定範圍 | **只綁登入 session**。換瀏覽器或登出都要重新上傳；私人摘要不落地，因此不需要加密與金鑰管理。 |
| 3 | 延長次數 | 每次 1 小時，**單次任務總長上限 8 小時**。規格原文沒有上限；沒有上限時一個忘記關的分頁可以讓摘要無限期留存，「2 小時後自動清除」就不再是可驗證的承諾。 |
| 4 | 115-2 學分來源 | **官方中文課綱頁**（`Cos_Plan.aspx`）。匯入器新增第二階段，逐課號抓 39 頁，沿用 800ms 間隔與既有 User-Agent。39/39 全數取得。 |
| 5 | 時間代碼對照表 | **不需要先決定**，見 19.3。 |
| — | 個人化問答歸屬 | 聊天頁與 Workspace **兩邊都有**，但私人摘要只有一份、期限只有一套，兩個入口都收斂到 `getStudentContextForWorkspace()`。 |

§18 的第 2、6、7、8、9 項仍未決定，對應的功能都還沒實作。

### 19.2 與規格不同的地方

- **不存 `auth_session_id`，存 session token 的 SHA-256 雜湊。** §14 要求 session token 不得寫入日誌；把它原樣複製到第二張表等於多一份可直接冒用的憑證。雜湊一樣能比對擁有權，但無法反推。
- **`COMPLETED` 可從任一 active 狀態到達**，不限於 `REVIEWING_PLAN`。學生按「完成並清除資料」的意思是「我結束了」，用 409 擋下來只會讓他的私人摘要繼續留在記憶體裡。
- **`course_meetings` 沒有 `classroom` 欄位。** 公開查詢頁的時間欄只有代碼，沒有教室；留一個永遠是 null 的欄位會讓人以為「已確認沒有教室」。
- **`course_offerings` 用 `department_and_grade` + `grade` 取代 `grade_limit`**，存的是「開課系級」原文加解析出的年級。
- **沒有「人數上限」與「先修／擋修／限修」欄位。** 公開頁面沒有這些資料；留空欄位會讓規劃器誤以為「已確認沒有限制」，而正確狀態是無法確認（§9.2 的 `RULES_UNAVAILABLE`）。
- **GET Workspace 對已終結的工作區回 200 並附狀態**，不回 404。狀態本身就是「已過期／已完成／已取消」的答案；回 404 會讓介面只能顯示「找不到」，學生無法分辨是正常清除還是出錯。寫入（延長、完成）仍然照 §5.3 對過期的工作區回 404。
- **行程啟動時把所有 active Workspace 標記為 EXPIRED。** 私人摘要只在記憶體，重啟後必然不存在；資料庫裡留著「還有效」的工作區會讓介面顯示一個空殼還在計時。
- **BroadcastChannel 多分頁同步未實作**（§7.6 寫的是「可使用」）。版本衝突由伺服器的 409 處理，前端收到 409 會重新對齊伺服器狀態並提示使用者。

### 19.3 時間代碼：衝堂與顯示分開處理

115-2 的 48 個有時間的班別，代碼全部落在 `102`–`510`，第一碼 1–5、後兩碼 02–10，與「第一碼＝星期、後兩碼＝節次」一致。但官方節次對照表尚未確認，所以劃了一條界線：

- **衝堂判斷只比對原始代碼是否相同**，不經過解讀。`108` 與 `108` 必然是同一時段，這個結論不需要知道 108 的含義 —— 所以即使對照表日後被推翻，這個硬限制仍然精確。測試 `time-code.test.ts` 把這條界線鎖住了（用一個無法解讀的代碼 `999` 驗證衝堂仍成立）。
- **解讀只用於顯示**，而且不宣稱任何鐘點時間。第 8 節是幾點幾分仍然需要官方作息時間表（§18.5 待補）。

### 19.4 學分的交叉驗證

39 個課號的學分與畢業科目表共有 7 個課號，數值完全一致（EEB102/110/211/332 各 3 學分，EEB118/124/127 各 1 學分）。這是獨立來源的對帳，不是自我驗證。

另外 2 個班別沒有時間代碼（EEB315 專業實習（二）、EEB332 畢業專題），已標記為「時間未定」並排除在衝堂判斷外，不會被當成「沒有課」。

### 19.5 新增的操作方式

```bash
# 重新抓課程目錄（含逐課學分；對學校伺服器約 40 次請求）
pnpm --filter @workspace/scripts run import:yzu-courses -- --semester 115-2

# 只驗證版型不抓學分
pnpm --filter @workspace/scripts run import:yzu-courses -- --semester 115-2 --skip-credits

# 把結構化目錄匯入 SQLite（不呼叫模型，不花 API 額度）
cd artifacts/api-server && node ./build.mjs && node ./dist/ingest-courses.mjs 115-2
```

新增環境變數 `CAMPUSFLOW_DB_PATH`：測試用 `:memory:`，上線指向持久化磁碟。

### 19.6 下一步

Phase 3（確定性規劃器）可以開始，資料面已就緒：開課清單、學分、衝堂判斷都有了。
唯一缺的是先修／擋修／限修規則 —— 依 §9.2，缺規則時必須標記 `RULES_UNAVAILABLE`，
不得當作已通過，所以第一版規劃器會把所有先修檢查標成「尚待人工確認」。

## 20. 個人 RAG 與無依據回答（2026-11-21）

這一節不在原本的 §1～§18 規劃裡，是使用者在 Phase 2 完成後追加的兩個需求：

> 1. 當學生上傳完後進入聊天室，LLM 應該要能將學生的資料自動轉換成專屬的 RAG。
> 2. 回答不應只局限於 knowledge 中的資料，可以基於 LLM 的認知回答，
>    但要標註是 LLM 的回答、沒有經過 RAG 確認，RAG 檢索中並無發現該問題的正規解答。

驗證：157 項單元測試（原 132 → 新增個人 RAG 22 項、無依據標示 6 項，
並改寫 session-store 的 7 項期望值）、四個套件 typecheck、前後端 production build。

### 20.1 需求 1：私人資料的專屬檢索

新增 `student-records/personal-index.ts`。原本的做法是把整份 `toLlmSummary()`
當一個區塊塞進提示詞，共用一個編號 `MY-RECORD#1`；現在切成有編號的片段，
依問題檢索後只送相關的幾段。

片段種類：學分總覽與對帳、各類別學分、尚缺畢業條件、報表的「必修未修」、
學校審查未通過原因、未通過／停修／重複修課、逐學期修課紀錄、待人工確認事項。

| 決定 | 內容 | 理由 |
| --- | --- | --- |
| 檢索方式 | 詞彙比對，不建向量 | 建向量要把私人紀錄送去 embedding API，那是對外傳輸的第二個出口；而且索引要存起來才有意義，跟「只留在記憶體」衝突。這裡的檢索鍵是課號與課名（精確字串），向量會讓 EEB102 去模糊匹配 EEB103 —— 那是退步。 |
| 索引存放 | 不存，每次回答即時組出來 | 多一份複本就多一個要記得清掉的地方。純字串運算，成本可忽略。 |
| 課名 | 改為送進 LLM | 舊版只送課號。學生問的是「我修過電路學嗎」。對學生的告知一直是「不含姓名、學號及數值成績」，課名從來不在排除清單裡。 |
| 數值成績 | 仍然不送 | 這是對外承諾的那一項。 |
| 「說明」欄原文 | 不送 | PDF 原文內容不受控；狀態（停修／未通過／當期）已由解析器正規化。 |
| 差額計算 | 在片段裡算完才寫成文字 | §8 要求程式計算；而且生成階段的數字驗證器只放行來源出現過的數字，給「10」和「6」讓模型自己減出「4」會讓整份草稿作廢。 |
| 修課紀錄 | 全有或全無 | 見 20.2。 |

檢索同時是隱私手段：問通識學分的人，他四年的修課紀錄根本沒有離開這個行程。
§7 的「不得揭露與問題無關的私人資料」因此從一條提示詞變成資料流上的事實，
並且有測試鎖住（`personal-index.test.ts`）。

### 20.2 修課紀錄為什麼全有或全無

檢索有個本質問題：某門課不在取出的片段裡，可能是沒修過，也可能只是沒被取出來。
這兩件事對學生的意思正好相反 —— 一個是去修，一個是別白修第二次。

所以修課紀錄不受片段上限約束：一旦問題和修課史有關（課號、課名、學年、
「修過」這類詞），就把所有學期都給；沒有關係時一個學期都不給。
檢索結果帶一個 `historyComplete` 旗標，提示詞裡明寫這一行，
`FACT_PROMPT` 第 8 條據此決定模型能不能說「你沒修過這門課」。

### 20.3 需求 2：RAG 查不到時仍然回答

`QA_MISS` 的處理從「轉人工、不給答案」改成「回答但標示未經 RAG 確認」。
新增 `state=UNVERIFIED`，與既有的 `UNGROUNDED`（非校務問題）分開。

標示做在四處，不只是一行小字：

1. 回答開頭 ——「RAG 檢索在校內規章裡沒有找到這題的正規解答。以下是語言模型依一般認知給的回答，未經 RAG 確認。」
2. 回答結尾 ——「以上沒有校內條文依據，講的是一般常見做法，可能與元智大學的實際規定不同。」
3. `run.state=UNVERIFIED` → 前端徽章「未經 RAG 確認（LLM）」，顏色比 UNGROUNDED 更強。
4. 工作區 trace 記下 `lookup_qa · QA_MISS` 與「改走無依據回答」。

這條路最危險的錯不是「講了一般做法」，是「把一般做法講成元智的規定」。
`CAMPUS_MISS_PROMPT` 第 2～4 條負責那條界線：具體數字只能以「一般常見做法」
的身分出現，而且必須在同一句話裡說明那不是本校規定；不得編造條號、辦法名稱、
網址、承辦人、分機；不得使用「依規定」這類說法。

`composeUngroundedAnswer()` 拆成純函式，所以「標示一定在」可以不花 API 額度就測到。

### 20.4 個人資料與無依據內容併用時

campus-miss 這條路會帶入私人摘要（offtopic 不會 —— 推薦午餐沒有理由看到成績單）。
問題是整段標成「未經核對」會把學生自己的真實學分一起貶值，所以回答裡會多一行：

> 其中與你個人修課狀況有關的數字，來自你上傳並確認的摘要（MY-RECORD#…），
> 那部分由本系統程式計算；其餘說明沒有規章依據。

### 20.5 對外告知的同步修改

- 使用說明的「不寫入硬碟、RAG 或對話紀錄」改為「不寫入硬碟、對話紀錄，
  也不會進入所有人共用的知識庫索引」。個人檢索只在記憶體、只屬於本人、
  隨工作區到期消失，但原本那句話字面上已經不精確。
- 使用說明新增三個依據狀態標籤的說明，以及「每次只依這一題取出相關片段」。
- 上傳同意的外部 LLM 那一項補上「每次只傳送與該問題相關的片段」。

### 20.6 尚未做的

- **UNVERIFIED 的回答沒有數字驗證器。** 有依據的那條路有 `validateDraftNumbers()`；
  這條路不能有 —— 一般做法的數字本來就不在任何來源文字裡，驗證器會把正確的回答擋掉。
  防線只有提示詞與標示。
### 20.7 實機測試結果（2026-11-21）

12 項全部通過。用開發資料庫的複本（255 chunk 的真實索引），私人資料全部合成，
跑完已刪除複本與腳本，原始 `.data/campus-agent.sqlite` 未被修改。

- `UNVERIFIED` 路徑成立：「學生證掉了要怎麼補發，要多少錢？」→ `state=UNVERIFIED`，
  開頭與結尾標示都在，0 筆條文引用，trace 有 `lookup_qa · QA_MISS`。
  回答內容正是設計意圖：「補發費用在多數學校可能會在幾十元到一百元之間，
  **但具體金額我無法確認**，建議你向系辦或學生事務處查詢」—— 數字以一般做法的
  身分出現，而且在同一句裡否認那是本校規定。
- 個人 RAG 成立：「我通識還差幾學分？」→ `[MY-RECORD#3][DEPT-GRAD#4]`，
  個人片段與規章條文各自引用。來源面板列出 4 筆條文 + 8 段個人片段。
- 檢索的隱私行為成立：問通識取出 8 段、**不含任何逐學期紀錄**；
  問課程取出 4 段、含完整修課史（2 個學期全給）。兩次都不含數值成績。

### 20.8 這次跑出來的一個既有問題（不是本批造成）

第一題「我想辦休學，流程是什麼？學費會退嗎？」**命中了**知識庫（`state=ANSWERED`），
引用 `DEPT-COURSE#26` 回答「文件中並未明確說明相關流程」—— 等於為「資料裡沒有」
這件事附上一個條文引用。這是 `RAG_MIN_SCORE=0.43` 太低的直接證據：
不相關的 chunk 通過了門檻，於是模型寫出一個有引用的非答案。

諷刺的是，現在 `UNVERIFIED` 的回答比這種「勉強命中」的回答有用得多 ——
它至少講了流程並說明哪裡要查證。所以門檻校準（`封測待辦清單.md` §5.1）
的優先度比先前更高：目前的設定會把本該走 UNVERIFIED 的題目攔在 ANSWERED，
而那是兩條路裡比較差的那一條。

### 20.9 仍未做的

- **`UNVERIFIED` 的回答沒有數字驗證器，而且不可能有。** 有依據的那條路有
  `validateDraftNumbers()`；這條路不能有 —— 一般做法的數字本來就不在任何來源
  文字裡，驗證器會把正確的回答擋掉。防線只有提示詞與標示。
- 這次只驗了 2 題校務問題。提示詞的界線（不得把一般做法講成本校規定）在這 2 題
  成立，但那不是統計上的保證，需要 `封測待辦清單.md` §5.4 的測試集。
