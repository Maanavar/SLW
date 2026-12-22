# CLAUDE.md — Siva Lathe Works (SLW)

This file is the authoritative guide for AI coding agents working in this repository.
Read it fully before writing any code, suggesting any change, or answering any architectural question.

---

## What this project is

**Siva Lathe Works (SLW)** is a full-stack business management system for a lathe manufacturing shop.
It manages jobs, customers, payments, commissions, expenses, invoices, and financial reporting.

The system is used by internal staff only (admin-role users). There is no public-facing API.

---

## Stack at a glance

| Layer      | Technology                                                                 |
|------------|----------------------------------------------------------------------------|
| Frontend   | React 18, TypeScript, Vite, React Router 6 (hash), TanStack Query, Zustand |
| Validation | Zod (both frontend and backend)                                            |
| Charts     | Recharts                                                                   |
| Export     | ExcelJS (Excel), jsPDF + html-to-image (PDF)                               |
| Backend    | Express 4, TypeScript, Prisma 5, PostgreSQL 16                             |
| Auth       | Cookie-based JWT (`slw_session`) via `jose`                                |
| Testing    | Vitest + Supertest                                                         |
| Monitoring | Sentry (optional, DSN via env)                                             |
| Infra      | Docker Compose (PostgreSQL + Adminer); NGINX in production                 |

---

## Repository layout

```
/                          ← repo root (also frontend)
  src/
    App.tsx                ← root layout: sidebar, header, session timeout, global modals
    main.tsx               ← router (hash), lazy routes, error boundaries, React Query provider
    screens/               ← page-level screens (one folder per feature)
    components/
      layout/              ← Sidebar, TopHeader, MobileNav, NotificationBell, Overlay
      ui/                  ← shared UI: DataTable, Modal, Toast, SearchableSelect, Badge, StatCard …
      modals/              ← CustomerModal, WorkTypeModal, CategoryModal
      charts/              ← chart wrappers
      dashboard/           ← dashboard-specific components
      job-card/            ← job card components
    hooks/                 ← 13 React Query hooks (useJobsQuery, useCustomersQuery, …)
    stores/
      dataStore.ts         ← main Zustand store (35 KB) — all fetched data lives here
      uiStore.ts           ← UI state: sidebar open, mobile drawer, modal flags
    lib/                   ← 25 pure utilities (no React)
    types/                 ← shared TypeScript types
    constants/             ← app-wide constants
    styles/                ← global CSS

  backend/
    src/
      index.ts             ← server entry: port 3001, port-fallback dev mode, graceful shutdown
      app.ts               ← Express app: CORS, Helmet, cookie-parser, 2 MB JSON limit, Morgan
      routes/              ← route files: parse → validate (Zod) → call a service → respond
      services/            ← all business logic and Prisma access (jobService, paymentService,
                             customerService, commissionPaymentService, tdsRemittanceService, …)
      domain/              ← enums, Zod schemas (`*Schemas.ts`) and pure rule functions
                             (`jobRules.ts`, `paymentRules.ts`) with their unit tests
      middleware/
        auth.ts            ← requireAuth: validates slw_session JWT, attaches user to req
        asyncHandler.ts    ← wraps async route handlers, forwards errors to Express
        errorHandler.ts    ← global Express error handler
        httpError.ts       ← HttpError(status, message) factory
        notFound.ts        ← 404 handler
      lib/                 ← cache utilities (ioredis)
      utils/               ← date helpers, ID generators, pagination
      config/              ← env validation and runtime config
      db/                  ← Prisma client singleton
      openapi/             ← OpenAPI 3 spec + Swagger UI route

    prisma/
      schema.prisma        ← 15 Prisma models (see Database Models section)
```

---

## All screens

