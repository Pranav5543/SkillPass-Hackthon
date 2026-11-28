# SkillPass: Certificate Issuance and Verification Platform

Built for the Navodaya Skills Mission brief. The system decides who qualifies, gets certificates to candidates' phones reliably, and lets anyone (a person or a machine) check that a certificate is genuine, **even when parts of the system are failing**.

> **One sentence:** last year verification died because it depended on the same live system that was being hammered. Here, every certificate carries its own signature, verification answers are published to the edge in advance, and cancellations travel on a separate fast channel. Any server can fail; verification can't go dark, and a cancelled certificate can't appear genuine.

## Quick start (Windows, Mac or Linux: needs only Docker Desktop)

```bash
docker compose up --build -d     # first run 5–10 min, then ~30 s
```
Open **http://localhost:8080** and sign in. On Windows, follow [SETUP-WINDOWS.md](SETUP-WINDOWS.md) and run `.\check.ps1` to confirm everything is up.

**Who can sign in:**
- **Staff** use a username and password. Demo accounts (all with password `SkillPass@2026`): `centre.hyd`, `centre.wgl`, `officer.a`, `officer.b`, `officer.c`, `quality`, `state.admin`.
- **Candidates** use their mobile number and a 6-digit code sent by SMS.
- **Employers and the public** verify certificates with **no sign-in**, as the brief requires.

Each person sees only their own screens, and every API checks the same rules. The **Demo guide** tab lists which account to use for each step.

| Sign-in | Verification during an outage |
|---|---|
| ![](docs/screenshots/sign-in.png) | ![](docs/screenshots/verification-during-outage.png) |
| **State Office: who can sign in** | **System panel** |
| ![](docs/screenshots/state-users.png) | ![](docs/screenshots/system-panel.png) |

The **State Office** also gets:
- **Users:** add, disable, unlock or reset staff accounts.
- **Sign-in log.**
- A **System** tab: live service health, switches to break WhatsApp, SMS or the partner portal, the partner webhooks we sent, and rebuild from events.

**Contents:**
1. Requirements note
2. What is built and what is designed
3. Architecture
4. Service boundaries and why
5. Events
6. Key technical decisions
7. How each "moment" is solved, and the test that proves it
8. Setup and running locally
9. Observability
10. Open-source building blocks
11. AI usage
12. Known limitations and next steps

---

## 1. Requirements note

**What the programme office actually needs**, restated as requirements:

| # | Requirement | Source in brief |
|---|---|---|
| R1 | Course qualifying rules live in **data**, are **versioned**, and every decision records the rule version used | "rules change every few months", moment 2 |
| R2 | Centres upload batches from their existing spreadsheet; the **whole file is validated** and either all of it is saved or none of it | moment 1 |
| R3 | Multi-stage approval: **district (2 officers must agree) → quality team (large batches only) → state office (final)**. Approve, reject or send back with a reason. | brief, "who uses it" |
| R4 | Officers can **hand over** their queue for a period; nothing passes its deadline unnoticed | moment 9 |
| R5 | Each qualifying candidate gets **exactly one** valid certificate, delivered by WhatsApp with **SMS fallback**, despite unreliable providers and worker crashes | moments 4, 5 |
| R6 | **Verification never goes down**: public page, QR scan and partner API keep answering when other services fail | the results-day outage, moment 6 |
| R7 | Cancellation and correction take effect everywhere quickly, **and partners who checked the certificate are notified**, even if they were offline | moments 7, 8 |
| R8 | Partner bulk API: up to 1,000 numbers per request, fair usage per key, one partner cannot slow down others | moment 10 |
| R9 | The verification data can be **rebuilt from the record of events** with identical answers | moment 11 |
| R10 | Every decision is traceable to **who, when, and under which rule** | "must never happen" list |

**Decisions where the brief is unclear.** Each one is a deliberate choice, and each is configurable.

