import { createHash } from 'node:crypto';
import { RfqClarificationThread, type ReplyToRfqClarification } from '@fieldline/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../db/runtime';
import {
  enterpriseRfqClarificationReplies as replies,
  type enterpriseRfqClarifications as threads,
} from '../../db/schema/enterpriseRfqClarifications';
import { problem } from '../../http/problem';
import { assertRevision } from '../../http/revision';
import type { DeliveryScope } from './rfqDeliveryData';

export type Thread = typeof threads.$inferSelect;
type Reply = typeof replies.$inferSelect;
export type ThreadReply = z.infer<typeof ReplyToRfqClarification>;

export function clarificationWhere(table: typeof threads | typeof replies, scope: DeliveryScope) {
  return and(
    eq(table.orgId, scope.orgId),
    eq(table.projectId, scope.projectId),
    eq(table.packageId, scope.packageId),
  );
}

export function clarificationDto(thread: Thread, messages: Reply[]) {
  const { id, visibility, question, createdAt } = thread;
  return RfqClarificationThread.parse({
    id,
    visibility,
    askedBy: thread.createdByUserId ? 'buyer' : 'vendor',
    question,
    createdAt: createdAt.toISOString(),
    revision: messages.at(-1)?.revision ?? 1,
    replies: messages.map(({ id, revision, author, message, createdAt }) => ({
      id,
      revision,
      author,
      message,
      createdAt: createdAt.toISOString(),
    })),
  });
}

export function clarificationReplies(tx: Tx, scope: DeliveryScope, ids: string[]) {
  return tx
    .select()
    .from(replies)
    .where(and(clarificationWhere(replies, scope), inArray(replies.clarificationId, ids)))
    .orderBy(asc(replies.revision));
}

export function clarificationHash(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export async function addClarificationReply(
  tx: Tx,
  scope: DeliveryScope,
  thread: Thread,
  input: ThreadReply,
  actor: { author: 'buyer'; userId: string } | { author: 'vendor'; userId: null },
) {
  const lockKey = 'enterprise-rfq-clarification:' + thread.id;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
  const current = await clarificationReplies(tx, scope, [thread.id]);
  const requestHash = clarificationHash(input);
  const prior = current.find(
    (reply) => reply.author === actor.author && reply.clientRequestId === input.clientRequestId,
  );
  if (prior) {
    if (prior.requestHash !== requestHash || prior.buyerUserId !== actor.userId)
      throw problem('conflict', 'This request already recorded a different reply.');
    return { created: false as const, thread: clarificationDto(thread, current), reply: prior };
  }
  assertRevision(current.at(-1)?.revision ?? 1, input.expectedRevision);
  const [reply] = await tx
    .insert(replies)
    .values({
      orgId: scope.orgId,
      projectId: scope.projectId,
      packageId: scope.packageId,
      clarificationId: thread.id,
      clientRequestId: input.clientRequestId,
      requestHash,
      message: input.message,
      revision: input.expectedRevision + 1,
      author: actor.author,
      buyerUserId: actor.userId,
    })
    .returning();
  if (!reply) throw problem('internal');
  return { created: true as const, thread: clarificationDto(thread, [...current, reply]), reply };
}
