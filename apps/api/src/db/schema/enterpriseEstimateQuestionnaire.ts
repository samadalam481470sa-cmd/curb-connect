import { integer, jsonb, pgSchema, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type {
  EstimateQuestionnaireAnswerSet,
  EstimateQuestionnaireScopeSuggestion,
  TemplateQuestion,
} from '@fieldline/contracts';
import type { z } from 'zod';

const suite = pgSchema('enterprise_suite');

export const projectEstimateQuestionnaires = suite.table('project_estimate_questionnaires', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull(),
  projectId: uuid('project_id').notNull(),
  estimateRevisionId: uuid('estimate_revision_id').notNull(),
  questionnaireRevisionId: uuid('questionnaire_revision_id').notNull(),
  recipientId: uuid('recipient_id').notNull(),
  recipientGrantId: uuid('recipient_grant_id').notNull(),
  recipientName: text('recipient_name').notNull(),
  name: text('name').notNull(),
  questions: jsonb('questions').$type<TemplateQuestion[]>().notNull(),
  revision: integer('revision').notNull().default(1),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdByUserId: uuid('created_by_user_id').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  requestHash: varchar('request_hash', { length: 64 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  completedByUserId: uuid('completed_by_user_id'),
  completionReason: text('completion_reason'),
  missingRequiredException: text('missing_required_exception'),
  scopeSuggestions: jsonb('scope_suggestions')
    .$type<z.infer<typeof EstimateQuestionnaireScopeSuggestion>[]>()
    .notNull()
    .default([]),
  completionRequestId: uuid('completion_request_id'),
  completionRequestHash: varchar('completion_request_hash', { length: 64 }),
});

export const projectEstimateQuestionnaireResponses = suite.table(
  'project_estimate_questionnaire_responses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    projectId: uuid('project_id').notNull(),
    questionnaireId: uuid('questionnaire_id').notNull(),
    revision: integer('revision').notNull(),
    answers: jsonb('answers').$type<z.infer<typeof EstimateQuestionnaireAnswerSet>>().notNull(),
    missingRequiredKeys: text('missing_required_keys').array().notNull(),
    clientRequestId: uuid('client_request_id').notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
  },
);