| Question | Decision | Why |
|---|---|---|
| How many district officers must agree? | **2** distinct officers (`DISTRICT_QUORUM`) | "More than one officer to agree" |
| What is a "big batch"? | **> 50 candidates** go through the quality team (`LARGE_BATCH_SIZE`) | The brief's example batch is 75 |
| When is the rule version fixed? | At **submission**. Upload shows a *preview* under the current rule; submit re-judges everyone and pins that version. | A batch should be judged by the rule in force when the centre asks for a decision, and never change afterwards |
| Does "send back" reset approvals? | **Yes.** Each submission is a new `round`; votes from an earlier round never count. | Officers approved the *old* data |
| Can a delegate count twice toward quorum? | **No.** A vote occupies a *seat* (the officer it is cast on behalf of) and an *actor* (the human who clicked); both are unique per round. | Prevents one person forming the quorum alone |
| What does "exactly one certificate on their phone" mean if WhatsApp delivers late after SMS was already sent? | Exactly one **certificate** (one number, one link). The candidate may rarely receive the same link twice (WhatsApp and SMS); they never get two different certificates. | No provider can guarantee exactly-once delivery across two channels; we guarantee the part we control |
| Same candidate approved again in another batch for the same course? | The issuance job is **SKIPPED** and recorded; the database forbids a second VALID certificate | "never two valid certificates for the same course" |
| What does the public see? | Status, course, issue date and a **masked** name (`Ra** Ku***`); never the phone or full record | Employers can match it to the paper; strangers can't harvest details |
| Certificate numbers? | **Random, non-sequential** (`NSM-26-7K3Q-M9XD`), uniqueness enforced by the database | Sequential numbers can be enumerated |
| How long do we retry a partner webhook? | **72 hours** with exponential backoff, then `DEAD` (visible to operators) | "Even if a portal is offline for an hour"; a day is covered too |

---

## 2. What is built and what is designed

The brief says *depth beats breadth*. I built the **spine of the system end to end**, with real failure handling and tests, and documented the rest.

| Area | Status |
|---|---|
| Event backbone: transactional outbox, idempotent inbox consumers, crash takeover (XAUTOCLAIM), dead-letter stream | ✅ Built |
| batch-workflow: versioned rules (json-logic), CSV validation, eligibility with reasons, quorum approvals, quality stage, send back, delegation, SLA escalation, state override with reason, audit timeline | ✅ Built |
| certificate: idempotent crash-safe issuance workers, Ed25519-signed QR, PDF, revoke, correction → replace, signed download links, event log API | ✅ Built |
| verification: read model, Redis cache with fallback, request coalescing, load shedding, partner bulk API with per-key budgets and concurrency caps, separate DB pools (bulkhead), rebuild from events | ✅ Built |
| edge-publisher and nginx edge: precomputed answers as static files, revocation list, stale-if-error, per-IP limits; offline QR verification in the browser | ✅ Built |
| notification: WhatsApp → SMS fallback state machine, idempotency keys, late/missing receipts, pacing | ✅ Built |
| Partner webhooks (Standard Webhooks signatures, retries for 72h) | ✅ Built |
| Chaos stand-ins for WhatsApp, SMS and a partner portal | ✅ Built |
| 37 automated tests (unit plus integration, including crash and outage tests) | ✅ All passing |
| React (Vite) app: a tab per role, a guided demo, a System panel (health, chaos switches, webhooks, rebuild) | ✅ Built (`web/`), served by the edge on one URL |
| Live updates in the browser | 🟡 Screens poll every 2–3 s. Server-sent events (a gateway consuming the same streams) are designed, not built. |
| Identity: staff sign-in (scrypt, lockout after 5 failures, per-IP limits), candidate sign-in by phone + SMS code (hashed, 5 min, 5 tries, single use), user management, sign-in log; role- and scope-restricted screens and APIs | ✅ Built |
| OpenTelemetry/Jaeger tracing | 🟡 Trace IDs flow through HTTP, events and logs; exporter not wired |

---

## 3. Architecture

```mermaid
flowchart LR
  subgraph Clients
    C[Training centre]; O[District officers / Quality / State]; K[Candidate phone]; E[Employer / public]; P[Partner portals]
  end
  subgraph Edge["Edge (nginx locally · CDN in production)"]
    VP[verify page<br/>offline signature check]; VF[/v/&lt;certNo&gt;.json<br/>precomputed answers/]; RL[/revocations.json<br/>deny list/]
  end
  subgraph Write["Write side"]
    ID[identity<br/>staff + candidate sign-in · JWT]
  BW[batch-workflow<br/>rules · upload · approvals · SLA]
    CS[certificate<br/>issuance workers · revoke · corrections]
  end
  subgraph Read["Read side (fails independently)"]
    VA[verification-api<br/>public + partner bulk]; VPJ[verification-projector]; WH[webhook worker]; EP[edge-publisher]
  end
  NS[notification<br/>WhatsApp → SMS]
  BUS[(Redis Streams<br/>events.batch · events.certificate)]
  C & O & K -. sign in .-> ID
  C & O --> BW
  O --> CS
  BW -- outbox --> BUS
  BUS -- BatchApproved --> CS
  CS -- outbox --> BUS
  BUS -- Certificate* --> VPJ & EP & NS
  EP --> VF & RL
  VPJ --> VDB[(verify DB)]
  VA --> VDB
  VA --> RC[(Redis cache)]
  WH -- signed webhooks --> P
  NS --> WA[WhatsApp mock] & SMS[SMS mock] --> K
  E --> VP --> VF & RL
  P --> VA
  VF -. miss / stale-if-error .-> VA
```

