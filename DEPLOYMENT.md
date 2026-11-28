# Deployment plan

**Target load:**
- 200,000 registered users, about 20,000 daily active.
- Results-day peak: about 800 batches approved in an hour, which means about **60,000 PDFs and 60,000 messages**.
- Partner API: about 50 portals and **2 million lookups a day**, arriving in bursts.

**Design goal:** verification stays available (target 99.99%) even during a full outage of the write side.

## 1. Architecture

```mermaid
flowchart TB
  subgraph Internet
    U[Candidates / employers / public]; S[Staff: centres, officers, state]; P[50 partner portals]
  end
  CF[CloudFront CDN + AWS WAF<br/>static app · /v/*.json · revocations.json · PDFs via signed URLs<br/>CloudFront Function checks revocation KeyValueStore]
  ALB[ALB — separate target groups per traffic class]
  U --> CF
  P --> CF
  S --> CF
  CF --> ALB
  subgraph EKS["EKS (ap-south-1, 3 AZs)"]
    direction TB
    subgraph pools["Separate deployments = bulkheads"]
      VAPI[verification-api<br/>public pool]; PAPI[verification-api<br/>partner pool]; STAFF[batch-workflow api]; CAPI[certificate api]
    end
    W[certificate workers<br/>HPA on job backlog]; N[notification dispatcher<br/>HPA on queue depth]
    PJ[verification-projector]; WH[webhook workers]; EP[edge-publisher]
  end
  MSK[(Event broker<br/>Amazon MSK / Redpanda Cloud<br/>3 brokers, acks=all)]
  RDS1[(RDS Postgres Multi-AZ<br/>batch + cert)]
  RDS2[(RDS Postgres Multi-AZ<br/>verify + 2 read replicas)]
  RDS3[(RDS Postgres<br/>notify)]
  EC[(ElastiCache Redis<br/>cache + rate limits, replica)]
  S3[(S3: PDFs, edge files)]
  ALB --> VAPI & PAPI & STAFF & CAPI
  STAFF --> RDS1
  CAPI --> RDS1
  W --> RDS1
  W --> S3
  STAFF & CAPI -- outbox relay --> MSK
  MSK --> W & PJ & EP & N
  PJ --> RDS2
  VAPI & PAPI --> RDS2
  VAPI & PAPI --> EC
  EP --> S3
  S3 --> CF
  WH --> P
  N --> WA[WhatsApp BSP] & SMSP[SMS gateway]
```

## 2. Where each component runs, and why

| Component | Hosting | Why |
|---|---|---|
| Static app, verify page, `/v/*.json`, `revocations.json`, PDFs | **S3 + CloudFront** (Mumbai and Hyderabad edge locations) | The results-day surge is read-only. A CDN absorbs it without our servers noticing, and serves stale content if the origin is down. |
| Revocation deny list at the edge | **CloudFront KeyValueStore + CloudFront Function** | Checked on every `/v/*` request *before* a cached "valid" is served. A cancellation reaches every edge location in seconds. |
| Services | **EKS** (or ECS Fargate for a smaller team), 3 availability zones | Separate deployments per service and per traffic class, independent autoscaling, rolling deploys |
| Event broker | **Amazon MSK** (or Redpanda Cloud), 3 brokers, replication factor 3, `acks=all` | Local development uses Redis Streams. Production needs replicated, durable logs and replay (see the trade-off in §9). The code's broker interface (`startOutboxRelay`, `startConsumer`) is the only part that changes. |
| Postgres | **RDS Multi-AZ**, one instance per bounded context. The verification DB gets 2 read replicas. | Automatic failover; verification reads are spread out; the write-heavy and read-heavy sides never share a database. |
| Cache and rate limits | **ElastiCache Redis** with a replica | Disposable: the code falls back to the DB and to an in-memory limiter. |
| Secrets, signing key | **AWS KMS** (Ed25519 signing key never leaves KMS), Secrets Manager | The key that makes certificates genuine must be the hardest thing to steal. |
| Identity | identity service (2 replicas) + its own RDS database; tokens signed with a KMS-held key and published as JWKS; SMS codes through the same SMS gateway | Services verify tokens locally from the cached JWKS, so identity being down only blocks *new* sign-ins, never verification or signed-in work. Optionally federate staff to the state's existing SSO (OIDC) later. |
| Region | **ap-south-1 (Mumbai)**, with ap-south-2 (Hyderabad) as warm standby for the read side | Data residency for a state programme, and lowest latency to users |

## 3. Scaling