| Screen folder         | Purpose                                            |
|-----------------------|----------------------------------------------------|
| `auth/`               | Login                                              |
| `dashboard/`          | Summary stats and charts                           |
| `jobs/`               | Job list, add/edit jobs                            |
| `customers/`          | Customer list, balances, ranking                   |
| `payments/`           | Payment recording and history                      |
| `worktypes/`          | Work type catalog management                       |
| `commission-dc/`      | DC (delivery challan) commission screen            |
| `expenses/`           | Expense manager (recurring + one-off)              |
| `finance/`            | Finance reports (FinanceReports.tsx at src root)   |
| `history/`            | Activity/audit history                             |
| `invoice/`            | Invoice generation                                 |
| `statement/`          | Printable customer statement: dated debits/credits, running Dr/Cr balance (`customerStatementUtils.ts`) |
| `owner-report/`       | Owner P&L summary                                  |
| `records/`            | General records view                               |
| `followups/`          | Customer follow-up scheduler                       |
| `logger/`             | System log viewer, admin ops: month lock + month-end close checklist, backups, recently deleted |

---

## All API routes

All routes are mounted under `/api` and require `requireAuth` unless noted.

| File                    | Prefix                      | Notes                                    |
|-------------------------|-----------------------------|------------------------------------------|
| `auth.ts`               | `/api/auth`                 | Login, logout, session check — no auth   |
| `customers.ts`          | `/api/customers`            | CRUD. Delete is a hard delete, refused while jobs, payments or commission payouts exist — retire a customer with `isActive=false` |
| `jobs.ts`               | `/api/jobs`                 | CRUD, filtering, status updates; `GET /next-bill-no` (RMP) |
| `jobCardPhotos.ts`      | `/api/job-card-photos`      | RMP DC photo per job card; `POST /scan-rmp` reads a slip with Claude |
| `payments.ts`           | `/api/payments`             | Payment recording and history; `DELETE ?all=true` removes vouchers only (never touches `Job.paidAmount`) |
| `workTypes.ts`          | `/api/work-types`           | CRUD                                     |
| `expenses.ts`           | `/api/expenses`             | CRUD, recurring support                  |
| `commissionWorkers.ts`  | `/api/commission-workers`   | CRUD for commission worker profiles      |
| `commissionPayments.ts` | `/api/commission-payments`  | Payout recording; worker must exist and belong to the customer, `workerName` comes from the worker, any `jobIds` must be that worker's and not already paid. `paymentType: 'agent'` records cash paid to an agent (stored with `workerId`/`customerId` 0 + `agentName`); agent rows are never worker commission, so totals over payouts must skip them |
| `tdsRemittances.ts`     | `/api/tds-remittances`      | TDS deposits against agent-work deductions; `GET /register?from&to` is the per-return register (deductions joined to the agent master, plus the challans covering the period) |
| `agentProfiles.ts`      | `/api/agent-profiles`       | Agent master: PAN, deductee type, TDS section, matched to job cards by name (trimmed, case-insensitive) |
| `followups.ts`          | `/api/followups`            | Per-customer follow-up dates and notes   |
| `monthLocks.ts`         | `/api/admin/month-locks`    | Lock/unlock accounting months            |
| `logs.ts`               | `/api/logs`                 | Activity log read access                 |
| `admin.ts`              | `/api/admin`                | Admin operations (import, seeding, etc.) |
| `backups.ts`            | `/api/admin/backups`        | JSON backups of every table except `users`; restore needs a typed `reason`, first saves a `pre-restore:<user>` snapshot and returns its file name; `BACKUP_COPY_DIRECTORY` mirrors each backup elsewhere |
| `recentlyDeleted.ts`    | `/api/recently-deleted`     | Deleted jobs/payments/expenses (30 days) restored from the activity-log `before` snapshot, same id; refused for a locked month, a taken bill/DC number or a missing customer |
| `health.ts`             | `/api/health`               | Health check — no auth                   |
| `docs.ts`               | `/api/docs`                 | Swagger UI — no auth                     |

---

## Database models (Prisma)

