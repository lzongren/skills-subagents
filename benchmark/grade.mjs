import { isDeepStrictEqual } from 'node:util';

export const GRADER_VERSION = '2-source-comment-nonce';
export const GRADER_REPAIR_REASON = 'The frozen workspace prompt asks for the nonce comment. Accept the exact bare nonce or exact complete source comment; every other field remains strict.';

export function gradeAnswer(taskId, output, expected) {
  let parsedAnswer;
  try {
    parsedAnswer = JSON.parse(output.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/, '$1').trim());
  } catch (error) {
    return { passed: false, parsedAnswer: null, normalization: null, parseError: String(error.message).slice(0, 1000) };
  }
  let comparable = parsedAnswer;
  let normalization = null;
  if (taskId === 'workspace-code-review' && parsedAnswer !== null && typeof parsedAnswer === 'object' && !Array.isArray(parsedAnswer)
      && typeof expected.nonce === 'string' && parsedAnswer.nonce === `// benchmark nonce: ${expected.nonce}`) {
    comparable = { ...parsedAnswer, nonce: expected.nonce };
    normalization = 'exact-source-comment-prefix';
  }
  return { passed: isDeepStrictEqual(comparable, expected), parsedAnswer, normalization, parseError: null };
}
