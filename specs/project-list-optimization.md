# Project List Optimization Plan

Status: proposed
Date: 2026-12-08
Scope: the project list page, the APIs it calls, and the shared hooks it loads.

## 1. Goal

Cut database round trips and payload bytes when the project list loads, without changing what the page shows.

Success criteria:

- The project list page makes 1 or 2 HTTP requests instead of 4.
- No full-collection fetch of budget, actual, or trx happens on this page.
- Database operations per page load drop from roughly 29 to under 10.
- The task counts (done/total for budget, actual, trx) stay identical.

## 2. Files analyzed

| Layer | File | Role |
|---|---|---|
| API | `backend/src/api/project.js` | Project routes and response schemas |
| API | `backend/src/module/project/getAllProject.js` | List handler |
| API | `backend/src/module/project/getProjectById.js` | Detail handler |
| API | `backend/src/module/project/runFinance.js` | Recomputes project `info` |
| API | `backend/src/module/budget/getAllBudget.js` | Full budget collection |
| API | `backend/src/module/actual/getAllActual.js` | Full actual collection |
| API | `backend/src/module/trx/getAllTrx.js` | Full trx collection |
| Auth | `backend/src/module/auth/protect.js` | Runs on every protected request |
| Models | `backend/src/model/project.js`, `budget.js`, `actual.js`, `trx.js`, `user.js` | Schemas, refs, indexes |
| UI | `frontend/src/pages/AllProject/index.tsx` | Project list page |
| UI | `frontend/src/pages/AllProject/ProjectTable.tsx` | Table, filters, counts |
| Hook | `frontend/src/hooks/useProject.ts` | Project state and fetches |
| Hook | `frontend/src/hooks/useBudget.ts`, `useActual.ts`, `useTrx.ts` | Collection state |
| Service | `frontend/src/services/projectService.ts` | HTTP calls and types |
| Consumer | `frontend/src/pages/ProjectDetail/index.tsx` | Uses `useProject` |
| Consumer | `frontend/src/pages/ProjectDetail/BatchAttachAllActualToTrxDialog.tsx` | Uses `getAllProject` and `lTrx` |

## 3. Current behavior

1. `AllProject` mounts. `useProject` runs its mount effect at `useProject.ts:150-152`, which calls `GET /api/project/getAll`.
2. The page effect at `AllProject/index.tsx:30-39` calls `GET /api/budget/getAll`, `GET /api/actual/getAll`, and `GET /api/trx/getAll` in parallel.
3. Every request passes through `protect`. It reads the user with `User.findById` and then writes `lastAccess` with `currentUser.save()` (`protect.js:26-33`).
4. `getAllProject` runs `Project.find({})` and populates `updatedBy`, `lBudget`, `lActual`, `lTrx` (`getAllProject.js:8-50`).
5. `getAllBudget` populates `project`, `updatedBy`, `lActual` (`getAllBudget.js:6-27`).
6. `getAllActual` populates `project`, `updatedBy`, `assignee`, `budget`, `trx`, and `trx.project` (`getAllActual.js:6-44`).
7. `getAllTrx` populates `project`, `updatedBy`, `assignee`, `lActual` (`getAllTrx.js:6-31`).
8. `useProject` derives `budgetCount`, `actualCount`, `trxCount` from the populated arrays (`useProject.ts:16-21`). `ProjectTable` never reads those fields.
9. `ProjectTable` renders done/total counts from `projectStats` (`ProjectTable.tsx:389-411`). That map is built in `AllProject/index.tsx:40-73` by filtering the three full collections once per project.
10. Money cells read `project.info`, which is a stored snapshot updated by `runFinance`.

## 4. Database access accounting

Per project list page load:

