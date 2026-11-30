import { describe, expect, it, vi } from 'vitest';
import { calculate, runAiSearch } from './aiSearch';

const qwen = { baseUrl: 'http://model.test/v1', apiKey: undefined, model: 'qwen3:8b' };

describe('AI Search', () => {
  it('supports decimal arithmetic, grouped dimensions, and standard precedence', () => {
    expect(calculate('0.1 + 0.2')).toBe('0.3');
    expect(calculate('(40 × 60 × 5 ÷ 12) / 27')).toMatch(/^37\.037/);
    expect(calculate('20 - 8 / 2 * 3 - -1')).toBe('9');
  });

  it.each(['1/0', '1 2', '1 +', 'process.exit(0)', '2(3)', '(1+2'])('rejects %s', (expression) => {
    expect(() => calculate(expression)).toThrow();
  });

  it('calculates a direct expression without a model', async () => {
    expect(await runAiSearch([], { question: '5 * 2', history: [] })).toMatchObject({
      answer: '10',
      model: null,
    });
  });

  it('passes pasted data to Qwen and returns the actual calculator trace', async () => {
    const chat = vi.fn()
      .mockResolvedValueOnce('{"action":"calculate","expression":"12*3.25+8*5"}')
      .mockResolvedValueOnce('{"action":"answer","answer":"The total is $79."}');
    const input = { question: 'Total this list:\n12 at 3.25\n8 at 5', history: [] };
    const result = await runAiSearch([qwen], input, chat);
    expect(result).toEqual({
      answer: 'The total is $79.',
      model: qwen.model,
      calculations: [{ expression: '12*3.25+8*5', result: '79' }],
    });
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it('fails cleanly when the model does not return the agreed response format', async () => {
    const chat = vi.fn().mockResolvedValue('an invalid model response');
    await expect(runAiSearch([qwen], { question: 'What is concrete?', history: [] }, chat))
      .rejects.toThrow('AI Search could not return a response');
  });
});
