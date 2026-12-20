# SpiderForms

SpiderForms is a campus digital forms and multi-stage conditional approval workflow platform built with FastAPI, PostgreSQL 18, React 19, and TypeScript. Administrative and academic offices build custom dynamic forms and visual approval DAGs, students submit encrypted forms and track reviews in real time, and administrators govern offices, users, audit trails, and analytics.

## Live Demo

**URL:** https://172.198.58.107.sslip.io

> **Public Sandbox Notice:** This instance runs on seeded fake data and resets periodically. Do **not** upload real personal documents or sensitive PDFs.

All demo accounts below use the password **`DemoUser@123`**. Students can sign in with either their roll number or email.

### Offices (multi-stage & `STUDENT_DEPARTMENT` routing)
| Office | Email |
| :--- | :--- |
| CSE Department | `cse@spiderforms.edu` |
| ICE Department | `ice@spiderforms.edu` |
| Civil Department | `civil@spiderforms.edu` |
| Hostel Office | `hostel@spiderforms.edu` |
| Scholarship Office | `scholarship@spiderforms.edu` |
| Academic Office | `academic@spiderforms.edu` |

### Students
| Roll Number | Email | Department / Year |
| :--- | :--- | :--- |
| `106125001` | `aarav.cse1@spiderforms.edu` | CSE (Year 1) |
| `110125002` | `diya.ice1@spiderforms.edu` | ICE (Year 1) |
| `103124003` | `rohan.civil2@spiderforms.edu` | Civil (Year 2) |
| `106123004` | `ananya.cse3@spiderforms.edu` | CSE (Year 3) |
| `110122005` | `vikram.ice4@spiderforms.edu` | ICE (Year 4) |
| `106125006` | `sneha.cse1@spiderforms.edu` | CSE (Year 1) |

## Role Matrix

| Role | Provisioning | Core Capabilities |
| :--- | :--- | :--- |
| **`ADMIN`** | Seeded cleanly at startup via `SEED_ADMIN_*` | Create/activate/deactivate/safely remove offices, filter & manage users (`token_version` revocation), reset non-admin passwords, monitor Level 2 operational KPIs & trends, inspect all forms/applications, and close or reopen published forms |
| **`OFFICE`** | Created atomically alongside an `Office` by `ADMIN` | Build dynamic schemas (`text`, `textarea`, `number`, `select`, `checkbox`, `date`, `file`) with department/year targeting, design and publish conditional approval DAGs (`OFFICE` + `STUDENT_DEPARTMENT` + `AND`/`OR` rules), process FIFO inbox queues (`APPROVE`, `REJECT`, `REQUEST_CORRECTION`), view office archives, and preview/download decrypted files |
| **`STUDENT`** | Self-service signup (`POST /api/auth/signup/student`) | Browse eligible open forms, submit applications with AES-256-GCM encrypted uploads, track review stages and audit history, download personal attachments, and fix & resubmit applications marked `CORRECTION_REQUIRED` |

## Tech Stack

- **Backend**: Python 3.14, FastAPI, SQLAlchemy 2.0, PostgreSQL 18 (`psycopg`), Alembic (`0001`–`0005`), Pydantic v2 & Pydantic Settings, PyJWT (`HS256`), `pwdlib[argon2]`, `cryptography` (AES-256-GCM), `python-magic` (`libmagic1`), `uv`, `pytest`, `ruff`
- **Frontend**: React 19, TypeScript 5.9, Vite 8 (Rolldown vendor splitting), Tailwind CSS v4, shadcn/Radix UI, React Router, TanStack Query, React Hook Form + Zod, `@xyflow/react` (visual DAG editor), Recharts, `openapi-typescript` + `openapi-fetch`, Vitest + React Testing Library
- **Infrastructure**: Multi-stage Docker images, Nginx 1.27 reverse proxy, Docker Compose, GitHub Actions CI

## Repository Layout