| Request | Auth reads | Auth writes | Data queries | Data queries explained |
|---|---|---|---|---|
| `GET /project/getAll` | 1 | 1 | 5 | find + 4 populates |
| `GET /budget/getAll` | 1 | 1 | 4 | find + 3 populates |
| `GET /actual/getAll` | 1 | 1 | 7 | find + 5 populates + nested `trx.project` |
| `GET /trx/getAll` | 1 | 1 | 5 | find + 4 populates |
| **Total** | **4** | **4** | **21** | **29 operations** |

Every populate path is a separate query. Populates by `_id` use the `_id` index. There are no secondary indexes anywhere in `backend/src`, so any filter by `project` is a collection scan.

The payload is the entire budget, actual, and trx collections with nested populated documents. It grows with every record ever created, on every visit.

## 5. Findings

**F1. Two count systems exist and the expensive one is the one displayed.**
`useProject` computes counts from `lBudget/lActual/lTrx`, then `AllProject` recomputes the same counts by downloading all three collections. Only the second result is rendered. The first is dead weight that costs 3 populates.

**F2. The list endpoint populates arrays the list does not render.**
`lBudget`, `lActual`, and `lTrx` are not shown in `ProjectTable`. `updatedBy` is not shown either. Only `lTrx` is used by the `BatchAttachAllActualToTrxDialog` (`BatchAttachAllActualToTrxDialog.tsx:57`).

**F3. The project list page downloads three entire collections to compute three numbers per project.**
The page only needs `project`, `done` per child record to build counts. It receives every field of every budget, actual, and trx plus populated joins.

**F4. `getAllActual` is the heaviest chain.**
Six populate queries plus a nested populate inside `trx`. Most of that data is not used by the count computation.

**F5. `protect` performs a write on every authenticated request.**
`findById` loads the full user document, then `save()` validates and writes it back just to set `lastAccess`. Four parallel page requests produce four concurrent writes on the same user document.

**F6. `useProject` fetches on mount everywhere it is used.**
`ProjectDetail/index.tsx:48-52` only needs `fetchProjectById`, `runFinance`, and `updateProject`. It still triggers a full project list fetch with all four populates.

**F7. No indexes for project-scoped queries.**
`Budget.find({ project })`, `Actual.find({ project })`, and `Trx.find({ project })` scan. The same queries sort by `createdAt`. A compound `{ project: 1, createdAt: -1 }` index serves filter and sort.

**F8. No pagination or server-side filtering.**
`getAllProject` returns every project. The table filters and sorts in memory (`ProjectTable.tsx:256-362`).

**F9. Client-side stats are quadratic.**
`AllProject/index.tsx:43-70` runs one filter over each full collection per project, which is O(projects × records). The six selected-sum memos at `ProjectTable.tsx:451-509` each do a linear `find` per selected row.

**F10. The batch attach dialog reloads the full project list.**
`BatchAttachAllActualToTrxDialog.tsx:46` calls `getAllProject` just to fill a project select and read `lTrx`.

**F11. `runFinance` is an N+1 loop.**
It calls `Budget.findById` per budget and `Actual.findById` per actual, then saves the project (`runFinance.js:24-51`). It is not on the list page, but it feeds the `info` snapshot the list displays.

**F12. Relationships are stored twice.**
`Project.lBudget/lActual/lTrx` duplicate `Budget.project`, `Actual.project`, `Trx.project`. Every write must keep both sides in sync and every read pays for populates.

## 6. Recommendations

| Priority | Recommendation | Impact | Effort | Risk |
|---|---|---|---|---|
| P0 | R1 Server-side task counts | Removes 3 full collection loads | M | Low |
| P0 | R2 Slim `project/getAll` | 5 queries to 1, much smaller payload | S | Low |
| P0 | R3 Fix `protect` lastAccess write | Removes 1 write per request | S | Low |
| P0 | R4 Remove implicit fetch from `useProject` | Removes 5 queries on project detail | S | Low |
| P0 | R5 Add indexes | Turns scans into index lookups | S | Low |
| P1 | R6 Pagination and server-side filter | Bounds payload and render cost | M | Medium |
| P1 | R7 Linear stats and selection sums | Removes O(n²) work | S | Low |
| P1 | R8 Light project options for dialogs | Removes a full list load | S | Low |
| P1 | R9 Request dedupe or short cache | Avoids repeat loads on navigation | M | Medium |
| P2 | R10 Trim shared collection endpoints | Cuts other pages' payloads | M | Medium |
| P2 | R11 Remove duplicated `l*` arrays | Simplifies writes and reads | L | High |
| P2 | R12 Fix `runFinance` N+1 | Faster finance recalculation | M | Medium |

