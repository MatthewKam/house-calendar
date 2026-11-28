import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from './db.ts';
import { schemaOf } from './schemas.ts';
import type { RecipeFields } from '../shared/recipes.ts';
import { ShareJoin, type RecipeShare, type ShareJoined, type SharedRecipe } from '../shared/share.ts';

// A recipe's read-only link: a grown-up sends it to anyone, in the family or not, and whoever opens it
// sees the recipe (its main photo and each step's photos, nothing else of the family's) for a week.
// It's the same link while it works: sending it again doesn't make it last longer. With the code of
// the cooking together going on (cook.ts), they can cook along from it, and from then the cooking's own
// time applies (its Access time); while that cooking lasts, so does the link, even past its week. After
// that, a new one is made.
//
// The link's calls (/api/share/:secret/…) work without signing in: the front server (hosted.ts) lets
// them through to this household when the address is one of them.

/** How long a new link shows the recipe: a week. */
export const SHARE_HOURS = 168;

/** Wrong codes a link takes in an hour, before it says to wait: six digits can't be guessed through it. */
export const WRONG_CODES_PER_HOUR = 10;

interface ShareRow {
	id: string;
	secret: string;
	recipe_id: string;
	until: number;
}

export function registerRecipeShare(app: FastifyInstance, db: DB, opts: { dir?: string; wrongCodes?: number } = {}) {
	const wrongCodes = opts.wrongCodes ?? WRONG_CODES_PER_HOUR;
	/** Each link's wrong codes in the last hour (when each was). */
	const wrong = new Map<string, number[]>();

	/** Until when the recipe's cooking together works, if any is going (cook.ts). */
	const cookingUntil = (recipeId: string) =>
		(
			db
				.prepare('SELECT MAX(until) AS until FROM cook_rooms WHERE recipe_id = ? AND until > ?')
				.get(recipeId, Date.now()) as {
				until: number | null;
			}
		).until;
	/** Until when the link shows the recipe: its own week, or the cooking's end if that's later. */
	const showsUntil = (row: ShareRow) => Math.max(row.until, cookingUntil(row.recipe_id) ?? 0);
	/** Links past both their own time and any cooking's are cleared away. */
	const clear = () =>
		db
			.prepare(
				`DELETE FROM recipe_shares WHERE until <= @now AND NOT EXISTS
           (SELECT 1 FROM cook_rooms c WHERE c.recipe_id = recipe_shares.recipe_id AND c.until > @now)`,
			)
			.run({ now: Date.now() });

	/** The recipe's link, while it shows. */
	function shareOf(recipeId: string) {
		clear();
		return db.prepare('SELECT * FROM recipe_shares WHERE recipe_id = ?').get(recipeId) as ShareRow | undefined;
	}
	/** The link with this secret, while it shows. */
	function shareBySecret(secret: string) {
		clear();
		return db.prepare('SELECT * FROM recipe_shares WHERE secret = ?').get(secret) as ShareRow | undefined;
	}
	const shareFor = (row: ShareRow): RecipeShare => ({ secret: row.secret, until: showsUntil(row) });

	const recipeExists = (id: string) => !!db.prepare('SELECT 1 FROM recipes WHERE id = ?').get(id);
	const notForKids = (req: FastifyRequest) => req.raw.viewer?.role === 'kid';

	// ---- The family's side ----------------------------------------------------------------------------

	app.get<{ Params: { id: string } }>('/api/recipes/:id/share', async (req, reply) => {
		if (!recipeExists(req.params.id)) return reply.code(404).send({ error: 'Recipe not found' });
		const row = shareOf(req.params.id);
		return { share: row ? shareFor(row) : null };
	});

	/** The recipe's link: the one that shows now, or a new one for a week (and whether it's new). */
	function linkFor(recipeId: string) {
		const row = shareOf(recipeId);
		if (row) return { row, made: false };
		db.prepare('INSERT INTO recipe_shares (id, secret, recipe_id, until) VALUES (?, ?, ?, ?)').run(
			randomUUID(),
			randomBytes(24).toString('base64url'),
			recipeId,
			Date.now() + SHARE_HOURS * 3_600_000,
		);
		return { row: shareOf(recipeId)!, made: true };
	}

	app.post<{ Params: { id: string } }>('/api/recipes/:id/share', async (req, reply) => {
		if (notForKids(req)) return reply.code(403).send({ error: 'A recipe link is sent by a grown-up' });
		if (!recipeExists(req.params.id)) return reply.code(404).send({ error: 'Recipe not found' });
		const { row, made } = linkFor(req.params.id);
		if (made) reply.code(201);
		return { share: shareFor(row) };
	});

	// A cooking link from before the codes (/cook/<household>/<secret>, cook.ts): it opens the recipe's
	// read-only link instead, where the code lets them cook along. (It showed the whole recipe already.)
	app.get<{ Params: { secret: string } }>('/api/cook/:secret/share', async (req, reply) => {
		const room = db
			.prepare('SELECT recipe_id FROM cook_rooms WHERE secret = ? AND until > ?')
			.get(req.params.secret, Date.now()) as { recipe_id: string } | undefined;
		if (!room) return reply.code(404).send({ error: 'This cooking link has ended. Ask for a new one.' });
		return { share: shareFor(linkFor(room.recipe_id).row) };
	});

	// Stopped: the link shows nothing, for everyone.
	app.delete<{ Params: { id: string } }>('/api/recipes/:id/share', async (req, reply) => {
		if (notForKids(req)) return reply.code(403).send({ error: 'A recipe link is stopped by a grown-up' });
		db.prepare('DELETE FROM recipe_shares WHERE recipe_id = ?').run(req.params.id);
		return reply.code(204).send();
	});

	// ---- The link's side: anyone with it ------------------------------------------------------------

	const ENDED = { error: 'This recipe link has ended. Ask for a new one.' };

	/** The photos the link shows: the main one, and each step's (not the dish's other photos). */
	function picturesOf(recipeId: string) {
		const row = db.prepare('SELECT data, cover_id FROM recipes WHERE id = ?').get(recipeId) as {
			data: string;
			cover_id: string | null;
		};
		const all = db
			.prepare('SELECT id, step FROM recipe_images WHERE recipe_id = ? ORDER BY sort_order')
			.all(recipeId) as { id: string; step: number | null }[];
		// No main photo picked: the first of the dish's own; '' is "no main photo".
		const cover = row.cover_id === '' ? null : (row.cover_id ?? all.find((p) => p.step === null)?.id ?? null);
		return {
			fields: JSON.parse(row.data) as RecipeFields,
			cover,
			shown: all.filter((p) => p.id === cover || p.step !== null),
		};
	}

	app.get<{ Params: { secret: string } }>(
		'/api/share/:secret',
		async (req, reply): Promise<SharedRecipe | undefined> => {
			const row = shareBySecret(req.params.secret);
			if (!row) return reply.code(404).send(ENDED);
			const { fields, cover, shown } = picturesOf(row.recipe_id);
			const at = (id: string) => `images/${id}`;
			return {
				recipe: {
					...fields,
					images: shown.map((p) => ({ url: at(p.id), step: p.step })),
					coverUrl: cover ? at(cover) : null,
				},
				until: showsUntil(row),
				cooking: cookingUntil(row.recipe_id) !== null,
			};
		},
	);

	// The code: the cooking together going on for this recipe, if it's that one's.
	app.post<{ Params: { secret: string }; Body: ShareJoin }>(
		'/api/share/:secret/join',
		{ schema: { body: schemaOf(ShareJoin) } },
		async (req, reply): Promise<ShareJoined | undefined> => {
			const row = shareBySecret(req.params.secret);
			if (!row) return reply.code(404).send(ENDED);
			const hourAgo = Date.now() - 3_600_000;
			const misses = (wrong.get(row.secret) ?? []).filter((t) => t > hourAgo);
			if (misses.length >= wrongCodes)
				return reply.code(429).send({ error: 'That’s a lot of codes. Try again in a little while.' });
			const room = db
				.prepare('SELECT secret FROM cook_rooms WHERE recipe_id = ? AND code = ? AND until > ?')
				.get(row.recipe_id, req.body.code, Date.now()) as { secret: string } | undefined;
			if (!room) {
				wrong.set(row.secret, [...misses, Date.now()]);
				return reply.code(403).send({ error: 'That code doesn’t match. Check it with whoever’s cooking.' });
			}
			wrong.delete(row.secret);
			return { cook: room.secret };
		},
	);

	// The link's photos: only the ones it shows.
	app.get<{ Params: { secret: string; imageId: string } }>('/api/share/:secret/images/:imageId', async (req, reply) => {
		const row = shareBySecret(req.params.secret);
		const ok = row && opts.dir && picturesOf(row.recipe_id).shown.some((p) => p.id === req.params.imageId);
		const file = opts.dir && join(opts.dir, `${req.params.imageId}.jpg`);
		if (!ok || !file || !existsSync(file)) return reply.code(404).send({ error: 'Not found' });
		return reply.header('cache-control', 'private, max-age=86400').type('image/jpeg').send(readFileSync(file));
	});
}
