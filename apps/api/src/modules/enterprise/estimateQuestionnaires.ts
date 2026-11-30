import { createHash, randomUUID } from 'node:crypto';
import {
  ApproveEstimateQuestionnaireScope,
  EstimateQuestionnaireList,
  EstimateQuestionnaireOptions,
  EstimateQuestionnaireRecord,
  PrepareEstimateQuestionnaire,
  PreparedEstimateQuestionnaire,
} from '@fieldline/contracts';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { projectEstimateQuestionnaires as questionnaires } from '../../db/schema/enterpriseEstimateQuestionnaire';
import { enterpriseEstimateLines } from '../../db/schema/enterpriseEstimates';
import { enterpriseMediaHomeownerRecipients as recipientGrants } from '../../db/schema/enterpriseMediaHomeowner';
import { requireOrg, tenantTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { auditRequest } from '../../services/audit';
import { checkEnabled, checkProject } from './access';
import {
  QUESTIONNAIRE_LINK_DAYS,
  activeQuestionnaireRecipient,
  approvedQuestions,
  questionnaireDto,
  questionnaireProject,
  questionnaireToken,
  questionnaireTokenHash,
  questionnaireUrl,
  readQuestionnaireResponse,
} from './estimateQuestionnaireData';
import { checkedRevision, lineScope } from './estimates';
import { findActiveHomeownerContact } from './jobsiteHomeownerAccess';
import { approvedTemplateList, templateSnapshot } from './salesEstimateTemplates';

const path = '/enterprise/projects/:projectId/estimates/:revisionId/questionnaires';
const params = z.object({ projectId: z.uuid(), revisionId: z.uuid() });
const staff = {
  permission: 'enterprise_sales:intake',
  rateLimit: { max: 35, timeWindow: '1 minute' },
} as const;
const approver = {
  permission: 'estimate:approve',
  rateLimit: { max: 25, timeWindow: '1 minute' },
} as const;
const tags = ['enterprise'];
const cacheControl = 'private, no-store';
type Scope = z.infer<typeof params> & { orgId: string };

function scopeRows(scope: Scope) {
  return and(questionnaireProject(scope), eq(questionnaires.estimateRevisionId, scope.revisionId));
}

const estimateQuestionnaires: FastifyPluginAsyncZod = async (app) => {
  app.get(
    path + '/options',
    {
      config: staff,
      schema: { tags, params, response: { 200: EstimateQuestionnaireOptions } },
    },
    async (request, reply) => {
      const { orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const options = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        await checkedRevision(tx, scope, scope.revisionId, 'share');
        const [templates, grants] = await Promise.all([
          approvedTemplateList(tx, orgId),
          tx
            .selectDistinctOn([recipientGrants.contactId], {
              id: recipientGrants.contactId,
              active: recipientGrants.active,
            })
            .from(recipientGrants)
            .where(
              and(eq(recipientGrants.orgId, orgId), eq(recipientGrants.projectId, scope.projectId)),
            )
            .orderBy(asc(recipientGrants.contactId), desc(recipientGrants.revision)),
        ]);
        const contacts = await Promise.all(
          grants
            .filter(({ active }) => active)
            .map(({ id }) => findActiveHomeownerContact(tx, orgId, id)),
        );
        return {
          approvedTemplates: templates.flatMap(({ row }) => {
            const snapshot = templateSnapshot(row);
            return snapshot.questions.length
              ? [
                  {
                    id: snapshot.id,
                    name: snapshot.name,
                    revision: snapshot.revision,
                    questionCount: snapshot.questions.length,
                  },
                ]
              : [];
          }),
          recipients: contacts.flatMap((contact) =>
            contact ? [{ id: contact.id, name: contact.displayName }] : [],
          ),
        };
      });
      return reply.header('cache-control', cacheControl).send(options);
    },
  );

  app.get(
    path,
    {
      config: { permission: 'estimate:read' },
      schema: { tags, params, response: { 200: EstimateQuestionnaireList } },
    },
    async (request, reply) => {
      const { orgId, permissions } = requireOrg(request);
      if (!permissions.has('enterprise_sales:intake') && !permissions.has('estimate:approve')) {
        throw problem('forbidden');
      }
      const scope = { orgId, ...request.params };
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, 'share');
        await checkedRevision(tx, scope, scope.revisionId, 'share');
        const rows = await tx
          .select()
          .from(questionnaires)
          .where(scopeRows(scope))
          .orderBy(desc(questionnaires.createdAt), desc(questionnaires.id));
        const items = await Promise.all(
          rows.map(async (row) => questionnaireDto(row, await readQuestionnaireResponse(tx, row))),
        );
        return { items };
      });
      return reply.header('cache-control', cacheControl).send(result);
    },
  );

  app.post(
    path,
    {
      config: staff,
      schema: {
        tags,
        params,
        body: PrepareEstimateQuestionnaire,
        response: { 200: PreparedEstimateQuestionnaire, 201: PreparedEstimateQuestionnaire },
      },
    },
    async (request, reply) => {
      const { userId, orgId } = requireOrg(request);
      const scope = { orgId, ...request.params };
      const expected = parseIfMatch(request);
      const { questionnaireRevisionId, recipientId, clientRequestId } = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([expected, request.body]))
        .digest('hex');
      const secret = request.server.config.session.secret;
      const origin = request.server.config.appOrigin;
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, true);
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'share');
        const recipient = await activeQuestionnaireRecipient(tx, scope, recipientId);
        const [prior] = await tx
          .select()
          .from(questionnaires)
          .where(and(scopeRows(scope), eq(questionnaires.clientRequestId, clientRequestId)));
        if (prior) {
          if (prior.requestHash !== hash || prior.createdByUserId !== userId)
            throw problem('conflict', 'This request already prepared a different questionnaire.');
          const token = questionnaireToken(secret, prior);
          const shareUrl =
            prior.expiresAt > new Date() &&
            prior.recipientGrantId === recipient?.grant.id &&
            questionnaireTokenHash(token) === prior.tokenHash
              ? questionnaireUrl(origin, prior.projectId, token)
              : null;
          return {
            created: false,
            row: {
              ...questionnaireDto(prior, await readQuestionnaireResponse(tx, prior)),
              shareUrl,
            },
          };
        }
        assertRevision(revision.revision, expected);
        if (revision.status === 'superseded')
          throw problem('conflict', 'Choose a current estimate revision.');
        if (!recipient)
          throw problem('not_found', 'Select a contact with an active homeowner project grant.');
        const approvals = await approvedTemplateList(tx, orgId);
        const template = approvals.find(({ row }) => row.id === questionnaireRevisionId);
        if (!template)
          throw problem('not_found', 'Select an active approved questionnaire revision.');
        const snapshot = templateSnapshot(template.row);
        const questions = approvedQuestions(snapshot.questions);
        const id = randomUUID();
        const token = questionnaireToken(secret, { orgId, projectId: scope.projectId, id });
        const [row] = await tx
          .insert(questionnaires)
          .values({
            id,
            orgId,
            projectId: scope.projectId,
            estimateRevisionId: scope.revisionId,
            questionnaireRevisionId,
            recipientId,
            recipientGrantId: recipient.grant.id,
            recipientName: recipient.contact.displayName,
            name: snapshot.name,
            questions,
            tokenHash: questionnaireTokenHash(token),
            expiresAt: new Date(Date.now() + QUESTIONNAIRE_LINK_DAYS * 86_400_000),
            createdByUserId: userId,
            clientRequestId,
            requestHash: hash,
          })
          .returning();
        if (!row) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'estimating.questionnaire_prepared',
          resourceType: 'project_estimate_questionnaire',
          resourceId: row.id,
          after: { estimateRevisionId: scope.revisionId, questionnaireRevisionId, recipientId },
        });
        await enqueue(tx, {
          orgId,
          task: 'estimating.questionnaire_prepared',
          aggregateType: 'project_estimate_questionnaire',
          aggregateId: row.id,
          payload: {
            projectId: scope.projectId,
            estimateRevisionId: scope.revisionId,
            questionnaireId: row.id,
          },
          correlationId: request.id,
          jobKey: 'estimating.questionnaire_prepared:' + row.id,
        });
        return {
          created: true,
          row: {
            ...questionnaireDto(row),
            shareUrl: questionnaireUrl(origin, row.projectId, token),
          },
        };
      });
      setEtag(reply, result.row.revision);
      return reply
        .header('cache-control', cacheControl)
        .code(result.created ? 201 : 200)
        .send(result.row);
    },
  );

  app.post(
    path + '/:questionnaireId/complete',
    {
      config: approver,
      schema: {
        tags,
        params: params.extend({ questionnaireId: z.uuid() }),
        body: ApproveEstimateQuestionnaireScope,
        response: { 200: EstimateQuestionnaireRecord },
      },
    },
    async (request, reply) => {
      const { orgId, userId } = requireOrg(request);
      const { questionnaireId, ...project } = request.params;
      const scope = { orgId, ...project };
      const expected = parseIfMatch(request);
      const body = request.body;
      const hash = createHash('sha256')
        .update(JSON.stringify([expected, body]))
        .digest('hex');
      const result = await tenantTx(request, async (tx) => {
        await checkEnabled(tx, orgId);
        await checkProject(tx, orgId, scope.projectId, true);
        const { revision } = await checkedRevision(tx, scope, scope.revisionId, 'share');
        const match = and(scopeRows(scope), eq(questionnaires.id, questionnaireId));
        const [row] = await tx.select().from(questionnaires).where(match).for('update');
        if (!row) throw problem('not_found');
        const response = await readQuestionnaireResponse(tx, row);
        if (row.completedAt) {
          if (
            row.completedByUserId === userId &&
            row.completionRequestId === body.clientRequestId &&
            row.completionRequestHash === hash
          )
            return questionnaireDto(row, response);
          throw problem('conflict', 'The questionnaire scope was already released.');
        }
        assertRevision(row.revision, expected);
        if (revision.status === 'superseded')
          throw problem('conflict', 'Choose a current estimate revision.');
        if ((response?.id ?? null) !== body.responseRevisionId)
          throw problem('precondition_failed', 'Review the latest questionnaire response.');
        if (
          (response?.missingRequiredKeys.length ?? row.questions.length) &&
          !body.missingRequiredException
        )
          throw problem(
            'conflict',
            'Resolve required answers or record an explicit reason to release the scope.',
          );
        const selectedIds = body.suggestions.map(({ estimateLineId }) => estimateLineId);
        const lines = selectedIds.length
          ? await tx
              .select({
                id: enterpriseEstimateLines.id,
                description: enterpriseEstimateLines.description,
              })
              .from(enterpriseEstimateLines)
              .where(
                and(
                  lineScope(scope, scope.revisionId),
                  inArray(enterpriseEstimateLines.id, selectedIds),
                ),
              )
          : [];
        const byLine = new Map(lines.map((line) => [line.id, line.description]));
        const byAnswer = new Map(response?.answers.map(({ key, value }) => [key, value]));
        const scopeSuggestions = body.suggestions.map(({ questionKey, estimateLineId }) => {
          const answer = byAnswer.get(questionKey);
          const estimateLineLabel = byLine.get(estimateLineId);
          if (!answer || !estimateLineLabel)
            throw problem(
              'validation_failed',
              'Link an answered question to a line in this estimate revision.',
            );
          return { questionKey, answer, estimateLineId, estimateLineLabel };
        });
        const [completed] = await tx
          .update(questionnaires)
          .set({
            revision: expected + 1,
            completedAt: new Date(),
            completedByUserId: userId,
            completionReason: body.reason,
            missingRequiredException: body.missingRequiredException ?? null,
            scopeSuggestions,
            completionRequestId: body.clientRequestId,
            completionRequestHash: hash,
          })
          .where(match)
          .returning();
        if (!completed) throw problem('internal');
        await auditRequest(request, tx, {
          orgId,
          action: 'estimating.questionnaire_scope_released',
          resourceType: 'project_estimate_questionnaire',
          resourceId: questionnaireId,
          reason: body.reason,
          after: {
            estimateRevisionId: scope.revisionId,
            responseRevisionId: response?.id,
            missingRequiredKeys:
              response?.missingRequiredKeys ?? row.questions.map(({ key }) => key),
            missingRequiredException: body.missingRequiredException,
            scopeSuggestionCount: scopeSuggestions.length,
          },
        });
        await enqueue(tx, {
          orgId,
          task: 'estimating.questionnaire_scope_released',
          aggregateType: 'project_estimate_questionnaire',
          aggregateId: row.id,
          payload: {
            projectId: scope.projectId,
            estimateRevisionId: scope.revisionId,
            questionnaireId: row.id,
          },
          correlationId: request.id,
          jobKey: 'estimating.questionnaire_scope_released:' + row.id,
        });
        return questionnaireDto(completed, response);
      });
      setEtag(reply, result.revision);
      return reply.header('cache-control', cacheControl).send(result);
    },
  );
};

export default estimateQuestionnaires;