```text
spiderforms/
├── backend/
│   ├── alembic/                 # Database migrations (0001..0005)
│   ├── app/
│   │   ├── routers/             # auth, admin, forms, applications routers
│   │   ├── auth.py              # Argon2id hashing, constant-time login, HS256 JWT + token_version
│   │   ├── config.py            # Environment settings & storage readiness helpers
│   │   ├── crypto.py            # libmagic MIME validation & AES-256-GCM envelope encryption
│   │   ├── dag.py               # Cycle/reachability DAG checks & leaf/compound evaluation
│   │   ├── main.py              # FastAPI app, startup checks, Request-ID middleware, CORS, /health
│   │   ├── models.py            # SQLAlchemy 2.0 ORM models
│   │   ├── schemas.py           # Pydantic v2 request/response contracts
│   │   └── seed_demo.py         # Idempotent standalone CLI demo seeder (python -m app.seed_demo)
│   ├── tests/                   # Pytest suite against PostgreSQL 18
│   ├── Dockerfile
│   ├── pyproject.toml
│   └── uv.lock
├── docs/
│   ├── openapi.json             # Canonical FastAPI OpenAPI specification
│   └── screenshots/             # UI showcase screenshots
├── frontend/
│   ├── src/
│   │   ├── api/                 # OpenAPI-generated schema.d.ts & typed API clients
│   │   ├── auth/                # AuthContext, token handling, route guards
│   │   ├── components/          # UI primitives, AppShell, ErrorBoundary, shared dialogs
│   │   ├── pages/               # Login/Signup, Admin, Office, and Student portals
│   │   └── routes/              # Lazy-loaded role-guarded application routes
│   ├── Dockerfile
│   ├── nginx.conf               # Reverse proxy, auth rate limiting, CSP, security headers, gzip
│   ├── package.json
│   └── vite.config.ts           # Vite 8 build & shared entry vendor code splitting
├── .github/workflows/ci.yml     # Backend & frontend CI pipelines
├── docker-compose.yml           # Full-stack db + backend + frontend orchestration
├── .env.example                 # Root / Docker Compose & backend environment template
└── frontend/.env.example        # Vite local development API URL template
```

## Architecture & Security Overview

