# Event catalogue and partner webhooks

## Envelope (every event)

```json
{
  "eventId": "2c0b6a7e-…",            // unique; consumers de-duplicate on it (inbox table)
  "type": "CertificateRevoked",
  "aggregateType": "certificate",
  "aggregateId": "NSM-26-7K3Q-M9XD",
  "aggregateVersion": 2,               // per aggregate, increasing; projections only move forward
  "occurredAt": "2026-11-28T09:12:44.120Z",
  "traceId": "b51d…",                  // from the HTTP request that caused it
  "actor": "state-admin",              // who did it ("officer-x for officer-y" when delegated, "system:issuer" for workers)
  "payload": { … }
}
```

**Transport:** Redis Streams locally (Kafka-compatible log in production). Each event is a stream entry with one field, `event`, holding the JSON. Each consuming service uses its own consumer group.

**Guarantees:**
- Delivery is at least once.
- The effect happens exactly once (transactional inbox).
- Order holds per aggregate (by version), not globally.

| Stream | Consumer groups |
|---|---|
| `events.batch` | `certificate` |
| `events.certificate` | `verification`, `edge-publisher`, `notification` |
| `<stream>.dlq` | operators (messages that failed 5 times) |

## batch-workflow → `events.batch`

| Type | Payload |
|---|---|
| `RuleVersionPublished` | `{ courseId, version, criteria: [{ id, label, logic }] }` (aggregate = course) |
| `BatchSubmitted` | `{ batchId, round, ruleVersion, candidates }` |
| `BatchStageAdvanced` | `{ batchId, from: "DISTRICT", to: "QUALITY" \| "STATE" }` |
| `BatchSentBack` / `BatchRejected` | `{ batchId, stage, reason }` |
| `BatchEscalated` | `{ batchId, stage, districtId, dueAt, escalateTo }` (raised by the SLA escalator) |
| `CandidateOverridden` | `{ batchId, candidateRef, reason }` (state office only) |
| `BatchApproved` | `{ batchId, courseId, courseName, centreId, districtId, ruleVersion, ruleVersionId, candidates: [{ candidateRef, name, phone, attendancePct, marks, override }] }` |

## certificate → `events.certificate`

| Type | Version | Payload |
|---|---|---|
| `CertificateIssued` | 1 | `{ certNo, status: "VALID", candidateRef, name, phone, courseId, courseName, batchId, ruleVersion, override, replaces, issuedAt, downloadPath }` |
| `CertificateRevoked` | n+1 | `{ certNo, status: "REVOKED", reason, revokedAt, courseId, courseName, name, issuedAt }` |
| `CertificateReplaced` | n+1 | `{ certNo, status: "REPLACED", replacedBy, correctionId, courseId, courseName, name, issuedAt }` |
| `CorrectionRequested` | 1 | `{ correctionId, certNo, from, to }` (aggregate = correction) |
| `CorrectionRejected` | 2 | `{ correctionId, reason }` |

`Revoked` and `Replaced` repeat the display fields, so a consumer that receives one *before* the `Issued` event (out of order) can still build a correct row.

**Privacy:** `phone` appears only in `CertificateIssued`, which goes only to internal consumers. Verification stores no phone numbers, and the edge files hold masked names.

---

## Partner webhooks

A partner that checked a certificate through `POST /partner/verify` is subscribed to it. If that certificate is later cancelled or replaced, we send:

```http
POST <partner webhook URL>
content-type: application/json
webhook-id: 5f1e…            (same value on every retry: use it to de-duplicate)
webhook-timestamp: 1795850000
webhook-signature: v1,K5oZ…  (space-separated list during secret rotation)

{ "type": "certificate.revoked",
  "timestamp": "2026-11-28T09:12:44.120Z",
  "data": { "certNo": "NSM-26-7K3Q-M9XD", "status": "REVOKED", "replacedBy": null, "reason": "forged documents" } }
```

`type` is `certificate.revoked` or `certificate.replaced`. For `replaced`, `data.replacedBy` holds the new certificate number.

**Retries:** any non-2xx response or a timeout (3s) is retried with exponential backoff (1s, 2s, 4s … capped at 1h) for **72 hours**, then marked `DEAD` and raised to operators.

### Verifying the signature

We follow the [Standard Webhooks](https://www.standardwebhooks.com/) spec, so official libraries exist for JavaScript, Python, Go, Java, Ruby, PHP and Rust:

```js
import { Webhook } from 'standardwebhooks';
const wh = new Webhook(process.env.SKILLPASS_WEBHOOK_SECRET); // "whsec_..."
app.post('/skillpass-hook', express.raw({ type: 'application/json' }), (req, res) => {
  try {
    const event = wh.verify(req.body.toString(), req.headers);  // throws if forged or older than 5 min
    // de-duplicate on req.headers['webhook-id'], then act on event
    res.sendStatus(204);
  } catch { res.sendStatus(401); }
});
```

To verify manually:
1. Build the signed content `"<webhook-id>.<webhook-timestamp>.<raw body>"`.
2. Compute HMAC-SHA256 over it, using the base64-decoded part of the secret after `whsec_`.
3. Base64-encode the result and compare it, in constant time, with each `v1,<sig>` entry.
4. Reject timestamps more than 5 minutes from now.
