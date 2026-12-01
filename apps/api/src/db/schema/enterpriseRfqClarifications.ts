import { integer, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

const suite = pgSchema('enterprise_suite');
const scope = () => ({
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  packageId: uuid('package_id').notNull(),
});
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const receipt = () => ({
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
});

export const enterpriseRfqClarifications = suite.table('bid_rfq_clarifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  invitationId: uuid('invitation_id'),
  responseId: uuid('response_id'),
  visibility: text('visibility').$type<'private' | 'all'>().notNull(),
  question: text('question').notNull(),
  reviewReason: varchar('review_reason', { length: 700 }),
  createdByUserId: uuid('created_by_user_id').notNull(),
  createdAt: createdAt(),
  ...receipt(),
});

export const enterpriseRfqClarificationReplies = suite.table('bid_rfq_clarification_replies', {
  id: uuid('id').primaryKey().defaultRandom(),
  ...scope(),
  clarificationId: uuid('clarification_id').notNull(),
  revision: integer('revision').notNull(),
  author: text('author').$type<'buyer' | 'vendor'>().notNull(),
  message: text('message').notNull(),
  buyerUserId: uuid('buyer_user_id'),
  createdAt: createdAt(),
  ...receipt(),
});
