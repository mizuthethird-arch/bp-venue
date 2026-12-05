import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import { insertDemoCode, listDemoCodes, useDemoCode, type DemoCode } from '../infrastructure/demo-codes.repository.js';
import { audit, beforeAndAfter, type Actor } from './events.js';

export interface DemoCodeInput {
  label: string | null;
  maxUses: number | null;
  expiresAt: Date | null;
}

export interface DemoCodesService {
  list(venueId: string): Promise<DemoCode[]>;
  /** The answer is the only place the code itself ever appears. */
  create(actor: Actor, input: DemoCodeInput): Promise<DemoCode & { code: string }>;
  /** Uses a code once. False when it is unknown, spent, expired or the venue is not in demo mode. */
  redeem(venueId: string, code: string): Promise<boolean>;
}

function hashOf(code: string): Buffer {
  return createHash('sha256').update(code.trim().toUpperCase()).digest();
}

/** Test codes that mark orders as demo. Only their hashes are stored. */
export function createDemoCodesService(deps: { pool: DbPool; now?: () => Date }): DemoCodesService {
  const { pool } = deps;
  const now = deps.now ?? ((): Date => new Date());

  return {
    list(venueId) {
      return listDemoCodes(pool, venueId);
    },

    async create(actor, input) {
      const code = randomBytes(6).toString('hex').toUpperCase();
      const created = {
        id: randomUUID(),
        label: input.label,
        max_uses: input.maxUses,
        uses: 0,
        expires_at: input.expiresAt?.toISOString() ?? null,
        created_at: now().toISOString(),
      };
      await withTransaction(pool, async (tx) => {
        await insertDemoCode(tx, {
          id: created.id,
          venueId: actor.venueId,
          codeHash: hashOf(code),
          label: input.label,
          maxUses: input.maxUses,
          expiresAt: input.expiresAt,
          createdAt: new Date(created.created_at),
        });
        await audit(tx, actor, 'venue.demo_code_created', beforeAndAfter(null, created));
      });
      return { ...created, code };
    },

    redeem(venueId, code) {
      return useDemoCode(pool, venueId, hashOf(code), now());
    },
  };
}