| Path | Peak demand | How it scales | Limit at peak |
|---|---|---|---|
| Public verification and QR scans | Bursts of 1–2k req/s on results day | CDN. Origin sees only misses (< 5%). | CDN capacity: effectively none |
| Partner API | 2M/day ≈ 23/s average; bursts of a few hundred req/s × up to 1,000 numbers each | `verification-api` partner pool, horizontal autoscaling on CPU. Each request is one indexed `IN (...)` query. | Read replicas. Each handles thousands of indexed lookups per second. |
| Certificate generation | 60,000/hour ≈ **17/s** | Workers scale on `issuance_jobs` backlog. Measured ~50/s per 2-vCPU process. | **Postgres write throughput on the cert DB** (about 3 writes per certificate). Comfortable at this level. |
| Notifications | 60,000/hour | Dispatchers scale on queue depth. **Deliberately paced** (e.g. 300–500 messages/s) | **Provider rate limits** (WhatsApp BSP tier), not us |
| Staff APIs | Low (400 centres, a few hundred officers) | 2–3 replicas | — |

**How the results-day backlog clears:**
1. 800 approvals in an hour enqueue ~60,000 jobs (each a small DB row).
2. With 4 worker pods (~200/s) the backlog clears in about **5 minutes**. With 1 pod, in about 20 minutes.
3. Certificates are published to the edge **as they are issued**, so by the time candidates tap their link, the answer is already cached.
4. Notifications are paced, so clicks spread over minutes instead of all arriving in the same second.

**Before results day:**
- Change freeze for 48 hours.
- Scale verification and worker pools to 3× the night before (autoscaling reacts in minutes; spikes last minutes).
- Run a k6 load test at 3× expected peak.

## 4. Failure handling

