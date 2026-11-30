import { and, eq, gt, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import { enterpriseSettings } from '../../db/schema/enterprise';
import {
  projectEstimateQuestionnaires as questionnaires,
  projectEstimateQuestionnaireResponses as answers,
} from '../../db/schema/enterpriseEstimateQuestionnaire';
import { memberships, permissionOverrides } from '../../db/schema/team';
import type { Tx } from '../../db/runtime';
import { notify } from '../../services/notifications';

export const QuestionnaireEvent = z.object({
  projectId: z.uuid(),
  questionnaireId: z.uuid(),
  estimateRevisionId: z.uuid(),
  responseId: z.uuid().optional(),
});
const labels = {
  prepared: 'Homeowner questionnaire link prepared',
  answers_submitted: 'Homeowner questionnaire answers ready for review',
  scope_released: 'Homeowner questionnaire scope released',
};

export async function notifyQuestionnaireEvent(
  tx: Tx,
  orgId: string,
  eventId: string,
  event: z.infer<typeof QuestionnaireEvent>,
  phase: keyof typeof labels,
) {
  const { questionnaireId, projectId, estimateRevisionId, responseId } = event;
  if (phase === 'answers_submitted') {
    if (!responseId) return;
    const [answer] = await tx
      .select({ id: answers.id })
      .from(answers)
      .where(
        and(
          eq(answers.orgId, orgId),
          eq(answers.projectId, projectId),
          eq(answers.questionnaireId, questionnaireId),
          eq(answers.id, responseId),
        ),
      );
    if (!answer) return;
  }
  const deny = tx
    .select({ id: permissionOverrides.id })
    .from(permissionOverrides)
    .where(
      and(
        eq(permissionOverrides.orgId, orgId),
        eq(permissionOverrides.membershipId, memberships.id),
        eq(permissionOverrides.effect, 'deny'),
        eq(permissionOverrides.action, 'enterprise_sales:intake'),
        or(isNull(permissionOverrides.expiresAt), gt(permissionOverrides.expiresAt, new Date())),
      ),
    );
  const [recipient] = await tx
    .select({ membershipId: memberships.id })
    .from(questionnaires)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, orgId), eq(enterpriseSettings.enabled, true)),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, questionnaires.createdByUserId),
        eq(memberships.status, 'active'),
        notExists(deny),
      ),
    )
    .where(
      and(
        eq(questionnaires.orgId, orgId),
        eq(questionnaires.id, questionnaireId),
        eq(questionnaires.projectId, projectId),
        eq(questionnaires.estimateRevisionId, estimateRevisionId),
      ),
    );
  if (!recipient) return;
  await notify(tx, {
    orgId,
    recipientMembershipId: recipient.membershipId,
    title: labels[phase],
    category: 'system',
    link: '/enterprise/projects/' + projectId + '/estimate',
    dedupeKey: 'estimating.questionnaire_' + phase + ':' + (responseId ?? questionnaireId),
    channels: ['in_app'],
    correlationId: eventId,
  });
}
