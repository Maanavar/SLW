# SLW Backend (Local First)

Production-style local backend for Siva Lathe Works using:

- Express + TypeScript
- Prisma ORM
- PostgreSQL (Docker)

## 1) Prerequisites

- Node.js 20+
- Docker Desktop (for local PostgreSQL)

## 2) Start local database

From repository root:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres adminer
```

Adminer UI: `http://localhost:8081`

## 3) Configure backend env

```bash
cd backend
cp .env.example .env
```

Authentication now uses a hashed admin user password stored in PostgreSQL.
Set `ADMIN_API_KEY` in `.env` before seeding; the seed script hashes it and stores it for the default admin user.

## 4) Install and initialize

```bash
npm install
npm run prisma:generate
npm run prisma:migrate -- --name init
npm run db:seed
```

## 5) Run API

```bash
npm run dev
```

API base URL: `http://localhost:3000/api`

## Main endpoints

- `GET /api/health`
- `GET /api/health/db`
- `GET|POST|PUT|DELETE /api/customers`
- `GET|POST|PUT|DELETE /api/work-types`
- `GET|POST|PUT|DELETE /api/jobs`
- `POST /api/jobs/bulk`
- `DELETE /api/jobs?all=true`
- `GET|POST|PUT|DELETE /api/payments`
- `DELETE /api/payments?all=true`
- `GET|POST|PUT|DELETE /api/expenses`
- `DELETE /api/expenses?all=true`
- `GET /api/logs`
- `POST /api/admin/purge`
- `POST /api/admin/import-legacy`

## Authentication model

- Login endpoint: `POST /api/auth/login`
- Session transport: secure `httpOnly` cookie (`slw_session`)
- Frontend does not need to store bearer tokens in localStorage
- Default admin email is controlled by `AUTH_DEFAULT_ADMIN_EMAIL`
- The audit log records the authenticated account's name; the login form's display name is stored separately as `metadata.operator`
- `ADMIN_API_KEY` is an account password, not a login of its own: the keyless fallback is **off** unless `AUTH_ALLOW_LEGACY_API_KEY_LOGIN=true` (it is still accepted to bootstrap a database that has no admin account)
- Sessions are re-checked against the user row (inactive users are rejected within ~60 s); `POST /api/auth/logout-all` ends every session issued earlier
- In production the server refuses to start with an example `AUTH_SESSION_SECRET` / `ADMIN_API_KEY`

## Admin purge safety

`POST /api/admin/purge` requires:

- Authenticated admin session (`POST /api/auth/login`)
- Body `confirmText` exactly: `DELETE ALL DATA`

This is designed to avoid accidental data wipe.

## Legacy localStorage import

Use `POST /api/admin/import-legacy` to migrate your current frontend data into PostgreSQL.

Requirements:

- Authenticated admin session (`POST /api/auth/login`)
- Body contains arrays: `customers`, `workTypes`, `jobs`, `payments`, `expenses`
- Use `overwrite: true` to replace existing DB data

This endpoint preserves explicit IDs and realigns PostgreSQL sequences, so new inserts continue safely.
