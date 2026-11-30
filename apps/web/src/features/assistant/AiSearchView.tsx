'use client';

import { type AiSearchMessageSchema, AiSearchResponseSchema } from '@fieldline/contracts';
import { Button } from '@fieldline/ui';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { useApi, useSession } from '../../lib/session';

type Message = z.infer<typeof AiSearchMessageSchema>;
type Answer = z.infer<typeof AiSearchResponseSchema>;
type Exchange = { question: string; response: Answer };

export function AiSearchView() {
  const { orgId } = useSession();
  return (
    <RouteGate routeId="aiSearch">
      <SearchChat key={orgId} />
    </RouteGate>
  );
}

function SearchChat() {
  const { api } = useApi();
  const [question, setQuestion] = useState('');
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const query = useMutation({
    mutationFn: (text: string) => {
      const history: Message[] = [];
      let historyBudget = 32_000;
      for (const { question: previousQuestion, response } of exchanges.slice(-5).reverse()) {
        historyBudget -= previousQuestion.length + response.answer.length;
        if (historyBudget < 0) break;
        history.unshift(
          { role: 'user', content: previousQuestion },
          { role: 'assistant', content: response.answer },
        );
      }
      return api.post('/v1/assistant/ai-search', { question: text, history }, { schema: AiSearchResponseSchema });
    },
    onSuccess: (response, text) => {
      setExchanges((previous) => [...previous, { question: text, response }]);
      setQuestion((draft) => (draft.trim() === text ? '' : draft));
    },
  });

  return (
    <>
      <PageHeader title="AI Search" description="Ask a question, paste an estimate, or enter a calculation." />
      <section className="web-section" aria-label="AI Search conversation">
        {exchanges.length > 0 && (
          <Button variant="secondary" disabled={query.isPending} onClick={() => {
            setExchanges([]);
            setQuestion('');
            query.reset();
          }}>New chat</Button>
        )}
        <div role="log" aria-label="Conversation" aria-live="polite">
          {exchanges.map(({ question: prompt, response }, index) => (
            <article className="web-section" key={index}>
              <h2>You</h2>
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{prompt}</p>
              <h2>{response.model ?? 'Calculator'}</h2>
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{response.answer}</p>
              {response.calculations.length > 0 && <details>
                <summary>Calculations</summary>
                <ul>{response.calculations.map(({ expression, result }, step) => (
                  <li key={step} style={{ overflowWrap: 'anywhere' }}>{expression} = {result}</li>
                ))}</ul>
              </details>}
            </article>
          ))}
        </div>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (!query.isPending && question.trim()) query.mutate(question.trim());
        }}>
          <label className="cc-field">
            Message
            <textarea className="cc-input" rows={4} value={question} maxLength={20_000}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="How many cubic yards for a 40 × 60 ft slab at 5 inches thick?" />
          </label>
          <Button type="submit" disabled={!question.trim() || query.isPending}>
            {query.isPending ? 'Working…' : 'Send'}
          </Button>
          {query.isError && <ErrorNotice error={query.error} />}
        </form>
      </section>
    </>
  );
}
