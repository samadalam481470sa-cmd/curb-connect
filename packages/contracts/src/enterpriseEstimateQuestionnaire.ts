import { z } from 'zod';
import { TemplateQuestionSchema } from './templates';

const id = z.uuid();
const revision = z.number().int().positive();
const reason = z.string().trim().min(3).max(1000);
const key = TemplateQuestionSchema.shape.key;
const answer = z.strictObject({
  key,
  value: z.string().trim().max(3000).nullable(),
});
export const EstimateQuestionnaireAnswerSet = z
  .array(answer)
  .max(100)
  .refine(
    (items) => items.length === new Set(items.map(({ key }) => key)).size,
    'Answer each question once.',
  );
export const PrepareEstimateQuestionnaire = z.strictObject({
  questionnaireRevisionId: id,
  recipientId: id,
  clientRequestId: id,
});
export const EstimateQuestionnaireOptions = z.object({
  approvedTemplates: z.array(
    z.object({ id, name: z.string(), revision, questionCount: z.number().int().positive() }),
  ),
  recipients: z.array(z.object({ id, name: z.string() })),
});
export const EstimateQuestionnaireResponses = z.object({
  id,
  revision,
  answers: EstimateQuestionnaireAnswerSet,
  missingRequiredKeys: z.array(key),
  submittedAt: z.iso.datetime(),
});
export const EstimateQuestionnaireScopeSuggestion = z.object({
  questionKey: key,
  answer: z.string(),
  estimateLineId: id,
  estimateLineLabel: z.string(),
});
export const EstimateQuestionnaireRecord = z.object({
  id,
  estimateRevisionId: id,
  questionnaireRevisionId: id,
  name: z.string(),
  recipientId: id,
  recipientName: z.string(),
  revision,
  state: z.enum(['awaiting_answers', 'review_required', 'released']),
  questions: z.array(TemplateQuestionSchema).min(1).max(100),
  currentResponse: EstimateQuestionnaireResponses.nullable(),
  scopeSuggestions: z.array(EstimateQuestionnaireScopeSuggestion),
  completionReason: z.string().nullable(),
  missingRequiredException: z.string().nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export const EstimateQuestionnaireList = z.object({ items: z.array(EstimateQuestionnaireRecord) });
export const PreparedEstimateQuestionnaire = EstimateQuestionnaireRecord.extend({
  shareUrl: z.url().nullable(),
});
export const ApproveEstimateQuestionnaireScope = z.strictObject({
  responseRevisionId: id.nullable(),
  reason,
  missingRequiredException: reason.optional(),
  suggestions: z
    .array(z.strictObject({ questionKey: key, estimateLineId: id }))
    .max(100)
    .refine(
      (items) => items.length === new Set(items.map(({ questionKey }) => questionKey)).size,
      'Link each answered question once.',
    )
    .default([]),
  clientRequestId: id,
});

export const HomeownerEstimateQuestionnaireAccess = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const HomeownerEstimateQuestionnaireView = EstimateQuestionnaireRecord.pick({
  name: true,
  revision: true,
  expiresAt: true,
  questions: true,
  currentResponse: true,
  state: true,
}).extend({
  projectName: z.string(),
  companyName: z.string(),
});
export const AnswerHomeownerEstimateQuestionnaire = HomeownerEstimateQuestionnaireAccess.extend({
  answers: EstimateQuestionnaireAnswerSet,
  clientRequestId: id,
});
