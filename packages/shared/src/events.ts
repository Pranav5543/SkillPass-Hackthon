import { randomUUID } from 'node:crypto';

export interface EventEnvelope<P = any> {
  eventId: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  /** Monotonic per aggregate. Consumers ignore versions they have already applied. */
  aggregateVersion: number;
  occurredAt: string;
  traceId: string;
  actor?: string | null;
  payload: P;
}

export const Streams = {
  batch: 'events.batch',
  certificate: 'events.certificate',
} as const;

export const EventTypes = {
  BatchSubmitted: 'BatchSubmitted',
  BatchStageAdvanced: 'BatchStageAdvanced',
  BatchApproved: 'BatchApproved',
  BatchRejected: 'BatchRejected',
  BatchSentBack: 'BatchSentBack',
  BatchEscalated: 'BatchEscalated',
  RuleVersionPublished: 'RuleVersionPublished',
  CertificateIssued: 'CertificateIssued',
  CertificateRevoked: 'CertificateRevoked',
  CertificateReplaced: 'CertificateReplaced',
  CorrectionRequested: 'CorrectionRequested',
  CorrectionRejected: 'CorrectionRejected',
} as const;

export function makeEvent<P>(e: Omit<EventEnvelope<P>, 'eventId' | 'occurredAt'> & { eventId?: string }): EventEnvelope<P> {
  return { eventId: e.eventId ?? randomUUID(), occurredAt: new Date().toISOString(), ...e };
}
