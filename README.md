# SpiderForms

SpiderForms is a campus digital forms and multi-stage approval workflow platform built with FastAPI, PostgreSQL 18, React 19, and TypeScript. Offices build custom dynamic forms and visual approval DAGs, students submit encrypted forms and track reviews in real time, and administrators govern offices, user accounts, and system-wide audits.

## Role Matrix

| Role | Signup / Provisioning | Core Capabilities |
| :--- | :--- | :--- |
| **`ADMIN`** | Seeded at startup via `SEED_ADMIN_*` | Manage offices and departments, inspect and toggle user statuses, reset non-admin passwords, monitor operational analytics, inspect all forms/applications, and close or reopen published forms |
| **`OFFICE`** | Provisioned atomically with an office by `ADMIN` | Build dynamic form schemas (`text`, `textarea`, `number`, `select`, `checkbox`, `date`, `file`) with department/year targeting, design and publish conditional approval DAGs, review FIFO inbox queues (`APPROVE`, `REJECT`, `REQUEST_CORRECTION`), and browse office applications |
| **`STUDENT`** | Self-service signup with roll number & department | Browse eligible open forms, submit dynamic forms with encrypted attachments, track approval stages and audit history, download uploaded documents, and fix & resubmit applications marked `CORRECTION_REQUIRED` |

## Tech Stack

- **Backend**: Python 3.14, FastAPI, SQLAlchemy 2.0, PostgreSQL 18 (`psycopg`), Alembic (`0001`–`0004`), Pydantic Settings, PyJWT (`HS256`), `pwdlib[argon2]`, `cryptography` (AES-256-GCM), `python-magic` (`libmagic1`), `uv`, `pytest`, `ruff`
- **Frontend**: React 19, TypeScript 5.9, Vite 8 (Rolldown), Tailwind CSS v4, shadcn/Radix UI, React Router, TanStack Query, React Hook Form + Zod, `@xyflow/react` (DAG editor), Recharts, `openapi-typescript` + `openapi-fetch`, Vitest + Testing Library
- **Infrastructure**: Multi-stage Docker images, Nginx 1.27 reverse proxy (`/api/` and `/health` proxied to `backend:8000`), Docker Compose, GitHub Actions CI

## Repository Layout

```text
spiderforms/
├── backend/
│   ├── alembic/                 # Database migrations (0001..0004)
│   ├── app/
│   │   ├── routers/             # auth, admin, forms, applications routers
│   │   ├── auth.py              # Argon2id hashing, HS256 JWT + token_version checks
│   │   ├── config.py            # Environment settings & storage readiness helpers
│   │   ├── crypto.py            # libmagic MIME validation & AES-256-GCM encryption
│   │   ├── dag.py               # Cycle/reachability validation & conditional routing
│   │   ├── models.py            # SQLAlchemy 2.0 ORM models
│   │   ├── schemas.py           # Pydantic v2 request/response schemas
│   │   └── main.py              # FastAPI app, lifespan checks, CORS, /health
│   ├── tests/                   # Pytest suite against real PostgreSQL
│   ├── Dockerfile
│   ├── pyproject.toml
│   └── uv.lock
├── frontend/
│   ├── src/
│   │   ├── api/                 # OpenAPI-generated schema.d.ts & typed API clients
│   │   ├── auth/                # AuthContext, token handling, route guards
│   │   ├── components/          # UI primitives, AppShell, ErrorBoundary, dialogs
│   │   ├── pages/               # Login/Signup, Admin, Office, and Student portals
│   │   └── routes/              # Lazy-loaded role-guarded application routes
│   ├── Dockerfile
│   ├── nginx.conf               # Reverse proxy, security headers, caching, gzip
│   ├── package.json
│   └── vite.config.ts           # Vite 8 build + entry vendor code splitting
├── docs/
│   └── openapi.json             # Canonical FastAPI OpenAPI specification
├── .github/workflows/ci.yml     # Backend & frontend CI pipelines
├── docker-compose.yml           # Full-stack db + backend + frontend orchestration
└── .env.example                 # Environment variable template
```

