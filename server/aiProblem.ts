import Anthropic from '@anthropic-ai/sdk';

// What a family is told when reading or asking (Claude, or a recipe's web page) goes wrong: the kind of problem
// in plain words, never the error's own (which can hold the API's message, request ids or addresses). The whole
// error is logged. Never "AI": families know the features (shared/limits.ts).

/** An error whose words were written for the family to read. */
export class Plain extends Error {}

/** What to tell them: a Plain error's own words, the kind of API problem, else `fallback`. */
export function aiProblem(err: unknown, fallback: string): string {
	if (err instanceof Plain) return err.message;
	const { status, name } = (err ?? {}) as { status?: number; name?: string };
	// A key that's wrong or revoked won't come right by trying again.
	if (status === 401 || status === 403)
		return "Sprig's Claude key isn't working. Check ANTHROPIC_API_KEY on the server.";
	if (status === 429 || status === 529) return 'Sprig is busy right now. Try again in a few minutes.';
	if (status === 413) return "That's too big to read at once. Try fewer or smaller pictures.";
	if (status === 400 || status === 422) return "Sprig couldn't read that. Try a different photo, link or wording.";
	if (status !== undefined && status >= 500) return 'Sprig is having trouble right now. Try again in a few minutes.';
	if (
		err instanceof Anthropic.APIConnectionTimeoutError ||
		err instanceof Anthropic.APIUserAbortError ||
		name === 'TimeoutError'
	)
		return 'That took too long. Try again in a moment.';
	return fallback;
}