```
User               id, name, email (unique), role, passwordHash, isActive
Customer           id, name, shortCode, type (enum), hasCommission, requiresDc,
                   hasBillNo, advanceBalance, openingBalance, invoiceGroup,
                   notes, isActive
WorkType           id, category, name, shortCode, defaultUnit, defaultRate, isActive
Job                id, customerId (FK), workTypeName, quantity, amount,
                   commissionAmount, commissionWorkerId (FK → CommissionWorker, restrict),
                   date, paymentStatus, paymentMode, paidAmount, workMode,
                   isSpotWork, jobCardId, billNo, dcNo, vehicleNo,
                   agentName, agentCommissionAmount, agentTdsAmount
Payment            id, customerId (FK), amount, date, paymentMode,
                   breakdown (JSON), referenceNumber,
                   paymentForMonth, paymentForDate, paymentForFromDate, isAdvance
CommissionWorker   id, customerId (FK), name, shareType, shareValue, isActive, isAgent
CommissionPayment  id, workerId, workerName, customerId, jobIds (JSON), amount, date,
                   paymentType ('worker'|'agent'), agentName
TdsRemittance      id, amount, date, periodFrom, periodTo, challanNumber, bsrCode, challanSerialNo, notes
AgentProfile       id, name (unique), pan, deducteeType, tdsSection, notes
Expense            id, category, description, amount, date,
                   isRecurring, recurringDay, notes
ActivityLog        id, actorUserId (FK), entityType, entityId, action, message,
                   before (JSON), after (JSON), metadata (JSON), createdAt
CustomerFollowUp   customerId (PK), nextFollowUpDate, notes, createdAt, updatedAt
MonthLock          monthKey (string PK), notes, lockedByUserId, lockedByName
SystemSetting      key (string PK), value (JSON), createdAt, updatedAt
JobCardPhoto       jobCardId (string PK), mimeType, data (bytes), createdAt
```

**Money reaches the frontend as `number`.** `Prisma.Decimal#toJSON` returns a string and
`JSON.stringify` calls it before any `json replacer` runs, so `backend/src/lib/decimalJson.ts`
overrides `toJSON` once (imported by `db/prisma.ts`) to return `toNumber()`. That covers
responses, the Redis cache, backups and activity-log snapshots. Older builds sent strings
(`{"amount":"1250.5"}`), and `0 + "1250.50"` concatenates, so frontend code that adds up money
should still coerce with `Number(value) || 0` — never `typeof value === 'number'`, and never
arithmetic on the raw field. Test fixtures should use string amounts to keep that honest.

---

## Auth flow

- Login posts to `POST /api/auth/login` → sets `slw_session` HTTP-only cookie (JWT, 12 h default)
- `requireAuth` middleware in `backend/src/middleware/auth.ts` verifies the cookie on every protected
  route, then re-checks the user row (cached 60 s): an inactive user, or a token issued before
  `User.tokenVersion` was bumped, is rejected. `POST /api/auth/logout-all` bumps it.
- The audit actor is always the authenticated account's `User.name`. The login form's "display name"
  is kept as a separate `operator` claim and written to the activity log's `metadata.operator`.
- `ADMIN_API_KEY` alone (no user row) logs in only if `AUTH_ALLOW_LEGACY_API_KEY_LOGIN=true`, or while
  the database has no active admin at all (bootstrap). A user whose hash is still the legacy
  placeholder can sign in once with the key to get a real hash.
- In production the server refuses to start with an example `AUTH_SESSION_SECRET` / `ADMIN_API_KEY`.
- Frontend detects 401 responses in `src/lib/apiClient.ts` and redirects to login
- Session timeout is also enforced client-side in `src/App.tsx` (12-hour inactivity default)
- Only one role exists: `admin`

---

## Key architectural rules

### Frontend

1. **Screens own page logic.** Put layout, state orchestration, and data fetching calls in `src/screens/`. Keep components in `src/components/` display-focused and prop-driven.
2. **All server state goes through React Query hooks.** Custom hooks live in `src/hooks/`. Do not call `apiClient` directly from screens; go through a hook.
3. **Global data cache is in `dataStore`.** `src/stores/dataStore.ts` holds fetched lists (jobs, customers, payments, etc.). React Query hooks populate it. Do not duplicate data in component state.
4. **UI-only state goes in `uiStore`.** Sidebar open/close, mobile drawer, modal open flags live in `src/stores/uiStore.ts`.
5. **Use path alias `@/`** — maps to `src/`. Import as `@/lib/dateUtils`, not `../../lib/dateUtils`.
6. **Router is hash-based.** All `<Link>` and `useNavigate` calls use hash paths. Routes are lazy-loaded with React.lazy in `src/main.tsx`.
7. **Error boundaries per screen.** Each lazy-loaded screen is wrapped in `ScreenErrorBoundary`. Do not remove these.