Each service owns its own database: `skillpass_batch`, `skillpass_cert`, `skillpass_verify` and `skillpass_notify`. Locally they share one Postgres server; in production they are separate instances.

**One certificate's journey:**
1. The **State** officer gives the final approval.
2. In **one transaction**, batch-workflow marks the batch APPROVED and writes a `BatchApproved` row to its outbox.
3. The outbox relay publishes it to `events.batch`.
4. The certificate service consumes it once (inbox) and creates **one issuance job per candidate**, each with a pre-decided certificate number.
5. Workers claim jobs with `SKIP LOCKED`. For each job they sign the QR, write the PDF, and insert the certificate plus a `CertificateIssued` event. All of this happens in one transaction.
6. Three consumers react **independently**:
   - the **edge-publisher** writes `/v/<certNo>.json`,
   - the **projector** updates the verification DB,
   - **notification** sends WhatsApp, falling back to SMS.
7. An employer scans the QR. The browser verifies the signature **locally**, then reads the edge file. No application server is involved.

---

## 4. Service boundaries and why

| Service | Owns | Why it is its own service |
|---|---|---|
| **identity** | staff accounts (scrypt-hashed passwords, lockout), candidate one-time codes, sign-in log | Who you are. It issues signed JWTs (role + centre/district scope) that every other service checks **locally**. No service calls identity per request, so an identity outage never touches signed-in users or public verification. |
| **batch-workflow** | courses, rule versions, batches, candidates, approvals, delegations | Rules and eligibility are read constantly during upload and review, so splitting rules out would add a network hop for nothing. The approval workflow is "the part that handles approvals" from moment 6, and it must be able to go down without touching verification. |
| **certificate** | certificates, issuance jobs, corrections, **the certificate event log** | The single source of truth for "what certificates exist and their status". Heavy, bursty work (PDFs) scales separately from approvals. |
| **verification** (api / projector / webhooks) | read model, partners, partner checks, webhook deliveries | Has to survive everything else failing, so it has **no synchronous dependency** on any other service. It runs as three processes so the API, projection and webhook delivery fail and scale separately. |
| **edge-publisher** | static files on the edge | Deliberately has **no database and no dependency on the verification API**. Stop the verification API and its database, and cancellations still reach the edge. |
| **notification** | notifications and their state machine | Slow, unreliable outside providers must never hold anyone up. It scales on queue depth. |
| **mocks** | stand-ins for WhatsApp, SMS and a partner portal | Configurable failures (`POST /chaos`) |

---

## 5. Events

Events travel on two streams, `events.batch` and `events.certificate`. Each event uses this envelope: `{ eventId, type, aggregateType, aggregateId, aggregateVersion, occurredAt, traceId, actor, payload }`.

| Event | Producer | Consumers |
|---|---|---|
| `BatchSubmitted`, `BatchStageAdvanced`, `BatchSentBack`, `BatchRejected`, `BatchEscalated`, `CandidateOverridden`, `RuleVersionPublished` | batch-workflow | audit trail (future: live UI, notifications to officers) |
| `BatchApproved` | batch-workflow | certificate |
| `CertificateIssued` | certificate | verification-projector, edge-publisher, notification |
| `CertificateRevoked`, `CertificateReplaced` | certificate | verification-projector (+ partner webhooks), edge-publisher |
| `CorrectionRequested`, `CorrectionRejected` | certificate | audit trail |

Full catalogue with payloads, plus the webhook format and how partners verify signatures: [`docs/events.md`](docs/events.md). API reference: [`docs/openapi.yaml`](docs/openapi.yaml).

**Delivery guarantees, and why they hold:**
- **No lost events.** The state change and its event are written in the **same DB transaction** (outbox). The relay marks them published only after the broker accepted them.
- **No double effects.** Every consumer inserts `eventId` into its `inbox` table in the same transaction as its effect. A duplicate means a no-op.
- **Late or out-of-order events.** Every certificate event carries `aggregateVersion`. Projections only move *forward*, so a late `CertificateIssued` can never overwrite a `REVOKED`.
- **Crashed consumer.** Unacknowledged messages are taken over by another instance after 15s (`XAUTOCLAIM`). Poison messages go to `<stream>.dlq` after 5 attempts.