- **Authentication & Instant JWT Revocation**: Passwords are hashed with Argon2id (`pwdlib[argon2]`), and login runs constant-time verification via a cached dummy Argon2 hash (`get_dummy_password_hash()`) so unknown or inactive accounts never leak via timing differences. Startup fails fast if `JWT_SECRET` is under 32 bytes or `MASTER_KEK` is invalid. Every JWT carries a `tv` (`token_version`) claim checked against `users.token_version`, revoking prior tokens immediately on password change, `POST /api/auth/logout-all`, admin password reset, student deactivation, or office deactivation. Health and auth endpoints emit `Cache-Control: no-store`.
- **Envelope Encryption & Upload Hardening**: Uploaded files are size-checked (max 5 MB) and MIME-sniffed in memory via `libmagic` (`application/pdf`, `image/png`, `image/jpeg`) before touching disk. Each upload generates a random 256-bit Data Encryption Key (DEK) and 12-byte GCM nonce; the file is encrypted with AES-256-GCM, the DEK is wrapped with `MASTER_KEK`, and only random UUID `.enc` blobs are written under `UPLOAD_DIR`. Downloads stream decrypted bytes with `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, and RFC 5987 sanitized `Content-Disposition`.
- **`v1.0.1` Edge & Perimeter Hardening**:
  - **Nginx Auth Rate Limiting**: Throttles `/api/auth/login`, `/api/auth/signup/student`, and `/api/auth/change-password` (`20r/m`, `burst=10 nodelay`, `client_max_body_size 64k`) returning JSON `429` with `Retry-After: 60`, while leaving `/api/auth/me` unthrottled.
  - **Strict Headers & CSP**: Sets `Content-Security-Policy` (`script-src 'self'`; `object-src 'self' blob:` and `frame-src 'self' blob:` so browser PDF viewers can render decrypted `blob:` previews cleanly), `Permissions-Policy`, `X-Frame-Options: SAMEORIGIN`, and `Referrer-Policy`.
  - **Loopback-Only Internal Ports**: `docker-compose.yml` binds Postgres (`5432`) and direct FastAPI (`BACKEND_PORT`) exclusively to `127.0.0.1` so internal services cannot be accessed over LAN bypassing Nginx, exposing only the frontend proxy on `FRONTEND_PORT`.
  - **Request Tracing & Explicit CORS**: FastAPI validates/generates `X-Request-ID` (`^[A-Za-z0-9._-]{1,64}$`), forwards `$request_id` from Nginx, restricts CORS to configured `CORS_ORIGINS` + explicit HTTP methods/headers, and exposes `Content-Disposition`, `X-Total-Count`, and `X-Request-ID`.
- **Level 2 Operational Analytics (`GET /api/admin/stats`)**: Executes bounded grouped SQL queries (zero N+1 queries) to compute KPIs, average completion hours (rounded to 4 decimal places), per-form completion counts, per-office workloads (`issued_applications`, `pending_inbox`, `actions_taken`), and UTC-aligned daily trend series (`days=7..365`).
- **Level 3 Conditional DAG & Dynamic Department Routing**:
  - Live client validation (`workflowGraph.ts`) and backend DAG checks (`dag.py`, `forms_router.py`) guarantee one `START`, one `END`, acyclic paths, full reachability, and exactly one unconditional fallback edge per non-terminal node.
  - `STUDENT_DEPARTMENT` stages (`office_id = NULL`) resolve `Application.current_office_id` dynamically from the applicant's `department_id` upon submission or stage advancement (returning `409` if the student's department is missing or inactive).
  - Conditional transitions support both single leaf rules (`{"field", "op", "value"}`) and compound rules (`{"logic": "AND" | "OR", "rules": [...]}`) evaluating form answers plus reserved `student.academic_year` and `student.department_id` context metadata.

## Environment Variables Reference

| Variable | Default / Example | Required | Scope | Description |
| :--- | :--- | :--- | :--- | :--- |
| `POSTGRES_USER` | `spider` | Compose | DB / Compose | PostgreSQL role created by the `db` container |
| `POSTGRES_PASSWORD` | `spiderpass` | Compose | DB / Compose | Password for `POSTGRES_USER` (override in production) |
| `POSTGRES_DB` | `spiderforms` | Compose | DB / Compose | Initial PostgreSQL database name |
| `DATABASE_URL` | `postgresql+psycopg://spider:spiderpass@localhost:5432/spiderforms` | Yes | Backend | SQLAlchemy PostgreSQL connection string (`docker-compose.yml` overrides host to `db:5432`) |
| `JWT_SECRET` | *(generate random 32+ bytes)* | Yes | Backend | HS256 signing secret; startup fails if `< 32` bytes after `.strip()` |
| `JWT_ALGORITHM` | `HS256` | No | Backend | JWT signing algorithm |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `720` | No | Backend | Access token lifetime in minutes (default 12 hours) |
| `MASTER_KEK` | *(generate base64 32 bytes)* | Yes | Backend | URL-safe base64-encoded 256-bit AES-GCM key wrapping per-file DEKs |
| `SEED_ADMIN_EMAIL` | `admin@example.com` | Recommended | Backend | Initial `ADMIN` email auto-seeded cleanly on startup if no admin exists |
| `SEED_ADMIN_PASSWORD` | `change-me` | Recommended | Backend | Initial password for startup-seeded `ADMIN` |
| `UPLOAD_DIR` | `./encrypted_uploads` | No | Backend | Directory storing UUID `.enc` ciphertexts (Compose sets `/app/encrypted_uploads`) |
| `MAX_FILE_SIZE_BYTES` | `5242880` | No | Backend | Maximum per-file upload size in bytes (5 MB) |
| `ALLOWED_MIME_TYPES` | `("application/pdf","image/png","image/jpeg")` | No | Backend | Tuple of MIME types allowed by `libmagic` inspection |
| `CORS_ORIGINS` | `["http://localhost:5173","http://127.0.0.1:5173"]` | No | Backend | JSON array of permitted browser CORS origins |
| `BACKEND_PORT` | `8000` | No | Compose | Host `127.0.0.1` loopback port mapped to backend port `8000` |
| `FRONTEND_PORT` | `8080` | No | Compose | Host port mapped to Nginx port `80` |
| `VITE_API_BASE_URL` | `http://localhost:8000` | Local dev | Frontend | API origin used in Vite dev (`docker-compose.yml` passes `""` for same-origin proxy) |

## Setup & Execution

### Option A: Full-Stack Docker Compose (Recommended)

1. Configure the root `.env` file and generate cryptographic secrets:

   ```bash
   cp .env.example .env
   python3 -c 'import secrets; print("JWT_SECRET=" + secrets.token_hex(32))'
   python3 -c 'import os, base64; print("MASTER_KEK=" + base64.urlsafe_b64encode(os.urandom(32)).decode())'
   ```

   Edit `.env` to set `JWT_SECRET`, `MASTER_KEK`, `POSTGRES_PASSWORD`, `SEED_ADMIN_EMAIL`, and `SEED_ADMIN_PASSWORD`.

2. Build and start PostgreSQL 18, FastAPI (runs `alembic upgrade head` automatically before starting Uvicorn), and the Nginx frontend:

   ```bash
   docker compose up --build -d
   ```

3. *(Optional)* Seed the campus demo dataset (idempotent CLI — safe to run repeatedly):

   ```bash
   docker compose exec backend python -m app.seed_demo
   ```

4. Open the application at `http://localhost:8080` (health probe: `http://localhost:8080/health`).

### Option B: Local Development Without Docker App Containers

