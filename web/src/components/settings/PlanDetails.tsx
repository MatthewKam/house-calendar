import { PLANS, aiLeftText, planName, type Plan, type PlanNow } from '../../../../shared/plans.ts';
import { sizeText, usedText } from '../../../../shared/uploads.ts';
import { nextMonthText } from '../../../../shared/limits.ts';
import { List, ListRow } from '../ui/ListRow';
import { Tag } from '../ui/Chip';
import Premium from './Premium';
import s from './styles/Plan.module.css';

const WHAT: [title: string, of: (p: Plan) => string][] = [
	['Say it, flyers, recipes and dish ideas a month', (p) => String(PLANS[p].aiUses)],
	['Photo space', (p) => sizeText(PLANS[p].bytes)],
	['Apps on the calendar', (p) => String(PLANS[p].apps)],
	['Textures', (p) => (PLANS[p].textures ? 'Canvas' : 'All five')],
];

/** The plan the family is on, what's left of it, and what each plan has: in Settings, and wherever a limit is reached. */
export default function PlanDetails({ now }: { now: PlanNow }) {
	const other: Plan = now.plan === 'free' ? 'premium' : 'free';
	return (
		<div className={s.plan}>
			<List divided>
				<ListRow
					title={aiLeftText(now.ai)}
					detail={`Flyers, Say it, reading recipes, Dish ideas and Surprise me share these. Use them any day: they start again on ${nextMonthText()}, and unused ones don't carry over.`}
				/>
				<ListRow title={usedText(now.space)} detail="Photos, videos and recipe pictures. What's there always stays." />
			</List>
			<table className={s.table}>
				<thead>
					<tr>
						<td />
						{([now.plan, other] as const).map((p) => (
							<th key={p} scope="col">
								{planName(p)} {p === now.plan && <Tag>Yours</Tag>}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{WHAT.map(([title, of]) => (
						<tr key={title}>
							<th scope="row">{title}</th>
							<td>{of(now.plan)}</td>
							<td>{of(other)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<Premium now={now} />
			<p className={s.note}>
				Everything else is the same on both: people, calendars, tasks, stars, lists, recipes you type in and devices. No
				ads, ever.
			</p>
		</div>
	);
}