---

## 6. Key technical decisions

| Decision | Alternatives considered | Why |
|---|---|---|
| **Verification is static data, not computation.** Answers are precomputed per certificate and served from the edge; the QR is signed so it can be checked offline. | Scale the API harder | An answer changes once or twice in a certificate's life. Files on a CDN are the easiest thing on the internet to keep online. Inspired by India's DIVOC/CoWIN platform (signed QR, offline verification, revocation list), which issued over 2 billion certificates. |
| **Revocations on a separate tiny channel** (`revocations.json`), checked before any cached "valid" | Short cache TTLs only | Serving stale answers is what keeps us up, but stale must never mean "valid" for something cancelled. The deny list is small and always fresh, so staleness can only fail in the **safe** direction. |
| **Transactional outbox and inbox** | Publish directly after commit; two-phase commit | Publishing directly loses events on a crash between commit and publish. Two-phase commit is fragile. The outbox table also doubles as each service's **permanent event log** (needed for moment 11). |
| **Redis Streams** as the broker | Kafka/Redpanda, RabbitMQ | Consumer groups, acknowledgements and takeover of crashed consumers (`XAUTOCLAIM`) cover what we need. One container instead of a cluster. **Trade-off:** less durable than Kafka with `acks=all`. Mitigated because the **outbox is the source of truth** and read models can be rebuilt; for production see DEPLOYMENT.md. |
| **Separate Redis for bus and cache** | One Redis | The cache can be flushed or restarted freely; the bus can't. Different persistence settings (AOF vs none). |
| **DB-backed job and retry tables** (issuance jobs, notifications, webhook deliveries) with `FOR UPDATE SKIP LOCKED` | Delayed messages in the broker | Retries that stretch over days, and backoff, are easy and visible in SQL. Safe with any number of workers. |
| **Certificate number decided when the job is created** | Generate at issue time | A worker that crashes after writing the PDF and before committing retries with the **same** number and overwrites the **same** file. No orphans, no duplicates. |
| **Rules as json-logic criteria** (`[{id, label, logic}]`) | Hard-coded thresholds; a custom rules language | The state office changes rules without a deploy. Each criterion yields a labelled pass/fail, so centres see *why*. Unknown fields are refused on save. |
| **Drizzle ORM and migrations**; raw SQL for locking | Prisma | `SKIP LOCKED`, partial unique indexes and advisory locks are first-class. Migrations run under an advisory lock, so many instances can boot at once. |
| **Database constraints as the last line of defence** | Application checks only | `one_valid_cert_per_course` (a partial unique index), a unique `cert_no`, unique votes per seat and per actor. Even a bug in our code can't break the "never" rules. |
| **Bulkheads**: separate DB pools for public and partner traffic, a per-partner concurrency cap, per-partner budgets charged **per certificate** | One shared pool; per-request limits | A partner sending 1,000 numbers per request is 1,000 units of work, not 1. One partner can't starve another or the public page. |

---

## 7. How each "moment" is solved, and the test that proves it