### Backend

1. **Route handlers are thin.** Parse request → validate with Zod → call service → return response. No business logic in route files.
2. **Business logic lives in `backend/src/services/`.** Services do not import `req`/`res`.
3. **All DB access is in services via Prisma.** Routes never import `prisma`. A route file is only
   Zod parsing, a service call and the response. Write new Zod schemas in `domain/`.
4. **Wrap all async route handlers with `asyncHandler`.** Never use try/catch in route files; let `asyncHandler` forward errors.
5. **Throw `HttpError(status, message)` for expected errors.** The global error handler in `errorHandler.ts` formats these into JSON responses.
6. **Validate all request bodies with Zod** before passing to services.
7. **Log mutating operations with `activityLogService`.** Pass `before` and `after` snapshots for UPDATE and DELETE operations.
8. **Use `getActorFromRequest(req)` to get user context** when calling `activityLogService`.

---

## Commission model (important domain knowledge)

- Each `Job` may have a `commissionWorkerId` field pointing to a `CommissionWorker`.
- Commission workers are assigned **manually per job** — there is no automatic assignment.
- The assigned worker receives **100% of that job's commission amount**.
- `CommissionPayment` records actual payouts made to workers.
- `hasCommission` on `Customer` controls whether jobs for that customer generate commission.

---

## Payments and balances (important domain knowledge)

Money reaches a job through two independent records, and they **add up**:

1. **Payment vouchers** (`Payment` rows) — recorded on the Payments/Settlement screens.
2. **Card settlements** (`Job.paidAmount`) — entered directly on the job card.

Recording a voucher does **not** write `Job.paidAmount`. That means the raw column holds
card settlements only, and reading it directly makes voucher payments look unpaid.

- **Displaying paid / pending / payment status?** Read jobs via `useResolvedJobs()`
  (or `resolveJobPayments(jobs, payments)` outside React). This allocates vouchers onto
  jobs within each payment's scope.
- **Writing `paidAmount`?** Use the raw `useDataStore().jobs`. Writing a resolved value
  back re-records money that a voucher already covers.
- **Passing `jobs` *and* `payments` into a helper that reconciles them itself**
  (`calculateCustomerBalance`, `calculateCustomerBalanceAmounts`,
  `calculateVoucherAwareJobOutstanding`, `buildCollectionEvents`)? Pass **raw** jobs —
  these add both sources internally, so resolved jobs would double-count.

Never reconcile the two sources with `max()`. It looks like it prevents double-counting,
but it silently discards the smaller source. See `PAYMENT_SYSTEM_FIX.md` for the incident.

### One ledger: `buildCollectionRecords`

`buildCollectionRecords(jobs, payments)` in `customerBalanceUtils.ts` is the **only** place
the two sources are reconciled. It returns one record per settled piece of money, tied to
the job it cleared. Everything else — balances, ageing, collections, mode splits, monthly
figures — derives from it. Do not write a new way to total up collections; derive it here.

Each record carries **two dates**, and picking the wrong one is the single easiest way to
reintroduce a divergence:

| Field | Meaning | Use when |
|-------|---------|----------|
| `creditDate` | date of the work the money settles | the figure sits next to **revenue** — outstanding, balances, ageing, collection rate, invoices |
| `receivedDate` | day the cash physically arrived | **cash-flow** reporting only |

`outstanding = revenue - received` is only coherent when both sides are measured over the
same work. Filing collections by `receivedDate` beside revenue by job date is what let a
voucher scoped to May report June as 167% collected with nothing outstanding.

`buildCollectionEvents(jobs, payments, range, basis)` in `financeUtils.ts` is the reporting
wrapper; `basis` defaults to `'credit'` and should stay that way unless you are genuinely
reporting cash movement.

