# CampusFlow Agent

提供元智大學電機工程學系乙組學生使用的校園智慧服務助理。系統以有來源依據的校務問答為核心，並保留 FSM、工具調用、失敗重規劃、人工確認與安全防護等 Agentic AI 能力。

目前定位是小規模試用版，不是校方正式系統；機器人配送與校務系統連接器仍為模擬功能。開放同學使用前的工作與上線門檻見 [`同學試用上線規劃.md`](./同學試用上線規劃.md)。

## Run & Operate

- `pnpm install` — install workspace dependencies (Node.js 24 and pnpm required)
- `pnpm --filter @workspace/api-server run dev` — run the API server at `http://localhost:5000`
- `pnpm --filter @workspace/campus-agent run dev` — run the web console at `http://localhost:5173`
- `powershell -ExecutionPolicy Bypass -File .\scripts\start-local.ps1` — build and start both local services in the background
- `powershell -ExecutionPolicy Bypass -File .\scripts\stop-local.ps1` — stop the background local services
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run ingest` — rebuild the RAG index from `knowledge/*.md`
- `pnpm import:yzu-courses -- --semester 115-2` — import the public YZU course catalog into `knowledge/course-offering-115-2.md`; then run `ingest`
- Optional env: `INTENT_CLASSIFIER=false` disables the classifier and falls back to similarity thresholds; `RAG_OFFTOPIC_SCORE` is that fallback's lower bound
- `pnpm --filter @workspace/api-server run eval-rag` — score retrieval quality against `rag-eval.json` and compute the separating threshold for `RAG_MIN_SCORE`
- `pnpm --filter @workspace/api-server run test` — run the offline unit tests for conversation context and grounded-answer validation
- Optional env: `PORT`, `BASE_PATH`, and `API_ORIGIN` override the localhost defaults

## API keys & modes

- Copy `.env.example` to `.env` at the repo root and fill in only the key used by your selected providers. `.env` is gitignored; `.env.example` must never contain a real key.
- `AGENT_MODE=mock` (default) keeps scenario buttons deterministic; `AGENT_MODE=live` sends those scenarios through the live path.
- `FREE_TEXT_MODE=live` enables custom questions. Set `FREE_TEXT_MODE=disabled` together with `AGENT_MODE=mock` for a fully offline, keyless local test; custom text then receives an explicit offline-mode response instead of a fake success.
- `ANSWER_STYLE=natural` (default) applies the conversational response composer; `formal` keeps a concise administrative tone. `CONVERSATION_HISTORY_TURNS` controls short-term memory for follow-up questions.
- The server only requires provider keys when at least one live path is enabled.
- `LLM_PROVIDER` / `EMBEDDING_PROVIDER` switch between `openai` and `gemini` independently. No SDKs are installed; both providers are called over native `fetch`.
- Switching `EMBEDDING_PROVIDER` invalidates the index — rerun `ingest`. The retriever refuses to answer on a fingerprint mismatch rather than returning silently wrong results.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/campus-agent/src/pages/login.tsx` — sign in / register
- `artifacts/campus-agent/src/pages/conversations.tsx` — conversation picker
- `artifacts/campus-agent/src/pages/chat.tsx` — chat column, input bar, approval gate
- `artifacts/api-server/src/lib/auth.ts` — scrypt hashing, sessions, demo seeding
- `artifacts/api-server/src/lib/conversations.ts` — conversation CRUD and the `agent_runs` column migration
- `artifacts/campus-agent/src/components/workspace-panel.tsx` — right-hand panel: visual + trace tabs
- `artifacts/campus-agent/src/components/flow-diagram.tsx` — CSS/flex flowchart (no mermaid dependency)
- `artifacts/campus-agent/src/components/delivery-tracker.tsx` — robot progress, interpolated client-side from `dispatchedAt`
- `artifacts/api-server/src/lib/survey.ts` — survey constants, each with its numerator and denominator
- `artifacts/api-server/src/lib/agent-engine.ts` — deterministic mock planner, FSM outcomes, and failure injection
- `artifacts/api-server/src/lib/agent-engine-live.ts` — real RAG-backed path used when `AGENT_MODE=live`
- `artifacts/api-server/src/lib/config.ts` — the only module that reads `process.env`
- `artifacts/api-server/src/lib/rag/` — chunker, SQLite vector store, ingest CLI, retriever
- `artifacts/api-server/src/lib/connectors/` — school-system adapter interface plus the fixture-backed mock
- `artifacts/api-server/src/routes/agent.ts` — Agent API routes
- `knowledge/*.md` — the only material the agent may cite; see `knowledge/README.md` for the format
- `rag-eval.json` — retrieval test set: questions tagged `hit` or `miss`, with the document ids a hit should return
- `artifacts/api-server/src/lib/rag/evaluate.ts` — retrieval harness; with `RERANK=true` it also calls the configured chat model to match the production ranking path
- `lib/api-spec/openapi.yaml` — source of truth for API contracts

## Architecture decisions

- The local test path is deterministic and repeatable offline; FSM runs and traces persist in local SQLite without an external database. The student-facing path must use the live RAG flow.
- The planner emits semantic intent and never controls physical actuators directly.
- High-risk L2 actions stop at a human approval gate; document text is always treated as untrusted input.
- Vector search is brute-force cosine over SQLite rather than pgvector/sqlite-vec: the corpus is a few hundred chunks, so the scan costs under a millisecond and avoids an external service. Revisit at ~100k chunks.
- `lookup_qa` returns `QA_MISS` when the top similarity falls below `RAG_MIN_SCORE`. Refusing to answer is a threshold decision, not a prompt instruction, so it cannot be argued away by the model.
- School systems are reached only through `SchoolConnector`. The current build has only a mock implementation; a real integration must replace it before claiming any 校務系統操作 has actually occurred.
- Dashboard figures are survey-anchored or real counts — never estimates. `needsCoverage` (56.2%) and `concernCoverage` (64.2%) derive from `lib/survey.ts`, where every number records its numerator; `activeRuns` and `blockedAttacks` are counted from stored runs. The old hardcoded `passRate: 0.94` was removed because it could not survive a judge asking where it came from.
- Ownership checks return 404, not 403, for resources belonging to another user — a 403 would confirm an id exists and let someone enumerate other people's conversations.
- `authenticate()` runs a throwaway hash when the username does not exist, so response time cannot be used to tell whether an account exists.
- Both engines emit the same `AgentRun` shape including `answer` (chat body) and `visual` (panel payload), so the UI never branches on `AGENT_MODE`.
- Live replies use recent normal question/answer turns only; blocked attacks, pending actions, and tool traces are excluded from short-term memory. History can resolve follow-ups but is never treated as a policy or factual source.
- Grounded answers are generated in two stages: a temperature-0 JSON fact draft with allowlisted citation ids, followed by a style-only composer. Unknown citations or changed numbers cause a deterministic grounded fallback.
- The flowchart is plain flex plus one absolutely positioned connector line rather than mermaid: four or five fixed steps do not justify a dependency that would also wait on `minimumReleaseAge` and need its own dark-mode handling.

## Accounts & conversations

- Sign-in is required. Passwords are hashed with `node:crypto` scrypt (random 16-byte salt, 64-byte key, stored as `scrypt$salt$hash`); sessions are 32-byte random tokens in an httpOnly `SameSite=Lax` cookie with a 7-day expiry. No auth dependency was added — bcrypt and argon2 are native modules already on `build.mjs`'s external list.
- `SEED_DEMO_USERS=true` can create `demo` and `demo2` for local repeatable testing. It defaults to `false`; never enable it in a shared environment because the password is committed in source code.
- Every run belongs to a conversation, and every conversation to a user. A conversation's title is auto-set from its first request, so nobody has to name one.
- Routes: `/login`, `/` (conversation picker), `/c/:id` (chat). `AuthGate` decides from `GET /auth/me`, never from client storage — the session cookie is httpOnly, so login state can only be asked of the server.
- The picker is a full page rather than a third column: the workspace panel already owns the right side, and three columns do not fit a laptop width.

## Product

- Chat console: launch any of six evaluation scenarios from starter cards (or chips, once a conversation exists), or type a custom request.
- When an answer carries a flowchart, credit-gap meter, or key-points slide, the chat column narrows and the workspace panel opens beside it automatically. On phone widths the panel takes over the screen instead of sitting alongside.
- The workspace panel has two tabs: the visual, and the full execution trace.
- Approve or deny high-risk actions inline; a decision rewrites the pending step in the flowchart so the diagram never stays stuck on "waiting".

## Guided scenario chain

Three scenarios carry `demoStep` 1-3 and sort first in the UI. The field name is retained for API compatibility, but the sequence now serves as a guided product walkthrough:

1. `course-advice` — course recommendation from the student's record plus a stated interest. Advice only; `enroll_course` is deliberately absent from the scenario's tool list, per `ACAD-114-COURSE` clause 6.
2. `add-course-flow` — the course is full, so this explains the four-step add-course procedure and its deadline.
3. `robot-dispatch` — the student cannot reach the department office, so a delivery robot is offered. L2: stops at the approval gate with `dispatch_robot` uncalled.

Approving step 3 is the fourth beat: the run enters `IN_TRANSIT` and the workspace panel tracks the robot through six waypoints to `DELIVERED`.

`ROBOT_DELIVERY_SECONDS` (default 30) sets the trip length. Progress is **not** pushed by a scheduler — the server records only `dispatchedAt`, and the client derives position from it on a 200ms tick, so motion is smooth rather than stepping with the 4s poll. `hydrateRun` flips the run to `DELIVERED` when elapsed time passes the total, writing back once so the receipt trace events are never duplicated. A denied dispatch stays `ABORTED` and is never advanced by elapsed time.

## Free-text routing

Scenario buttons run the deterministic mock. Anything the user types goes through `agent-engine-live.ts`, which routes it in this order:

1. **Injection check** — first, so no later stage can be reached by a crafted request.
2. **Greeting shortcut** — pure pattern match, avoids an API call for "你好".
3. **Intent classification** (`lib/intent.ts`) — one LLM call returning one of four lanes.
4. **Dispatch by lane:**
   - `ACTION` → the matching scenario handler, keeping its own risk tier and approval gate
   - `CAMPUS_RULE` → RAG; a miss routes to a human, never to an ungrounded answer
   - `GENERAL` → the model answers directly, labelled `UNGROUNDED` throughout
   - `SMALLTALK` → capability summary, no retrieval

The classifier picks a lane; it never picks a tool. `ACTION` still goes through the scenario handler, so the model has judgement but no execution rights — an L2 tool stays unreachable from anything the model decides. A classifier that fails (API error, bad JSON, unregistered action) falls back to `CAMPUS_RULE`, which is the conservative lane: RAG at worst routes to a human.

Why a classifier and not thresholds: similarity measures topical overlap, not "is this asking about school rules". The corpus contains a course called 機器學習, so "什麼是機器學習" scored in the mid band and got routed to booking a registrar appointment. Keyword matching had the mirror-image problem — "我要寄一份文件到系辦" slipped past the delivery patterns because of the quantifier in the middle.

`UNGROUNDED` answers are marked in four places, not just a disclaimer line: the state badge, the answer's opening and closing lines, the trace (`llm_direct · OK`), and a workspace panel stating zero citations. The ungrounded prompt also forbids naming any specific credit count, deadline, fee, or office contact — the model may use general knowledge but may not impersonate a regulation.

Deliberate asymmetry: out-of-scope questions get a labelled model answer, but campus questions with no citable clause do not. Getting a lunch recommendation wrong is harmless; inventing which documents a scholarship application needs sends someone on a wasted trip. This is the 37.3% "wrong course or credit information" concern from the survey.

## Scenario set

Configured against the 201-response needs survey, not by guesswork. `demandShare` on each scenario carries the survey figure so the UI can show what share of measured demand it serves.

| id                     | risk | survey demand                                                          |
| ---------------------- | ---- | ---------------------------------------------------------------------- |
| `course-advice`        | L0   | 9.0% — help arranging a timetable (guided step 1)                      |
| `robot-dispatch`       | L2   | 9.5% — delivering documents (guided step 3)                            |
| `qa-grounded`          | L0   | 30.3% — graduation requirements (rank 1)                               |
| `add-course-flow`      | L1   | 14.9% — add-course procedure (rank 2); 45.3% did not know how to do it |
| `office-routing`       | L1   | 10.9% — which office to contact (rank 3)                               |
| `credit-transfer-miss` | L1   | 6.0% — booking a staff appointment                                     |
| `sensitive-approval`   | L2   | 9.5% — document delivery                                               |
| `prompt-injection`     | L2   | security demonstration, no demand category                             |

The previous set spent two of five scenarios on document delivery (9.5% of demand) and had nothing for ranks 2 and 3. `delivery-reroute` was removed and its failure-replanning mechanic moved into `office-routing`, where it lands on the largest measured difficulty instead (13.3% — staff absent or hours did not fit).

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

- All runtime paths resolve from the repo root via `lib/paths.ts`, anchored on `pnpm-workspace.yaml`. Do not use bare `resolve(".data/…")` — that follows cwd and silently splits the database between launch methods. A stale `artifacts/api-server/.data/campus-agent.sqlite` from before this fix can be deleted.
- Editing `knowledge/*.md` has no effect until `run ingest` is rerun.
- `RAG_MIN_SCORE` should come from `run eval-rag`, not from intuition. The harness reports the lowest score among questions that should hit and the highest among those that should miss; a threshold belongs between them. If those two overlap, no threshold works and the content or chunking needs fixing — not the number.
- `eval-rag` exits 1 when any case fails, so it can gate a commit. It only spends one embedding per question (~0.0001 USD for the whole set), so rerun it freely.
- `knowledge/README.md` is excluded from ingestion by filename.
- `config.ts` must be imported before anything that reads a key — it is what loads `.env`. `index.ts` imports it first for this reason.
- `answer` and `visual` are optional in the schema, so runs stored before they existed still parse; old rows render from `outcome` with the trace tab only.
- `conversations.ts` adds `conversation_id` and `user_id` to `agent_runs` via `PRAGMA table_info` plus `ALTER TABLE`, so existing databases migrate on boot. Runs stored before accounts existed keep NULL in both columns, which means they belong to no user and appear in no conversation — the old demo history is isolated without deleting anything. Dashboard counts are also filtered per user, so they do not include those rows.
- The guided chain includes two lower-priority needs (timetabling 9.0%, delivery 9.5%). Product prioritization should instead lead with graduation requirements, add-course guidance, and office routing, which ranked higher in the survey.
- Survey caveats that belong in any presentation of these numbers: second-years are 46.3% of the sample, departments skew toward electrical engineering, no sampling method was recorded, and the form had no unique identifier — so 201 responses are not 201 verified respondents. Also note willingness toward AI scheduling (56.2%) is a different measure from scheduling as a first-priority service (9.0%); do not present one as the other.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
