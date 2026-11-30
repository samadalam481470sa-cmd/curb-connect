import { createHash, createHmac } from 'node:crypto';
import {
  type EstimateQuestionnaireAnswerSet,
  type EstimateQuestionnaireRecord,
  TemplateQuestionSchema,
  type TemplateQuestion,
} from '@fieldline/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  projectEstimateQuestionnaires as questionnaires,
  projectEstimateQuestionnaireResponses as responses,
} from '../../db/schema/enterpriseEstimateQuestionnaire';
import type { Tx } from '../../db/runtime';
import { problem } from '../../http/problem';
import { findActiveHomeownerContact, latestHomeownerRecipient } from './jobsiteHomeownerAccess';

type Answers = z.infer<typeof EstimateQuestionnaireAnswerSet>;
export type Questionnaire = typeof questionnaires.$inferSelect;
type Response = typeof responses.$inferSelect;
type Project = Pick<Questionnaire, 'orgId' | 'projectId'>;
export const QUESTIONNAIRE_LINK_DAYS = 7;

export function questionnaireProject(scope: Project) {
  return and(eq(questionnaires.orgId, scope.orgId), eq(questionnaires.projectId, scope.projectId));
}
export function questionnaireResponseScope(row: Questionnaire) {
  return and(
    eq(responses.orgId, row.orgId),
    eq(responses.projectId, row.projectId),
    eq(responses.questionnaireId, row.id),
  );
}
export function questionnaireToken(
  secret: string,
  row: Pick<Questionnaire, 'id' | 'orgId' | 'projectId'>,
) {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['estimate-questionnaire', row.orgId, row.projectId, row.id]))
    .digest('base64url');
}
export function questionnaireTokenHash(token: string) {
  return createHash('sha256')
    .update('estimate-questionnaire-access:' + token)
    .digest('hex');
}
export function questionnaireUrl(origin: string, projectId: string, token: string) {
  const url = new URL('/portal/homeowner/projects/' + projectId + '/questionnaires', origin);
  url.hash = new URLSearchParams({ t: token }).toString();
  return url.href;
}

export async function activeQuestionnaireRecipient(tx: Tx, scope: Project, recipientId: string) {
  const [contact, grant] = await Promise.all([
    findActiveHomeownerContact(tx, scope.orgId, recipientId),
    latestHomeownerRecipient(tx, scope, recipientId),
  ]);
  return contact && grant?.active ? { contact, grant } : undefined;
}

export async function readQuestionnaireResponse(tx: Tx, row: Questionnaire) {
  const [response] = await tx
    .select()
    .from(responses)
    .where(questionnaireResponseScope(row))
    .orderBy(desc(responses.revision))
    .limit(1);
  return response;
}

export function questionnaireDto(
  row: Questionnaire,
  response?: Response,
): z.infer<typeof EstimateQuestionnaireRecord> {
  return {
    id: row.id,
    estimateRevisionId: row.estimateRevisionId,
    questionnaireRevisionId: row.questionnaireRevisionId,
    name: row.name,
    recipientId: row.recipientId,
    recipientName: row.recipientName,
    revision: row.revision,
    state: row.completedAt ? 'released' : response ? 'review_required' : 'awaiting_answers',
    questions: row.questions,
    currentResponse: response
      ? {
          id: response.id,
          revision: response.revision,
          answers: response.answers,
          missingRequiredKeys: response.missingRequiredKeys,
          submittedAt: response.submittedAt.toISOString(),
        }
      : null,
    completionReason: row.completionReason,
    missingRequiredException: row.missingRequiredException,
    scopeSuggestions: row.scopeSuggestions,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

export function approvedQuestions(questions: unknown) {
  const parsed = z.array(TemplateQuestionSchema).min(1).max(100).safeParse(questions);
  if (
    !parsed.success ||
    new Set(parsed.data.map(({ key }) => key)).size !== parsed.data.length ||
    parsed.data.some(
      (question) =>
        question.kind === 'choice' &&
        (!question.choices?.length || new Set(question.choices).size !== question.choices.length),
    )
  ) {
    throw problem(
      'validation_failed',
      'Choose a published questionnaire with valid distinct questions and choices.',
    );
  }
  return parsed.data;
}

export function checkedResponses(questions: TemplateQuestion[], draft: Answers) {
  const known = new Map(questions.map((question) => [question.key, question]));
  const reviewed = new Map<string, string>();
  for (const { key, value } of draft) {
    const question = known.get(key);
    if (!question)
      throw problem('validation_failed', 'Answer questions from this exact questionnaire.');
    if (!value) continue;
    if (
      (question.kind === 'choice' && !question.choices?.includes(value)) ||
      (question.kind === 'yes_no' && value !== 'yes' && value !== 'no')
    ) {
      throw problem('validation_failed', 'Choose a listed response for ' + question.prompt + '.');
    }
    reviewed.set(key, value);
  }
  const missingRequiredKeys: string[] = [];
  const answers: Answers = [];
  for (const { key } of questions) {
    const value = reviewed.get(key);
    if (value === undefined) missingRequiredKeys.push(key);
    else answers.push({ key, value });
  }
  return { answers, missingRequiredKeys };
}