| Moment | Mechanism | Test |
|---|---|---|
| 1. Bad rows | Whole file validated with zod; all row errors returned; single transaction | `workflow.test.ts › moment 1`, `unit.test.ts › CSV` |
| 2. Pass mark raised | Immutable `rule_versions`; batch pins version at submit | `workflow.test.ts › moment 2` |
| 3. Simultaneous approvals | `SELECT … FOR UPDATE` on the batch plus unique `(batch, stage, round, actor/seat)`; quorum counted inside the lock | `workflow.test.ts › moment 3` (10 parallel clicks → exactly one stage advance) |
| 4. 75 candidates, flaky providers | One notification per certificate; WhatsApp ×3 then SMS; receipt timeout → SMS; idempotency keys | `issuance.test.ts › moment 4` (50% WhatsApp failure; WhatsApp fully down) |
| 5. Worker crashes halfway | Jobs claimed with `SKIP LOCKED`; issue + event + job DONE in one transaction; pre-decided numbers | `issuance.test.ts › moment 5` (a real process dies mid-transaction with exit 137, then restart) |
| 6. Approvals down 10 min | Verification has no synchronous dependencies; approved-but-unpublished events wait in the outbox | `issuance.test.ts › moment 6` |
| 7. Fake certificate cancelled | `CertificateRevoked` → edge deny list + edge file + read model + cache invalidated *after* commit; webhooks retried for 72h | `verification.test.ts › moment 7` (partner offline during cancellation) |
| 8. Name correction | One transaction: old → REPLACED (`replaced_by`), new VALID (`replaces`); full history kept | `verification.test.ts › moment 8` |
| 9. Officer on leave | Time-boxed delegations move the queue; the SLA escalator raises `BatchEscalated` on overdue batches | `workflow.test.ts › moment 9` |
| 10. 1,000 numbers, limits | Bulk endpoint, budget per certificate, `429 + Retry-After`, per-key concurrency cap, separate pool | `verification.test.ts › moment 10` |
| 11. Verification data lost | `POST /admin/rebuild` replays the certificate event log in one transaction; a state hash proves identical answers | `verification.test.ts › moment 11` |
| Never: wrong step, expired hand-over, wrong centre or district | Role-to-stage map, district scope, delegation checked *at action time* | `workflow.test.ts › never…` |
| Never: two valid certificates, shared numbers | Partial unique index plus unique `cert_no`; duplicate candidates SKIPPED | `issuance.test.ts › never…` |
| Never: cancelled shows genuine | Version-forward projections; deny list checked first | `verification.test.ts › never…`, resilience tests |
| Never: event lost or acted on twice | Outbox + inbox; duplicate injected into the stream | `issuance.test.ts › never: an event acted on twice` |
| Never: stranger gets details | Masked names, no phones in any public/partner response, HMAC download links, "not found" = "not yours" | `verification.test.ts › never: strangers…`, `unit.test.ts` |
| Tampered certificate | Ed25519 signature over canonical JSON | `unit.test.ts › signed QR` |
| Redis or verification API down | Cache fallback to DB; in-memory insurance rate limiter; edge serves files | `verification.test.ts › resilience` |

---

## 8. Setup and running locally

### With Docker (one command)
```bash
git clone <repo> && cd skillpass
docker compose up --build -d     # whole system + demo data (seed container)
```
Then open `http://localhost:8080`:
- the web app is at `/`, the public verify page at `/verify`, and every API under `/api/<service>/`.
- Only port 8080 is published.

Watch the rest cope:
```bash
docker compose stop verification-api verification-projector   # edge keeps answering
docker compose stop certificate                                # approvals queue up, nothing lost
docker compose start certificate verification-api verification-projector
```

Run the tests inside the Docker network:
```bash
docker compose --profile tools run --rm tests     # process-kill tests are skipped in a container; see native mode
```

### Without Docker (how this was developed and tested)
Requirements:
- Node 22 and pnpm
- Postgres 16 on `:5432`
- Redis on `:6379` (cache) and `:6380` (bus)
- nginx

```bash
pnpm install
scripts/infra-native.sh       # Linux: local Postgres + 2 Redis (or run your own on the same ports)
scripts/dev-native.sh up      # every service as a local process + nginx edge with the built web app on :8080
pnpm seed                     # courses, rules, demo partner
pnpm demo                     # narrated end-to-end walk-through incl. outages
pnpm test                     # 37 tests
pnpm load-test 10 200         # edge vs API under 200 concurrent clients
scripts/dev-native.sh stop verify-api   # kill any one service
```

**Measured in a 2-vCPU sandbox** (load generator on the same machine, so these are lower bounds):

| What | Result |
|---|---|
| Edge serving precomputed answers | ~29,000 req/s, p99 21 ms, 0 errors |
| Verification API (cache + DB) | ~7,000 req/s, p99 49 ms |
| Issuance (signed QR + PDF) | ~50 certificates/s per process (4 workers) |

### Chaos switches
```bash
curl -XPOST localhost:4100/chaos -H 'content-type: application/json' \
  -d '{"whatsapp":{"failRate":0.6,"down":false},"sms":{"failRate":0.3},"partner":{"down":true}}'
```

---

## 9. Observability

- Every HTTP request gets an `x-trace-id` (taken from the caller or generated). It is stored on every event the request causes and logged by every consumer that handles those events. Search the JSON logs for one trace ID to follow a certificate from the state officer's click to the phone.
- **Batch history:** `GET /batches/:id/timeline` (every event: who, when, which rule version).
- **Certificate history:** `GET /certificates/:no` (with history).
- **Delivery status:** `GET /notifications/:certNo` (every send attempt and fallback).
- **Partner webhooks:** `GET /admin/webhooks` (attempts and errors).
- **Progress and backlog:** `GET /batches/:id/issuance` (job counts), `GET /stuck` (overdue batches).
- In production, these become OpenTelemetry spans and metrics (see DEPLOYMENT.md).