### P0

**R1. Compute task counts on the server and stop loading full collections in `AllProject`.**
Add one endpoint that returns counts per project, or fold counts into the project list response. A grouped aggregation over each child collection with `_id: $project` and `total`/`done` sums returns tiny documents. Three grouped aggregations replace three full populated collections. Delete the page effect at `AllProject/index.tsx:30-39` and the per-project filtering at lines 40-73. Feed `projectStats` from the new payload.

**R2. Slim `GET /project/getAll`.**
Add a projection with only the fields the table renders: `code`, `name`, `active`, `done`, `typ`, `tags`, `stDate`, `enDate`, `client`, `info`, `updatedAt`, `year`. Remove the `updatedBy`, `lBudget`, `lActual`, `lTrx` populates. If counts are folded into this response, compute them with one aggregation instead of populates. Expected result is one data query for the list.

**R3. Stop writing on every request in `protect`.**
Replace `save()` with a targeted update, and only touch `lastAccess` when it is stale, for example older than five minutes. A stale check with `updateOne` keeps activity tracking while removing the read-modify-write and the concurrent saves. Also project only the user fields handlers need.

**R4. Make `useProject` fetch explicit.**
Remove the mount effect, or accept `{ autoFetch: false }`. `AllProject` calls `fetchAllProject` itself. `ProjectDetail` stops paying for a list it does not use.

**R5. Add secondary indexes.**
`budget { project: 1, createdAt: -1 }`, `actual { project: 1, createdAt: -1 }`, `trx { project: 1, createdAt: -1 }`, and `project { stDate: 1 }` for list sorting. Declare them in the schemas so they are part of the model, not a manual database step.

### P1

**R6. Add pagination, search, and filters to the project list API.**
Accept `page`, `limit`, `search`, `active`, `typ`, `year`. Return `items` and `total`. Keep a default page size around 50. The table keeps its current controls and sends them to the server. This also removes the redundant order, since the backend sorts ascending and the table sorts descending by default.

**R7. Make the client math linear where it remains.**
Build one `Map` per collection keyed by project id, then compute stats in a single pass. Normalize the project id shape once. The budget filter currently handles both a string and an object, while actual and trx only read `project._id`.

**R8. Give dialogs a light project option endpoint.**
Return `_id`, `name`, and trx `_id`/`name` only. Use it in `BatchAttachAllActualToTrxDialog` instead of `getAllProject`.

**R9. Dedupe or cache list requests.**
Axios request dedupe or a short-lived cache for the project list prevents a refetch on every route entry. Keep invalidation explicit after create, update, delete, and finance runs.

### P2

**R10. Trim the shared collection endpoints per consumer.**
`getAllBudget`, `getAllActual`, and `getAllTrx` also serve `TimeBudget`, `TimeActualByAssignee`, and `TimeTrxByAssignee`. Give each page a purpose-built projection or summary endpoint instead of one maximal join chain for everybody.

**R11. Remove the duplicated `l*` arrays from `Project`.**
Use the child `project` field as the single source of truth. This removes three populates from the list and detail paths. It is a write-path migration, so plan it as its own change.

**R12. Fix the `runFinance` loop.**
Load the budgets with one `$in` query, load the actuals with one `$in` query, aggregate in memory, and persist with `updateOne`. The current loop is one round trip per budget plus one per actual, and the final `save()` rewrites the whole project.

## 7. Target design

### Project list contract

