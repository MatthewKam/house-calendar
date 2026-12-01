import type { CSSProperties } from 'react';
import { LIST_COLORS } from '../../lib/lists';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Segmented } from '../ui/Segmented';
import { textureUrl } from '../../lib/texture';
import s from './styles/TextureScene.module.css';

export const VIEWS = [
	{ id: 'today', label: 'Today' },
	{ id: 'lists', label: 'Lists' },
	{ id: 'calendar', label: 'Calendar' },
	{ id: 'settings', label: 'Settings' },
] as const;
export type View = (typeof VIEWS)[number]['id'];

/** What can wear the texture. */
export const PARTS = [
	['page', 'Page'],
	['cards', 'Cards'],
	['items', 'Coloured items'],
	['bars', 'Bar and buttons'],
] as const;
export type Part = (typeof PARTS)[number][0];

/** A colour behind the page, and the words' colour on it when the usual one can't be read there. */
export interface Ground {
	id: string;
	name: string;
	color: string;
	text?: string;
}

const item = (n: number) => ({ '--c': LIST_COLORS[n] }) as CSSProperties;

function Row({ c, icon, words, when }: { c: number; icon: string; words: string; when?: string }) {
	return (
		<li className={s.item} style={item(c)}>
			<span aria-hidden="true">{icon}</span>
			<span className={s.words}>{words}</span>
			{when && <span className={s.when}>{when}</span>}
		</li>
	);
}

function Today() {
	return (
		<>
			<Card title="Today's events" className={s.card}>
				<ul className={s.items}>
					<Row c={2} icon="🎨" words="Art class" when="9:00" />
					<Row c={5} icon="🥋" words="Jiu jitsu" when="4:30" />
				</ul>
			</Card>
			<Card title="The kids today" className={s.card}>
				<p className={s.line}>Mia: 3 of 4 done ⭐⭐⭐</p>
				<p className={s.line}>Leo: 2 of 3 done ⭐⭐</p>
			</Card>
			<Card title="Dinner" className={s.card}>
				<p className={s.line}>🍝 Spaghetti and meatballs</p>
				<Button variant="primary" block className={s.button}>
					Cook today
				</Button>
			</Card>
		</>
	);
}

function Lists() {
	return (
		<>
			<Card title="Groceries" className={s.card}>
				<ul className={s.items}>
					<Row c={3} icon="🥛" words="Milk" />
					<Row c={3} icon="🍌" words="Bananas" />
					<Row c={3} icon="🍞" words="Bread" />
				</ul>
			</Card>
			<Card title="Around the house" className={s.card}>
				<ul className={s.items}>
					<Row c={4} icon="🪴" words="Water the plants" />
					<Row c={4} icon="🧺" words="Fold the laundry" />
				</ul>
			</Card>
			<Button variant="primary" block className={s.button}>
				Add an item
			</Button>
		</>
	);
}

/** A month, with a few events (day: colour). */
const EVENTS: Record<number, number> = { 3: 2, 6: 5, 11: 3, 12: 4, 17: 0, 20: 2, 26: 7 };
function Calendar() {
	return (
		<Card className={`${s.card} ${s.grow}`}>
			<div className={s.month}>
				{['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => (
					<span key={i} className={s.weekday}>
						{d}
					</span>
				))}
				{Array.from({ length: 35 }, (_, i) => i + 1).map((d) => (
					<span key={d} className={`${s.day} ${d === 12 ? s.now : ''}`}>
						{d <= 31 ? d : d - 31}
						{EVENTS[d] !== undefined && <span className={s.event} style={item(EVENTS[d])} />}
					</span>
				))}
			</div>
		</Card>
	);
}

function Settings() {
	return (
		<>
			<Card title="Look and feel" className={s.card}>
				<p className={s.line}>Light or dark</p>
				<Segmented
					label="Light or dark (a sample)"
					value="light"
					onChange={() => {}}
					haptic={null}
					options={[
						{ id: 'auto', label: 'Auto' },
						{ id: 'light', label: 'Light' },
						{ id: 'dark', label: 'Dark' },
					]}
				/>
			</Card>
			<Card title="Family" className={s.card}>
				<p className={s.line}>Mia, Leo, Mom, Dad</p>
				<p className={s.quiet}>Who's in the house, and how each one is set.</p>
			</Card>
			<Button variant="secondary" block className={s.button}>
				Sign out
			</Button>
		</>
	);
}

const SHOWN = { today: Today, lists: Lists, calendar: Calendar, settings: Settings };

/** A made-up screen of Sprig, from the real cards and buttons, wearing a texture. Not live: nothing in it can be pressed. */
export function TextureScene({
	texture,
	ground,
	parts,
	view,
}: {
	texture: string;
	ground: Ground;
	parts: readonly Part[];
	view: View;
}) {
	const on = (p: Part) => textureUrl(parts.includes(p) ? texture : '');
	const Shown = SHOWN[view];
	return (
		<div
			className={s.scene}
			inert
			style={
				{
					'--ground': ground.color,
					'--ground-text': ground.text ?? 'var(--text)',
					'--page-texture': on('page'),
					'--card-texture': on('cards'),
					'--item-texture': on('items'),
					'--bar-texture': on('bars'),
				} as CSSProperties
			}
		>
			<div className={s.screen}>
				<strong className={s.heading}>{VIEWS.find((v) => v.id === view)!.label}</strong>
				<Shown />
			</div>
			<div className={s.tabs}>
				<span>🏠</span>
				<span>📅</span>
				<span>✅</span>
				<span>🛒</span>
				<span>⋯</span>
			</div>
		</div>
	);
}