---

## 10. Open-source building blocks

Each one was chosen over writing my own:

| Need | Library | Notes |
|---|---|---|
| Rules in data | `json-logic-js` | Rules are JSON, safe to evaluate, no code execution |
| Rate limiting with Redis-down fallback | `rate-limiter-flexible` | Its `insuranceLimiter` keeps limiting in memory when Redis dies |
| Webhook signatures | `standardwebhooks` | The Standard Webhooks spec (used by Svix, Zapier and others): partners can verify with an off-the-shelf library in any language |
| Signed QR | Node `crypto` Ed25519 + browser WebCrypto | Same approach as DIVOC; no extra dependency |
| PDF / QR | `pdfkit`, `qrcode` | |
| CSV | `csv-parse` + `zod` | |
| ORM / migrations | `drizzle-orm`, `drizzle-kit` | |
| Edge | `nginx` (`proxy_cache_use_stale`, `limit_req`) | A CDN does the same job in production |

Considered and not used:
- **`pg-transactional-outbox`.** It's a solid outbox/inbox library, but our outbox is ~60 lines that we fully understand, and it doubles as the event log.
- **Svix server.** A full webhook service would add two more stateful containers.
- **DIVOC itself.** Its architecture was the reference, but it is a large Java/Go stack built for vaccination programmes.

---

## 11. AI usage

Claude (Anthropic) was used throughout: to design the architecture, write most of the code, and write the tests and docs. Every piece was checked by running it:
- **The full test suite passes (37 tests)**, including real process crashes and service outages.
- **The demo script runs end to end against the live system.**
- **Bugs found this way and fixed:**
  - A migration race when three verification processes booted at once (fixed with an advisory lock).
  - `npx` wrapper processes surviving `kill`, which made an "outage" fake (fixed with process groups, so stopped services are really down).
  - Tests assuming fixed pass counts after a rule change (the rule versioning was working correctly; the test was wrong).
  - Synthetic test rows breaking the rebuild hash. That confirmed rebuild drops anything not in the event log.

---

## 12. Known limitations and next steps

**Honest gaps:**
- **The UI polls every 2–3 s rather than receiving pushed updates.** The plan is a gateway that consumes the same streams and pushes to role-scoped SSE channels.
- **Tokens are HS256 with a shared secret.** Production: RS256/EdDSA signed by identity with keys in KMS, published as JWKS, plus short-lived access tokens with refresh tokens and server-side revocation. Sign-out today just forgets the token in the browser; a token stays valid until it expires (8h staff, 1h candidate).
- **Demo staff accounts with a shared password** are seeded on first start (`SEED_DEMO_USERS=false` turns this off). No password reset by email or forced change on first sign-in yet.
- **The simulated phone inbox** (`/api/mocks/phones/...`) shows the SMS sign-in codes so the demo works without a real phone. It's a stand-in for the handset and must not exist in production.
- **Inside Docker, the test suite skips the tests that kill processes** (worker crash, outages), because a container can't stop its siblings. Those tests run in native mode, and the same failures are shown live with `docker compose stop/kill` (SETUP-WINDOWS.md §3).
- **Redis Streams durability.** A Redis failover can lose the last ~1s of stream entries *after* they were marked published. Read models can be rebuilt, but notification and issuance consumers would miss them. Fix: a reconciler comparing the outbox with consumer inboxes, or Kafka/Redpanda in production (DEPLOYMENT.md).
- **Edge publisher writes local files.** In production it writes to object storage and purges the CDN; a single writer per region avoids races on `revocations.json`.
- **No PDF access control beyond HMAC links.** In production these become pre-signed S3 URLs plus candidate OTP for re-download.
- **SMS has no real delivery receipt in the mock contract.** "Accepted" counts as done.
- **SLA escalation emits `BatchEscalated` but doesn't yet notify anyone or auto-reassign.**
- **The Docker images were not built in the development sandbox**, which had no access to Docker Hub. `docker compose config` validates the setup, and the identical services, nginx config and built web app were run and clicked through natively (headless Chrome) plus the full test suite.

**Next steps, in order:**
1. React UI on the existing APIs.
2. SSE gateway.
3. Asymmetric token signing (JWKS), refresh tokens and server-side sign-out.
4. OpenTelemetry export.
5. An outbox/inbox reconciler.
6. A k6 load test in CI.