`GET /api/project/getAll?page=1&limit=50&search=&active=&typ=&year=`

Each item:

- `_id`, `code`, `name`, `active`, `done`, `typ`, `tags`
- `stDate`, `enDate`, `client`, `info`, `updatedAt`
- `stats` with `budget`, `actual`, `trx`, each `{ done, total }`

Explicitly absent: `lBudget`, `lActual`, `lTrx`, `updatedBy`, `note`.

`GET /api/project/:id` keeps the arrays for the detail page and dialogs.

### Count implementation options

| Option | Shape | Tradeoff |
|---|---|---|
| A | Three `$group` aggregations merged in the handler | Simple, 3 tiny queries, easy to verify |
| B | `$lookup` from grouped counts into the project pipeline | 1 query, more complex, needs index care |
| C | Denormalized counters on `Project`, updated on child writes | Fastest reads, most write coupling, needs backfill |

Recommendation: A first. Move to C only if measurement shows the grouped scans cost too much.

### Compatibility

The only consumers of the removed list fields are `useProject`, `AllProject`, and `BatchAttachAllActualToTrxDialog`. Migrate them in the same change. Do not keep both response shapes.

## 8. Phased plan

**Phase 0. Baseline measurement.**
Enable query logging in development or use the Mongo profiler. Capture one project list load: operation count by collection, response bytes per request, and render time. Keep the numbers in this file.

**Phase 1. Auth hot path (R3).**
Change `protect`, verify login, role checks, and active-user rejection still work, verify one `lastAccess` write per five-minute window instead of one per request.

**Phase 2. Project list read model (R1, R2).**
Add the count query, slim the list response, update the response schema. Verify count parity against the current UI on projects with zero children, done children, and mixed types.

**Phase 3. Frontend wiring (R1, R4, R7, R8).**
Remove the three collection fetches and the mount effect. Feed stats from the API. Migrate the batch dialog. Verify the page renders identical counts and money cells.

**Phase 4. Indexes (R5).**
Declare them in schemas. Check query plans with `explain` before and after.

**Phase 5. Pagination and server-side filters (R6, R9).**
Update the service types and table state. Verify each filter and the selected-row totals.

**Phase 6. Structural cleanup (R10, R11, R12).**
Separate changes. Each one needs its own regression pass.

## 9. Verification

- Operation count: Mongo profiler or Mongoose debug output for one page load, before and after each phase.
- Payload size: browser network tab, sum of response bytes for the project list page.
- Count parity: compare `stats` per project with the current client computation. Include a project with no budgets, one with all done, and one with mixed types.
- Regression pages: `ProjectDetail`, `BatchAttachAllActualToTrxDialog`, `TimeBudget`, `TimeActualByAssignee`, `TimeTrxByAssignee`.
- Schema check: confirm `year` actually survives the Fastify response serialization. The current `resp_200` schema at `backend/src/api/project.js:10-114` does not declare it, while the table reads it at `ProjectTable.tsx:768`.
- Query plans: `explain` shows IXSCAN for the project-scoped queries after Phase 4.
- Realistic data: seed from `mongodb_backups` if it contains a representative dataset, and record before/after numbers.

## 10. Risks

- Count semantics can drift. The current page reads budget `project` as either a string or an object, and actual/trx as `project._id`. The server aggregation must use the stored reference field consistently.
- Removing `lTrx` from the list response breaks the batch attach dialog unless R8 lands first.
- The shared collection endpoints serve other pages. Do not trim them without checking those consumers.
- Throttling `lastAccess` reduces activity timestamp precision. Confirm that is acceptable for admin screens.
- Index creation on large collections takes time and disk. Do it deliberately in each environment.
- Pagination changes the table's select-all semantics. It currently selects every filtered project.

## 11. Out of scope

- Full optimization of the project detail page beyond the shared hook fix.
- The time-tracking pages, beyond protecting them from endpoint changes.
- Caching at the HTTP or database layer.
- Any code change. This document is the plan only.