**Prerequisites:** Docker (for PostgreSQL 18), Python 3.14 + `uv`, system `libmagic1` (`sudo apt-get install libmagic1`), and Node.js 24+.

1. Start PostgreSQL and configure `.env` (`cp .env.example .env` with valid secrets):

   ```bash
   docker compose up -d db
   ```

2. Install dependencies, migrate PostgreSQL, optionally seed demo data, and launch FastAPI:

   ```bash
   cd backend
   uv sync --locked
   uv run alembic upgrade head
   uv run python -m app.seed_demo   # optional idempotent demo dataset
   uv run fastapi dev
   ```

3. Configure and start the Vite dev server in a second terminal:

   ```bash
   cd frontend
   cp .env.example .env
   npm ci
   npm run dev
   ```

   Open `http://localhost:5173`.

## Demo Credentials (`python -m app.seed_demo`)

Running `app.seed_demo` populates 6 institutional offices, 6 students across Years 1–4, 4 published conditional/dynamic DAG forms (`Hostel Vacation Form`, `Bonafide Certificate Request`, `Exam Compensation & On-Duty (OD) Form`, and `CSE Research Lab Access Form`), and 26 realistic applications across all 4 statuses with real AES-256-GCM encrypted PDF attachments.

| Role | Identifier (Roll No. or Email) | Password | Notes |
| :--- | :--- | :--- | :--- |
| **Admin** | Value of `SEED_ADMIN_EMAIL` in `.env` | Value of `SEED_ADMIN_PASSWORD` | Seeded automatically at backend startup |
| **Office (CSE)** | `cse@spiderforms.edu` | `DemoUser@123` | `DEPARTMENT` — receives Year 1 `Hostel Vacation Form` dynamically |
| **Office (ICE)** | `ice@spiderforms.edu` | `DemoUser@123` | `DEPARTMENT` — receives ICE dynamic stages |
| **Office (Civil)** | `civil@spiderforms.edu` | `DemoUser@123` | `DEPARTMENT` — receives Civil dynamic stages |
| **Office (Hostel)** | `hostel@spiderforms.edu` | `DemoUser@123` | `ADMIN_OFFICE` — receives fallback & post-department `Hostel Vacation Form` stages |
| **Office (Scholarship)** | `scholarship@spiderforms.edu` | `DemoUser@123` | `ADMIN_OFFICE` — final stage for `Bonafide Certificate Request` |
| **Office (Academic)** | `academic@spiderforms.edu` | `DemoUser@123` | `ADMIN_OFFICE` — reviews compound `OR` `Exam Compensation & On-Duty (OD) Form` |
| **Student (CSE Yr 1)** | `106125001` (`aarav.cse1@spiderforms.edu`) | `DemoUser@123` | Login with roll number `106125001` |
| **Student (ICE Yr 1)** | `110125002` (`diya.ice1@spiderforms.edu`) | `DemoUser@123` | Login with roll number `110125002` |
| **Student (Civil Yr 2)** | `103124003` (`rohan.civil2@spiderforms.edu`) | `DemoUser@123` | Login with roll number `103124003` |
| **Student (CSE Yr 3)** | `106123004` (`ananya.cse3@spiderforms.edu`) | `DemoUser@123` | Year 3 — bypasses department stage on `Hostel Vacation Form` |
| **Student (ICE Yr 4)** | `110122005` (`vikram.ice4@spiderforms.edu`) | `DemoUser@123` | Has a `CORRECTION_REQUIRED` application ready for live Fix & Resubmit |
| **Student (CSE Yr 1)** | `106125006` (`sneha.cse1@spiderforms.edu`) | `DemoUser@123` | Has both `IN_PROGRESS` and `CORRECTION_REQUIRED` applications |

## Design Decisions, Assumptions, Edge Cases Handled & Known Limitations

