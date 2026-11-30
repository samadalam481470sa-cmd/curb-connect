import { z } from 'zod';

export const AiSearchMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(20_000),
});

export const AiSearchRequestSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  history: z.array(AiSearchMessageSchema).max(10).default([]),
});

export const AiSearchResponseSchema = z.object({
  answer: z.string(),
  model: z.string().nullable(),
  calculations: z.array(z.object({ expression: z.string(), result: z.string() })),
});