### Advances

- An advance is a dated `Payment` with `isAdvance = true` and no work period ("Advance" in Record
  Payment). It clears older dues first; the rest settles later job cards, oldest first, after every
  other voucher has been applied.
- That later money keeps `creditDate` = the day the advance was paid (`fromAdvance` on the record).
  Never move it to the later job's date: that would change balances of months already reported.
- `getUnusedAdvances(jobs, payments)` is what is still unused. An unscoped payment **without** the
  flag never reaches later cards.
- `Customer.advanceBalance` is retired: the API refuses a new value. Calculations still read it so an
  old backup restores correctly.

### Other invariants

- **Bill the customer with `getJobFinalBillValue`.** `getJobNetValue + commission` is the
  *P&L split*, not the receivable — on agent work SLW bills the full job amount but keeps
  only the commission, so the two differ by an order of magnitude.
- **Do not floor balances at zero.** A customer who has overpaid is in credit, and flooring
  hides it and breaks period-to-period carry-forward.
- **Pass `advanceBalance`** to `calculateCustomerBalance` alongside `openingBalance`.
  Omitting either makes one screen disagree with the next.
- **Read the payment mode off the collection record**, never off `job.paymentMode` — that
  column describes how a *card* was settled, not how a voucher arrived.

## TDS on agent work (important domain knowledge)

On agent work SLW bills the customer the full job amount, pays the agent
`amount − agentCommissionAmount − agentTdsAmount`, and keeps both the commission and the
TDS. The commission is income. **The TDS is not** — it is cash held on behalf of the
government, and it sits in the bank looking exactly like profit until it is deposited.

- `Job.agentTdsAmount` records the **deduction**.
- `TdsRemittance` records the **deposit** that discharges it.
- `calculateTdsPosition()` in `src/lib/tdsUtils.ts` is `withheld − remitted`. Both sides are
  required: with only the deduction the liability grows forever and never clears.
- Remittances are matched on their **deposit date**, not the period they cover — the cash
  leaves the business when it is paid.
- `getUnremittedTdsMonths()` applies deposits oldest-month-first and flags anything past the
  statutory deadline (the 7th of the month after deduction).

**TDS register** (`tdsRegisterService.ts`, `src/lib/tdsRegisterUtils.ts`, `TdsRegisterPanel`): one line
per agent-work deduction with the agent's PAN and section, plus the challans for the period. The amount
credited to the agent is `amount − agentCommissionAmount`. Challans belong to the return their
*deduction period* falls in (March deducted, April deposited → January–March return), unlike the
cash position above, which uses the deposit date. It is deliberately not a form layout: the quarterly
non-salary return is Form 26Q up to FY 2025-26 and **Form 140 from 1 April 2026**, due 31 Jul / 31 Oct /
31 Jan / 31 May. SLW exports CSV for the CA; it files nothing. The TDS section is a CA decision and has
no default.

Never treat TDS as income. `getJobNetValue` and `calculateRevenueMetrics.grossProfit`
both exclude it, and `RevenueMetrics.agentTds` exists so the P&L still foots.

---

## RMP bill numbers and DC scanning (important domain knowledge)

- **Bill numbers for Ramani Motors (RMP) are generated by SLW**, per handler group, in
  `backend/src/services/rmpBillNoService.ts`: Raja 2xxx → 4xxx → 6xxx; Bhai and Boopathy share
  one counter 3xxx → 5xxx → 7xxx. A new series starts at x001.
- **RMP has its own bill book.** Bill-number uniqueness is checked only among RMP jobs, so
  another client (e.g. NM) may reuse an RMP number. Other clients still share one book.
- **The RMP handler is the card's commission worker** on SLW Work flow (`workerMatchesRmpHandler`).
- **DC scanning** (`rmpBillScanService.ts`) only *fills the form*; the user reviews and saves.
  It never fills amounts or commission. With `ANTHROPIC_API_KEY` set it sends the slip to Claude
  (handler suggested from DC-pad and signature hints in `RMP_HANDLER_HINTS`). Without a key, or
  when Claude fails, it falls back to the offline reader (`rmpDcOcrService.ts`, tesseract.js with
  bundled language data), which reads only the printed DC number.