## Security & Workflow Architecture

- **Stateless JWT Revocation**: Passwords use Argon2id (`pwdlib[argon2]`), and login performs constant-time verification via a cached dummy hash so non-existent or inactive accounts do not leak via timing. Startup enforces a minimum 32-byte `JWT_SECRET` for `HS256`. Every token carries a `tv` (`token_version`) claim checked against `users.token_version`, immediately invalidating prior tokens on password change, `POST /api/auth/logout-all`, admin password reset, or user/office deactivation.
- **Envelope Encryption & Upload Hardening**: Uploaded files are validated in memory using `libmagic` (`application/pdf`, `image/png`, `image/jpeg`, max 5 MB per file) before any write. Each file receives a unique random 256-bit DEK wrapped by the base64 256-bit `MASTER_KEK` via AES-256-GCM and is saved as a UUID `.enc` object. Downloads return decrypted bytes with `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, and RFC 5987 sanitized `Content-Disposition`.
- **Conditional DAG Routing**: `backend/app/dag.py` validates workflows for a single `START` and `END`, zero cycles, full start-to-end reachability, and one unconditional fallback edge per non-terminal node. Priority-ordered conditions (`==`, `!=`, `>`, `>=`, `<`, `<=`, `in`, `not_in`) evaluate form answers alongside student department and academic year metadata.
- **Contract-First API Types**: CI enforces byte-for-byte parity between `app.openapi()`, `docs/openapi.json`, and `frontend/src/api/schema.d.ts`.

## Quick Start

### Option A: Full-Stack Docker Compose

1. Create `.env` from the example template:

   ```bash
   cp .env.example .env
   ```

2. Generate strong secrets for `JWT_SECRET` (at least 32 bytes) and `MASTER_KEK` (base64-encoded 32 bytes):

   ```bash
   python3 -c 'import secrets; print(secrets.token_hex(32))'
   python3 -c 'import os, base64; print(base64.urlsafe_b64encode(os.urandom(32)).decode())'
   ```

   Update `.env` with your generated `JWT_SECRET`, `MASTER_KEK`, `POSTGRES_PASSWORD`, `SEED_ADMIN_EMAIL`, and `SEED_ADMIN_PASSWORD`. Notice `CORS_ORIGINS` uses JSON-array syntax if overridden (for example, `# CORS_ORIGINS=["http://localhost:5173","http://localhost:8080"]`).

3. Build and start PostgreSQL, the FastAPI backend (which automatically runs `alembic upgrade head` on boot), and the Nginx frontend:

   ```bash
   docker compose up --build
   ```

4. Access the application at `http://localhost:8080` (health probe: `http://localhost:8080/health`, direct backend port: `http://localhost:8000`).

### Option B: Local Development

**Prerequisites:** Docker (for PostgreSQL), Python 3.14 + `uv`, system `libmagic1`, and Node.js 24+.

1. Start PostgreSQL and configure root `.env` (`cp .env.example .env` with valid `JWT_SECRET`, `MASTER_KEK`, and `SEED_ADMIN_*` credentials):

   ```bash
   docker compose up -d db
   ```

2. Start the backend from `backend/`:

   ```bash
   cd backend
   uv sync --locked
   uv run alembic upgrade head
   uv run fastapi dev
   ```

3. Start the frontend from `frontend/`:

   ```bash
   cd frontend
   cp .env.example .env
   npm ci
   npm run dev
   ```

   Open `http://localhost:5173` (pointing at the local API on `http://localhost:8000`).

## Verification & CI Commands

### Backend (`backend/`)

```bash
cd backend
uv run --no-sync ruff check app tests
uv run --no-sync alembic upgrade head && uv run --no-sync alembic check
uv run --no-sync pytest -v
```

### Frontend (`frontend/`)

```bash
cd frontend
npm run typecheck
npm run lint
npm run test
npm run build
```

When backend schemas or endpoints change, regenerate `frontend/src/api/schema.d.ts` from `docs/openapi.json` via `npm run gen:api`.