| Failure | What happens | Recovery |
|---|---|---|
| **A service crashes** | Kubernetes restarts it. Other replicas keep serving. Unfinished jobs are released (their transaction rolls back) and messages go unacknowledged, so another instance takes them over (`SKIP LOCKED` / consumer-group takeover). | Automatic. Tested in `issuance.test.ts › moment 5` |
| **Broker outage** | Services keep accepting work: events wait in each service's **outbox table**. Verification keeps answering from its DB, the cache and the CDN. Certificates for new approvals are delayed, never lost. | The relay drains the outbox when the broker returns. Alert on outbox age > 1 min. |
| **Redis restart** | Cache misses go to the DB (request coalescing protects it). The rate limiter switches to its in-memory insurance limiter. Nothing breaks. | Automatic. Tested in `verification.test.ts › resilience` |
| **WhatsApp outage** | Each notification falls back to SMS after 3 failed attempts or a receipt timeout. | Automatic. Tested in `issuance.test.ts › WhatsApp completely down` |
| **SMS outage (both down)** | Notifications retry with backoff, then reach `FAILED` and raise an alert. Certificates are still issued, downloadable and verifiable. | Bulk re-queue `FAILED → PENDING` once a provider is back. Add a second SMS provider for production. |
| **Partner webhook down for a day** | Deliveries retry with exponential backoff (capped at 1h) for 72 hours. The `webhook-id` stays the same, so the partner can de-duplicate. Partners can also poll the bulk API, or diff the signed revocation list. | After 72h the delivery becomes `DEAD`. An alert goes out, and the partner can replay from `GET /partner/changes?since=` (next step). |
| **Slow database** | 5s statement timeout plus connection timeouts make requests fail fast. Verification has max-in-flight load shedding (503 + Retry-After) and the CDN serves stale. Separate pools keep partner traffic away from the public path. | Find the slow query with Performance Insights; read replicas absorb verification reads. |
| **Verification API and its DB both down** | The CDN keeps serving `/v/*.json` from S3. The edge-publisher still updates files and the deny list (it doesn't depend on them). QR signatures verify in the browser. | Restore the DB, or **rebuild** it from the certificate event log (`POST /admin/rebuild`). |
| **A whole availability zone fails** | Multi-AZ RDS fails over (~1–2 min); pods reschedule. | Automatic |
| **Region fails** | The CDN keeps serving everything already published; issuance pauses. | Promote the Hyderabad standby for the read side; the write side is restored from cross-region snapshots. |

## 5. Partner API protection

- **Keys:**
  - Issued by the state office; shown once; stored as SHA-256 hashes.
  - Can be rotated (two active keys per partner) and revoked instantly.
  - Each key is scoped to verification only.
- **Rate limits:**
  - A per-key budget **charged per certificate checked** (e.g. 5,000/min by default, tuned per contract), plus a per-key concurrency cap of 2 in-flight requests.
  - Over-limit requests get `429` with `Retry-After` and `X-RateLimit-*` headers.
- **Isolation:** the partner traffic pool is a separate deployment with a separate DB pool, so one portal can't slow down another or the public page.
- **Abuse protection:**
  - AWS WAF rate rules per IP, plus bot control on the public page.
  - Requests are capped at 1,000 numbers.
  - Numbers are random and non-enumerable; responses carry no personal data beyond a masked name.
  - We alert on a key with a high not-found ratio, which suggests enumeration.
  - An optional IP allow-list per partner.
- **Webhooks:**
  - Signed with the **Standard Webhooks** scheme (HMAC-SHA256 over `id.timestamp.body`).
  - Partners verify with the official library and reject timestamps older than 5 minutes.
  - Secrets can be rotated (we sign with both during rotation).

## 6. Certificate files and access control

- PDFs are stored in **S3** (private bucket, SSE-KMS, versioning, object lock for audit), under `certificates/<certNo>.pdf`, written once.
- Candidates download through **pre-signed CloudFront URLs** (short-lived), reached from the link in their WhatsApp or SMS message. Re-downloading later requires a phone OTP. Staff access goes through the API with role checks, and every access is logged.
- Corrected certificates get a new object; the old one is kept and marked REPLACED, so nothing is lost.
- The edge files (`/v/*.json`) hold only public, masked data.

## 7. Monitoring and alerting

- **Tracing:**
  - OpenTelemetry in every service. The `traceId` already flows through HTTP headers, event envelopes and logs.
  - Traces go to **Grafana Tempo** (or AWS X-Ray); logs go to **Loki** or CloudWatch as JSON.
- **Metrics** (Prometheus or Grafana Cloud):
  - Request rate, errors and latency per service and per traffic pool.
  - **Outbox age** (oldest unpublished event).
  - **Consumer lag** per group.
  - DLQ size.
  - Issuance backlog.
  - Notifications by state.
  - WhatsApp → SMS fallback rate.
  - Webhook deliveries pending or dead.
  - Rate-limit rejections per partner.
  - Cache hit ratio.
- **Outside-in synthetic checks:** every 30s from 3 locations, verify a known certificate, a known *revoked* certificate (it must say REVOKED), and the partner API.
- **Paging alerts:**
  - A synthetic verification check fails.
  - The revoked-certificate check says VALID.
  - Outbox age > 2 min.
  - Consumer lag > 5 min.
  - The DLQ is not empty.
  - Notifications FAILED > 1%.
  - SLO burn rate on verification (99.99%).
- **Business alerts:** escalated batches and batches stuck past their SLA go to a daily digest for the state office.

## 8. Rough monthly cost (ap-south-1, on-demand list prices, before any discounts)

These are estimates to check in the AWS pricing calculator:

| Item | Sizing | ~USD/month |
|---|---|---|
| EKS control plane | 1 cluster | 75 |
| Compute | ~6 × m7g.large baseline (spot for workers), results-day scale-up for hours only | 350 |
| RDS Postgres | batch+cert db.m7g.large Multi-AZ; verify db.m7g.large Multi-AZ + 2 replicas; notify db.t4g.medium | 900 |
| Broker | MSK 3 × kafka.m7g.large (or Redpanda Cloud serverless, often cheaper at this volume) | 500 |
| ElastiCache | cache.m7g.large + replica | 250 |
| CloudFront + WAF | ~70M requests/month, ~100 GB | 150 |
| S3, KMS, Secrets, NAT, data transfer | | 150 |
| Observability (Grafana Cloud or CloudWatch) | | 150 |
| **Infrastructure total** | | **≈ 2,500** |
| Messaging | 12k certificates/month on WhatsApp, a few on SMS; results-day spikes | provider tariffs; small next to infrastructure |

**Trade-offs:**
- The biggest line items are Multi-AZ databases and the managed broker. Both buy durability and failover, which is exactly what failed last year.
- To save about 40%, a smaller team could run ECS Fargate instead of EKS, use Redpanda serverless instead of MSK, and run the notify DB single-AZ (it can be rebuilt from certificate events).
- **Not** worth cutting: the CDN and the verification read replicas. They are cheap and they are what keeps verification online.

## 9. Known risks for production

- **Broker durability:** Redis Streams (used locally) is replaced by a replicated log (MSK/Redpanda, `acks=all`). We also run an **outbox/inbox reconciler**: a daily job that checks every published event in each producer's log has an inbox entry in each consumer, and re-publishes any that don't.
- **Edge publisher concurrency:** writes go to S3 plus the CloudFront KeyValueStore. Each certificate number is written by a single partition of the consumer group, so per-certificate order is preserved.
- **Signing key compromise:** the key is held in KMS, with a published key ID (`kid`). If it is compromised, rotate the key, re-sign all valid certificates in the background, and add the old key ID to the verify page's distrust list.