- **One DC number per date:** RMP may reuse a DC number on a different date, never on the same
  date (`rmpDcService.ts`). Checked on create, and on update only when the DC no/date changes.
- **Job date may be earlier than the DC date, never later** (checked on new RMP cards).
- DC photos are stored for RMP job cards only (`JobCardPhoto`), and removed when the last job of the
  card is deleted. A photo is kept even when reading it fails, and can be added or replaced later from
  the job card details window (refused for a locked month).
- **A handler is required on every new RMP card**, agent work included (`assertRmpHandlerPresent`).
- Vehicle numbers are stored without spaces (`TN39CD2866`); search with `vehicleNoMatches`.
- When editing, send cleared DC fields as `null` (`buildDcUpdateFields`). `undefined` drops out of the
  JSON body and the old value stays.

## Live and practice copies

- The live books are the production stack (`npm run prod:up`, database `slw_prod`), opened at
  `https://localhost` or the PC's LAN address. `npm run dev` uses `slw_local`, a practice copy, and
  shows a strip saying so.
- If the first load cannot reach the server, saving is refused (`savesLocally`) and a Retry banner is
  shown. A local save used to report success and was wiped by the next load.
- `scripts/set-password-prod.ps1` changes the live login password and signs out every device; the app
  itself has no password screen.
- A backup of an empty database never expires older backups. A day missed because the PC was off is
  made up at the next start (`runMissedBackup`).

## Month locking

- `MonthLock` records lock a specific `monthKey` (e.g. `"2024-03"`) from further edits.
- The backend enforces locks on jobs, payments, expenses, **commission payouts and TDS deposits**
  (by their own date, old and new), and on edits to a customer's `openingBalance` / `advanceBalance`
  when that customer has jobs or payments in a locked month (those two figures rewrite every
  historical balance). Bulk deletes are blocked while any locked-month rows exist.
- The admin override (`POST /api/admin/month-locks/override`, up to 240 min, `reason` required) lifts
  locks for every user while it is on. Pass `monthKeys` to lift only those months; omit it to lift all.
  A bulk delete or customer balance edit needs the override to cover every locked month it would touch.
- The `monthLocks.ts` route handles lock/unlock operations.

## Job rules enforced by the server (`domain/jobRules.ts`, `services/jobService.ts`)

- Agent work (`jobFlowType = 'agent_work'`): `commissionAmount` is forced to 0, and a card's agent
  commission + TDS cannot exceed the card's amount (checked on create/bulk; edits save a card line by
  line, so the cap is not re-checked on update).
- A card settlement (`paidAmount`) cannot exceed `amount + commissionAmount` when it is being set;
  `paymentStatus` is derived from it. A bill can still be lowered under an existing settlement.
- A commission worker must exist and belong to the job's customer (checked when set or changed).
- RMP: a handler is required, and the job date may not be later than the DC date (create/bulk). Bill-no and DC-no uniqueness is
  checked and written under one Postgres advisory lock, so simultaneous saves cannot both pass.

## Payment rules enforced by the server (`domain/paymentRules.ts`)

- A voucher is scoped to a month (`YYYY-MM`) **or** one day **or** a from–to range, never a mix.
  Setting one kind through `PUT` clears the others.
- A `breakdown`, when given, must add up to `amount`. The customer must exist.

---

## Code conventions

### TypeScript

- Strict mode is on for both frontend and backend.
- Do not use `any` — use `unknown` with a type guard if necessary.
- Backend target is ES2022 (CommonJS); frontend target is ES2020 (ESNext modules).

### Zod usage

- Frontend: validate form inputs before submission.
- Backend: validate every `req.body` and `req.query` in route handlers before passing to services.
- Build update schemas with `toUpdateSchema` (`domain/partialUpdate.ts`), never `.partial()`: Zod 4
  fills defaults into partial updates, which would reset fields the request did not mention.
- Reuse domain Zod schemas from `backend/src/domain/` when the same shape is needed in multiple routes.

