'use client';

import {
  AnswerHomeownerEstimateQuestionnaire,
  HomeownerEstimateQuestionnaireAccess,
  HomeownerEstimateQuestionnaireView,
  type TemplateQuestion,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, useSyncExternalStore } from 'react';
import type { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { tokenFromHash } from '../jobs/customerStatus';

type Current = z.infer<typeof HomeownerEstimateQuestionnaireView>;
type Input = z.infer<typeof AnswerHomeownerEstimateQuestionnaire>;

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export function HomeownerEstimateQuestionnaire({ projectId }: { projectId: string }) {
  const { api } = useApi();
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );
  const link = HomeownerEstimateQuestionnaireAccess.safeParse({
    token: hash && tokenFromHash(hash),
  });
  const token = link.success ? link.data.token : '';
  const target = '/v1/portal/homeowner/projects/' + projectId + '/questionnaires';
  const key = ['portal', 'estimate-questionnaire', projectId, token];
  const cache = useQueryClient();
  const read = useQuery({
    queryKey: key,
    queryFn: () => api.post(target, { token }, { schema: HomeownerEstimateQuestionnaireView }),
    enabled: Boolean(token),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const current = read.data;
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <h1>Project scope questionnaire</h1>
        {hash === null || (token && read.isPending) ? (
          <p role="status">Checking your questionnaire link…</p>
        ) : !token || read.isError ? (
          <div role="alert">
            <p>This questionnaire link is unavailable.</p>
            {token && (!isApiError(read.error) || read.error.status >= 500) && (
              <button type="button" onClick={() => void read.refetch()}>
                Retry link
              </button>
            )}
          </div>
        ) : (
          current && (
            <>
              <h2>{current.projectName}</h2>
              <p>
                {current.companyName} shared {current.name}.
              </p>
              <QuestionnaireAnswers
                key={token + ':' + current.revision}
                current={current}
                token={token}
                target={target + '/answers'}
                onSaved={(value) => cache.setQueryData(key, value)}
                reload={() => read.refetch()}
              />
            </>
          )
        )}
      </section>
    </main>
  );
}

function QuestionnaireAnswers({
  current,
  token,
  target,
  onSaved,
  reload,
}: {
  current: Current;
  token: string;
  target: string;
  onSaved: (value: Current) => void;
  reload: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const [inputError, setInputError] = useState('');
  const values = new Map(current.currentResponse?.answers.map(({ key, value }) => [key, value]));
  const save = useMutation({
    mutationFn: (input: Input) =>
      api.post(target, input, {
        ifMatch: current.revision,
        schema: HomeownerEstimateQuestionnaireView,
      }),
    onSuccess: onSaved,
  });
  return (
    <>
      {current.state === 'released' && <p role="status">The builder approved this scope.</p>}
      {current.state === 'review_required' && (
        <p role="status">Answers saved for builder review.</p>
      )}
      <form
        className="web-form"
        aria-label="Project questionnaire answers"
        onSubmit={(event) => {
          event.preventDefault();
          if (current.state === 'released' || save.isPending) return;
          const form = new FormData(event.currentTarget);
          const answers = current.questions.map(({ key }) => {
            const value = String(form.get(key) ?? '').trim();
            return { key, value: value || null };
          });
          const signature = JSON.stringify(answers);
          if (retry.current?.signature !== signature)
            retry.current = { signature, id: crypto.randomUUID() };
          const parsed = AnswerHomeownerEstimateQuestionnaire.safeParse({
            token,
            answers,
            clientRequestId: retry.current.id,
          });
          if (!parsed.success) {
            setInputError(parsed.error.issues[0]?.message ?? 'Review your answers.');
            return;
          }
          setInputError('');
          save.mutate(parsed.data);
        }}
      >
        <fieldset disabled={current.state === 'released' || save.isPending}>
          <legend>{current.name}</legend>
          {current.questions.map((question) => (
            <label className="web-field" key={question.key}>
              {question.prompt}
              <QuestionInput question={question} value={values.get(question.key) ?? ''} />
            </label>
          ))}
        </fieldset>
        {inputError && <p role="alert">{inputError}</p>}
        {save.error && (
          <p role="alert">{isApiError(save.error) ? save.error.message : errorHint(save.error)}</p>
        )}
        {isApiError(save.error) && save.error.status === 412 && (
          <button type="button" onClick={() => void reload()}>
            Reload the latest saved answers
          </button>
        )}
        {current.state !== 'released' && (
          <button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving answers…' : 'Save answers for review'}
          </button>
        )}
      </form>
    </>
  );
}

function QuestionInput({ question, value }: { question: TemplateQuestion; value: string }) {
  if (question.kind === 'text')
    return <textarea name={question.key} defaultValue={value} maxLength={3000} />;
  const choices =
    question.kind === 'yes_no'
      ? [
          ['yes', 'Yes'],
          ['no', 'No'],
        ]
      : (question.choices ?? []).map((choice) => [choice, choice]);
  return (
    <select name={question.key} defaultValue={value}>
      <option value="">Choose an answer</option>
      {choices.map(([option, label]) => (
        <option key={option} value={option}>
          {label}
        </option>
      ))}
    </select>
  );
}
