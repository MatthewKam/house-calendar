import type { AdminAi } from '../../../../shared/admin.ts';
import type { AiKind } from '../../../../shared/ai.ts';
import { Card } from '../ui/Card';
import { List, ListRow } from '../ui/ListRow';
import s from './Admin.module.css';

const KINDS: Record<AiKind, string> = {
	say: 'Say it',
	snap: 'Flyers',
	recipe: 'Reading recipes',
	ideas: 'Dish ideas',
	surprise: 'Surprise me',
};

const cents = (micros: number) => `${(micros / 10_000).toFixed(1)}¢`;
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

function total(rows: AdminAi[]) {
	const t = { calls: 0, uses: 0, input: 0, output: 0, cost: 0 };
	for (const r of rows) {
		t.calls += r.calls;
		t.uses += r.uses;
		t.input += r.inputTokens;
		t.output += r.outputTokens;
		t.cost += r.costMicros;
	}
	return t;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Failed answers cost too: all that was spent, over the uses it bought. */
const each = (t: ReturnType<typeof total>) => (t.uses ? `${cents(t.cost / t.uses)} a use` : 'no uses');

/** What AI costs: per use by kind, over the page's days, then each household's uses and cost this month. */
export default function AiCosts({
	ai,
	counts,
	today,
}: {
	ai: AdminAi[];
	counts: (household: number) => boolean;
	today: string;
}) {
	const rows = ai.filter((r) => counts(r.household));
	const month = rows.filter((r) => r.day.startsWith(today.slice(0, 7)));
	const all = total(rows);
	const households = [...new Set(month.map((r) => r.household))]
		.map((n) => ({ n, t: total(month.filter((r) => r.household === n)) }))
		.sort((a, b) => b.t.cost - a.t.cost);
	return (
		<Card title="AI costs">
			{rows.length === 0 ? (
				<p className={s.muted}>Nothing yet.</p>
			) : (
				<>
					<p className={s.muted}>
						{`Last 60 days: ${dollars(all.cost)}, ${plural(all.uses, 'use')}, ${each(all)}. Worked out from tokens at Anthropic's prices; a call stopped partway isn't seen.`}
					</p>
					<List divided>
						{(Object.keys(KINDS) as AiKind[]).map((kind) => {
							const t = total(rows.filter((r) => r.kind === kind));
							if (!t.calls) return null;
							return (
								<ListRow
									key={kind}
									title={KINDS[kind]}
									detail={`${plural(t.uses, 'use')} from ${plural(t.calls, 'call')} · about ${Math.round(t.input / t.calls)} tokens in and ${Math.round(t.output / t.calls)} out a call · ${dollars(t.cost)}`}
									trailing={each(t)}
								/>
							);
						})}
					</List>
					<p className={s.muted}>This month, by household (UTC):</p>
					<List divided>
						{households.map(({ n, t }) => (
							<ListRow
								key={n}
								leading={<span className={s.number}>#{n}</span>}
								title={plural(t.uses, 'use')}
								trailing={dollars(t.cost)}
							/>
						))}
					</List>
				</>
			)}
		</Card>
	);
}
