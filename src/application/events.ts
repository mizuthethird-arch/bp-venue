import { createAudit, createOutbox, type Outbox } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { insertAuditEntry } from '../infrastructure/audit.repository.js';

/** The staff member making a change, as read from the verified access token. */
export interface Actor {
  venueId: string;
  staffId: string;
  name: string;
  requestId: string;
}

export function outboxOf(actor: Actor): Outbox {
  return createOutbox({ producer: 'venue', venueId: actor.venueId });
}

/** Writes the audit entry of a venue change on the transaction of the change. */
export async function audit(
  tx: PoolConnection,
  actor: Actor,
  action: string,
  data: Record<string, string>,
): Promise<void> {
  const entry = {
    actor_id: actor.staffId,
    action,
    entity: 'venue',
    entity_id: actor.venueId,
    data,
    request_id: actor.requestId,
  };
  await createAudit(outboxOf(actor))(tx, { actor_kind: 'staff', ...entry });
  await insertAuditEntry(tx, { venue_id: actor.venueId, ...entry });
}

/** The before and after values of a change, as the audit log keeps them. */
export function beforeAndAfter(before: unknown, after: unknown): Record<string, string> {
  return { before: JSON.stringify(before), after: JSON.stringify(after) };
}