### Prisma

- All Prisma queries go in service functions, not routes.
- Monetary fields use `Prisma.Decimal` in the schema. They reach the frontend as **strings** (see Database Models above) — coerce with `Number(...)` before any arithmetic or comparison.
- Use `prisma.$transaction` for operations that must be atomic.

### Naming

| Thing                | Convention                                    |
|----------------------|-----------------------------------------------|
| React components     | PascalCase files and function names           |
| Hooks                | `use` prefix, camelCase                       |
| Utilities (lib/)     | camelCase, named exports                      |
| Route files          | camelCase matching the resource name          |
| Service functions    | verb + noun: `createJob`, `updateCustomer`    |
| Zod schemas          | `<Entity>Schema`, e.g. `CreateJobSchema`      |
| Prisma models        | PascalCase as defined in schema               |

### CSS

- Component-specific styles use co-located `.css` files (e.g. `RecordsScreen.css`).
- Global styles are in `src/styles/`.
- No CSS-in-JS. No Tailwind.

---

## Commands reference

### From repo root

```sh
npm run dev                        # Vite dev server (port 5173, proxies /api → 3001)
npm run dev:backend                # Express in tsx watch mode (port 3001), restarts on change
npm run build                      # Vite production build → dist/
npm run build:backend              # tsc backend → backend/dist/
npm run validate                   # type-check + build (frontend + backend)
npm run test                       # Vitest, frontend only (no database needed)
npm run test:backend               # Vitest, backend — needs Postgres (see Testing conventions)
npm run test:all                   # both
npm run test:coverage              # Vitest with coverage
npm run lint:check                 # ESLint across frontend + backend
npm run type-check                 # frontend tsc --noEmit
npm run type-check:backend         # backend tsc --noEmit
```

### Database / Docker

```sh
npm run db:up                      # start PostgreSQL 16 + Adminer (Docker Compose)
npm run db:down                    # stop database containers
npm run prod:up                    # start production Docker stack  (backend runs `prisma migrate deploy` on start)
npm run prod:down                  # stop production stack
npm run db:backup                  # manual PostgreSQL backup (PowerShell)
npm run db:restore                 # restore from backup (PowerShell)
```

### Backend / Prisma

```sh
npm --prefix backend run prisma:generate          # regenerate Prisma client after schema change
npm --prefix backend run prisma:migrate -- --name <name>   # create + apply new migration
npm --prefix backend run prisma:push              # push schema without migration file (dev only)
npm --prefix backend run prisma:studio            # open Prisma Studio
npm --prefix backend run db:seed                  # seed database with initial data
```

---

## Environment variables

### Frontend (`.env` / `.env.local`)

```
VITE_API_BASE_URL=http://localhost:3000
VITE_API_TIMEOUT=30000
VITE_ENABLE_BACKEND_SYNC=true
VITE_ENABLE_REPORTS=true
VITE_CURRENCY_SYMBOL=INR
VITE_APP_TIMEZONE=Asia/Kolkata
VITE_SENTRY_DSN=                   # optional
```

### Backend (`backend/.env`)

```
NODE_ENV=development
PORT=3001
DATABASE_URL=postgresql://slw_admin:slw_dev_password@localhost:5432/slw_local
CORS_ORIGIN=http://localhost:5173
ADMIN_API_KEY=slw-local-admin-key
AUTH_SESSION_SECRET=change-this-in-production
AUTH_SESSION_HOURS=12
AUTH_DEFAULT_ADMIN_EMAIL=local-admin@slw.local
AUTH_ALLOW_LEGACY_API_KEY_LOGIN=false   # default; true lets ADMIN_API_KEY log in with no user account
BACKUP_DIRECTORY=../backups
BACKUP_SCHEDULE_HOURS=24            # on/off only: >0 = one backup a day at BACKUP_SCHEDULE_TIME, 0 = off
BACKUP_RETENTION_DAYS=30
BACKUP_COPY_DIRECTORY=              # optional: also copy every backup here (other disk, synced folder, NAS)
SENTRY_DSN=                        # optional
ANTHROPIC_API_KEY=                 # optional — enables RMP DC scanning
```