### Architectural Design Decisions & Assumptions
- **Hybrid Office Removal (`DELETE` vs. Deactivation)**: `DELETE /api/admin/offices/{office_id}` performs transactional `FOR UPDATE` reference checks across students, issued forms, JSONB `target_departments`, workflow nodes, conditional workflow edge rules (`student.department_id`), in-flight `Application.current_office_id`, and audit history (`stage_office_id` / `actor_user_id`). Unreferenced offices and their linked `OFFICE` account are permanently deleted (`204`), whereas referenced offices return `409 Conflict` directing administrators to deactivate instead so historical audit logs never break. `PATCH /api/admin/offices/{office_id}/status` additionally blocks deactivation when an office is referenced in a published workflow or currently holds in-flight applications.
- **Envelope Encryption (`MASTER_KEK` + Per-File DEKs)**: Encrypting each upload with a unique random 256-bit DEK and wrapping the DEK with `MASTER_KEK` isolates key material per document while avoiding re-encrypting stored blobs on future `kek_version` key rotation.
- **Stateless JWT + PostgreSQL `token_version` vs. Redis Blocklist**: Storing `users.token_version` directly in PostgreSQL enables immediate global revocation on password change, `logout-all`, admin resets, and user/office deactivation without operating a separate Redis cache cluster. Because every authenticated API call already validates the user row against PostgreSQL, enforcing `tv == user.token_version` adds zero extra round-trips.
- **`localStorage` JWT + Strict CSP Trade-off**: Bearer tokens in `localStorage` keep cross-origin local Vite dev (`:5173` -> `:8000`) and stateless API consumers simple without CSRF token synchronization, paired with strict Nginx CSP (`script-src 'self'`, `object-src 'self' blob:`) to neutralize XSS script injection. Migrating to `SameSite=Lax` `HttpOnly` cookies would be straightforward if tighter browser storage isolation is required later.
- **Exclusive-Branch DAGs vs. Parallel Fork-Join**: Each stage transitions along the highest-priority matching conditional edge or the single required unconditional fallback edge (`START` -> ... -> `END`), ensuring unambiguous single-owner inbox accountability (`Application.current_office_id`).

### Concurrency & Edge Cases Handled
- **`SELECT ... FOR UPDATE` Locking**: Concurrent office review actions, student resubmissions, office status updates/deletes, form close/reopen toggles, and password resets lock the target PostgreSQL row (`with_for_update()`) to prevent lost state transitions or TOCTOU double-approvals.
- **Graph & Condition Safety**: DAG validation rejects cycles, unreachable stages, dead-end nodes, duplicate conditional priorities, missing fallbacks, unknown/file fields inside leaf or compound `AND`/`OR` rules, and `STUDENT_DEPARTMENT` stages assigned a fixed `office_id`; publishing rejects schemas with stale references; `POST /api/student/forms/{id}/submit` returns `409` cleanly if a student's department is inactive when entering a `STUDENT_DEPARTMENT` stage.
- **Upload & Header Hardening**: `libmagic` blocks spoofed file extensions (`415`), `MAX_FILE_SIZE_BYTES` enforces size bounds (`413`), rollback handlers unlink newly written `.enc` files on DB failures, GCM decryption failures raise `500` without leaking internal paths, filenames are sanitized for RFC 5987 header injection, and Nginx throttles brute-force auth bursts with JSON `429`.

### Known Limitations
- Encrypted `.enc` documents reside on a single mounted filesystem volume (`UPLOAD_DIR` / `encrypted_uploads`); multi-replica horizontal scaling would replace local file I/O in `app/crypto.py` with S3/MinIO or a shared RWX POSIX volume.
- `MASTER_KEK` does not yet include an automated online background re-wrapping worker (`kek_version` column) for zero-downtime key rotation.
- Email/SMTP notifications are out of scope; review status changes appear immediately inside Student Tracker and Office Inbox portals.

## Screenshots

### Admin Analytics Dashboard
![Admin Analytics Dashboard](docs/screenshots/01-admin-analytics.png)

### Visual DAG Workflow Designer (`STUDENT_DEPARTMENT` Dynamic Routing)
![Visual DAG Workflow Designer](docs/screenshots/02-workflow-dag-editor.png)

### Student Application Tracker
![Student Application Tracker](docs/screenshots/03-student-tracker.png)

### Office Inbox & Inline AES-256-GCM Decrypted PDF Preview
![Office Inbox and PDF Preview](docs/screenshots/04-office-inbox-pdf-preview.png)

## Verification & CI Commands

### Backend (`backend/`)

```bash
cd backend
uv run --no-sync ruff check app tests
uv run --no-sync alembic upgrade head && uv run --no-sync alembic check
uv run --no-sync pytest -v
```

### OpenAPI & TypeScript Drift Checks

```bash
cd backend && uv run --no-sync python -c '
import json, pathlib, sys
from app.main import app
assert json.dumps(app.openapi(), indent=2) + "\n" == pathlib.Path("../docs/openapi.json").read_text(encoding="utf-8")
'
cd frontend && npx --no-install openapi-typescript ../docs/openapi.json -o /tmp/schema.d.ts && diff -u src/api/schema.d.ts /tmp/schema.d.ts
```

### Frontend (`frontend/`)

```bash
cd frontend
npm run typecheck
npm run lint
npm test -- --run
npm run build
```

When backend schemas or endpoints change, regenerate `docs/openapi.json` and run `npm run gen:api` inside `frontend/`.
