import { createHash } from 'node:crypto';
import {
  AnswerHomeownerEstimateQuestionnaire,
  HomeownerEstimateQuestionnaireAccess,
  HomeownerEstimateQuestionnaireView,
} from '@fieldline/contracts';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { enterpriseProjects, enterpriseSettings } from '../../db/schema/enterprise';
import {
  projectEstimateQuestionnaires as questionnaires,
  projectEstimateQuestionnaireResponses as responses,
} from '../../db/schema/enterpriseEstimateQuestionnaire';
import { organizations } from '../../db/schema/orgs';
import type { Tx } from '../../db/runtime';
import { platformTx } from '../../http/context';
import { problem } from '../../http/problem';
import { assertRevision, parseIfMatch, setEtag } from '../../http/revision';
import { enqueue } from '../../jobs/outbox';
import { auditRequest } from '../../services/audit';
import {
  activeQuestionnaireRecipient,
  checkedResponses,
  questionnaireDto,
  questionnaireResponseScope,
  questionnaireTokenHash,
  readQuestionnaireResponse,
} from '../enterprise/estimateQuestionnaireData';

const path = '/portal/homeowner/projects/:projectId/questionnaires';
const params = z.object({ projectId: z.uuid() });
const config = { auth: 'none', rateLimit: { max: 25, timeWindow: '1 minute' } } as const;
const response = { 200: HomeownerEstimateQuestionnaireView };
const tags = ['portal'];

async function byToken(tx: Tx, projectId: string, token: string, lock?: boolean) {
  const query = tx
    .select()
    .from(questionnaires)
    .where(
      and(
        eq(questionnaires.projectId, projectId),
        eq(questionnaires.tokenHash, questionnaireTokenHash(token)),
        gt(questionnaires.expiresAt, new Date()),
      ),
    );
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw problem('not_found');
  return row;
}

async function validated(tx: Tx, projectId: string, token: string, lock?: boolean) {
  const base = await byToken(tx, projectId, token);
  const [project] = await tx
    .select({ id: enterpriseProjects.id, projectName: enterpriseProjects.name })
    .from(enterpriseProjects)
    .where(and(eq(enterpriseProjects.orgId, base.orgId), eq(enterpriseProjects.id, projectId)))
    .for('share');
  const [org] = await tx
    .select({ companyName: organizations.displayName })
    .from(organizations)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, organizations.id), eq(enterpriseSettings.enabled, true)),
    )
    .where(and(eq(organizations.id, base.orgId), eq(organizations.status, 'active')));
  const row = lock ? await byToken(tx, projectId, token, true) : base;
  const recipient = await activeQuestionnaireRecipient(tx, row, row.recipientId);
  if (!project || !org || recipient?.grant.id !== row.recipientGrantId) throw problem('not_found');
  return { row, projectName: project.projectName, companyName: org.companyName };
}

type Row = Awaited<ReturnType<typeof byToken>>;
type Answer = Awaited<ReturnType<typeof readQuestionnaireResponse>>;
function view(scope: { row: Row; projectName: string; companyName: string }, answer?: Answer) {
  const { name, revision, expiresAt, questions, currentResponse, state } = questionnaireDto(
    scope.row,
    answer,
  );
  return {
    name,
    revision,
    expiresAt,
    questions,
    currentResponse,
    state,
    projectName: scope.projectName,
    companyName: scope.companyName,
  };
}

const homeownerEstimateQuestionnaires: FastifyPluginAsyncZod = async (app) => {
  app.post(
    path,
    {
      config,
      schema: { tags, params, body: HomeownerEstimateQuestionnaireAccess, response },
    },
    async (request, reply) => {
      reply
        .header('cache-control', 'private, no-store')
        .header('x-robots-tag', 'noindex, nofollow');
      const result = await platformTx(
        request,
        'portal.homeowner_estimate_questionnaire',
        async (tx) => {
          const scope = await validated(tx, request.params.projectId, request.body.token);
          return view(scope, await readQuestionnaireResponse(tx, scope.row));
        },
      );
      setEtag(reply, result.revision);
      return reply.send(result);
    },
  );

  app.post(
    path + '/answers',
    {
      config,
      schema: { tags, params, body: AnswerHomeownerEstimateQuestionnaire, response },
    },
    async (request, reply) => {
      reply
        .header('cache-control', 'private, no-store')
        .header('x-robots-tag', 'noindex, nofollow');
      const expected = parseIfMatch(request);
      const { token, answers, clientRequestId } = request.body;
      const result = await platformTx(
        request,
        'portal.homeowner_estimate_questionnaire',
        async (tx) => {
          const scope = await validated(tx, request.params.projectId, token, true);
          const { row } = scope;
          const checked = checkedResponses(row.questions, answers);
          const hash = createHash('sha256')
            .update(JSON.stringify([expected, checked.answers]))
            .digest('hex');
          const [prior] = await tx
            .select()
            .from(responses)
            .where(
              and(questionnaireResponseScope(row), eq(responses.clientRequestId, clientRequestId)),
            );
          if (prior) {
            if (prior.requestHash !== hash)
              throw problem('conflict', 'This request already saved different answers.');
            return view(
              { ...scope, row: { ...row, revision: prior.revision, completedAt: null } },
              prior,
            );
          }
          assertRevision(row.revision, expected);
          if (row.completedAt)
            throw problem('conflict', 'The builder has released this questionnaire scope.');
          const [answer] = await tx
            .insert(responses)
            .values({
              orgId: row.orgId,
              projectId: row.projectId,
              questionnaireId: row.id,
              revision: expected + 1,
              ...checked,
              clientRequestId,
              requestHash: hash,
            })
            .returning();
          if (!answer) throw problem('internal');
          const [current] = await tx
            .update(questionnaires)
            .set({ revision: expected + 1 })
            .where(
              and(
                eq(questionnaires.orgId, row.orgId),
                eq(questionnaires.projectId, row.projectId),
                eq(questionnaires.id, row.id),
              ),
            )
            .returning();
          if (!current) throw problem('internal');
          await auditRequest(request, tx, {
            orgId: row.orgId,
            actorType: 'portal',
            actorLabel: 'Homeowner questionnaire recipient',
            action: 'estimating.questionnaire_answers_submitted',
            resourceType: 'project_estimate_questionnaire',
            resourceId: row.id,
            after: {
              responseId: answer.id,
              revision: answer.revision,
              missingRequiredKeys: checked.missingRequiredKeys,
            },
          });
          await tx.execute(sql`select set_config('app.org_id', ${row.orgId}, true)`);
          await enqueue(tx, {
            orgId: row.orgId,
            task: 'estimating.questionnaire_answers_submitted',
            aggregateType: 'project_estimate_questionnaire',
            aggregateId: row.id,
            payload: {
              projectId: row.projectId,
              estimateRevisionId: row.estimateRevisionId,
              questionnaireId: row.id,
              responseId: answer.id,
            },
            correlationId: request.id,
            jobKey: 'estimating.questionnaire_answers_submitted:' + answer.id,
          });
          return view({ ...scope, row: current }, answer);
        },
      );
      setEtag(reply, result.revision);
      return reply.send(result);
    },
  );
};

export default homeownerEstimateQuestionnaires;