---

## Testing conventions

- Framework: **Vitest** for both frontend and backend.
- Backend route tests use **Supertest** against the Express app.
- Unit test pure functions (utils, services) in isolation.
- Integration test API routes with Supertest — avoid mocking Prisma if you can test with a real DB.
- Test files live next to the file they test: `jobUtils.test.ts` alongside `jobUtils.ts`.
- Do not assert implementation details. Assert observable behaviour and return values.
- Backend DB-backed tests write to whatever `DATABASE_URL` points at. Point them at a scratch
  database (name containing `test`, e.g. `createdb slw_test`, then `npm --prefix backend run
  prisma:deploy` and `db:seed` with that URL). Suites that wipe tables (backup restore, bulk payment
  delete) only run when the database name contains `test`. CI provides one.
- On Windows run backend Vitest from an uppercase `C:\...` path; a lowercase drive letter fails every suite.
- Use string amounts in fixtures that mimic API data.

---

## Adding a new feature — checklist

### Backend route

1. Create/update Zod schema in `backend/src/domain/` or inline in the route file.
2. Add thin route handler in `backend/src/routes/<resource>.ts` using `asyncHandler`.
3. Add business logic in `backend/src/services/<resource>Service.ts`.
4. Log mutations with `activityLogService` (before + after).
5. Register the router in `backend/src/app.ts` if it's a new route file.
6. Run `npm run type-check:backend`.

### Frontend screen or component

1. Add the screen file under `src/screens/<feature>/`.
2. Add a React Query hook in `src/hooks/use<Resource>Query.ts` that calls `apiClient`.
3. Wire server data into `dataStore` if it needs to be globally accessible.
4. Register the lazy route in `src/main.tsx`.
5. Add a nav link in `src/components/layout/Sidebar.tsx` (and `MobileNav.tsx` if needed).
6. Run `npm run type-check`.

### Database model change

1. Edit `backend/prisma/schema.prisma`.
2. Run `npm --prefix backend run prisma:migrate -- --name <descriptive-name>`.
3. Run `npm --prefix backend run prisma:generate`.
4. Update any affected service functions and Zod schemas.

---

## What Claude / AI agents must NOT do

- Ship code without human review.
- Make security or deployment decisions autonomously.
- Read, log, or echo real customer names, job amounts, or PII from `.env` or the database.
- Introduce `any` types to work around TypeScript errors.
- Call `prisma` from route files — always go through a service.
- Skip `asyncHandler` on route handlers.
- Skip Zod validation on any `req.body` that goes into a service.
- Add features, abstractions, or error handling beyond what the task requires.
- Add code comments that describe *what* the code does — only comment the *why* when it is non-obvious.

---

## Quick-reference: key files

| Path | Purpose |
|------|---------|
| `src/App.tsx` | Root layout, session timeout, global modals |
| `src/main.tsx` | Hash router, lazy routes, error boundaries, Query provider |
| `src/stores/dataStore.ts` | Global Zustand data cache (35 KB) |
| `src/stores/uiStore.ts` | UI-only Zustand state |
| `src/lib/apiClient.ts` | Fetch wrapper with auth, timeout, 401 redirect |
| `src/lib/financeUtils.ts` | Financial calculations |
| `src/lib/jobUtils.ts` | Job-related helpers |
| `src/lib/dateUtils.ts` | Date formatting and manipulation |
| `src/lib/exportUtils.ts` | Excel + PDF export helpers |
| `backend/src/index.ts` | Server entry, port fallback, graceful shutdown |
| `backend/src/app.ts` | Express app config, middleware, route registration |
| `backend/src/middleware/auth.ts` | JWT cookie validation |
| `backend/src/services/authService.ts` | Token generation/verification |
| `backend/src/services/activityLogService.ts` | Audit log writes |
| `backend/src/services/backupService.ts` | Scheduled PostgreSQL backups |
| `backend/prisma/schema.prisma` | Single source of truth for DB schema |

---

*Keep this file updated whenever SLW adds new screens, routes, models, libraries, or architectural decisions.*
