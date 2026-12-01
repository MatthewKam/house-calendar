import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ACCENTS } from '../../lib/accent';
import { LIST_COLORS } from '../../lib/lists';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { Segmented } from '../ui/Segmented';
import { PARTS, TextureScene, VIEWS, type Ground, type Part, type View } from '../settings/TextureScene';
import { TEXTURES, textureUrl } from '../../lib/texture';
import { DROPPED_TEXTURES } from './droppedTextures';
import s from './Textures.module.css';

// Every texture on every colour and as whole pages (/design/textures, only while developing), to pick
// the few that people get in Settings. Marks stay in this browser.

type Mark = 'keep' | 'maybe' | 'drop';
const MARKS = [
	{ id: 'keep', label: 'Keep' },
	{ id: 'maybe', label: 'Maybe' },
	{ id: 'drop', label: 'Drop' },
];
const KEY = 'sprig:texture-marks';

function readMarks(): Record<string, Mark> {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '{}');
	} catch {
		return {};
	}
}

/** Plain, the lists' pastels (a hint of each in dark, as lists do), and the accents at full strength. */
const PASTEL_NAMES = ['Sand', 'Pink', 'Sky', 'Mint', 'Lilac', 'Peach', 'Butter', 'Aqua', 'Grey'];
const grounds = (dark: boolean): Ground[] => [
	{ id: 'plain', name: 'Plain', color: 'var(--bg)' },
	...LIST_COLORS.map((c, i) => ({
		id: c,
		name: PASTEL_NAMES[i] ?? c,
		color: `color-mix(in srgb, ${c} var(--pastel), var(--surface))`,
	})),
	...ACCENTS.map((a) => {
		const shade = dark ? a.dark : a.light;
		return { id: a.id, name: a.name, color: shade.accent, text: shade.on };
	}),
];

const EVERY = [...TEXTURES, ...DROPPED_TEXTURES];
const ALL = [['', 'no texture, to compare'], ...EVERY] as [string, string][];
const nameOf = (t: string) => t || 'None';

export default function TexturesPage() {
	const [theme, setTheme] = useState<'light' | 'dark'>('light');
	const [groundId, setGround] = useState('plain');
	const [view, setView] = useState<View>('today');
	const [parts, setParts] = useState<Part[]>(['page']);
	const [marks, setMarks] = useState(readMarks);
	const [hideDropped, setHideDropped] = useState(false);
	const [open, setOpen] = useState<string | null>(null);
	const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
	const line = useRef<HTMLTextAreaElement>(null);
	const dialog = useRef<HTMLDialogElement>(null);

	useEffect(() => {
		document.documentElement.dataset.theme = theme;
		document.title = 'Sprig textures';
	}, [theme]);
	useEffect(() => {
		if (open === null) dialog.current?.close();
		else if (!dialog.current?.open) dialog.current?.showModal();
	}, [open]);

	const all = grounds(theme === 'dark');
	const ground = all.find((g) => g.id === groundId) ?? all[0];
	const shown = ALL.filter(([t]) => !(hideDropped && marks[t] === 'drop'));
	const named = (m: Mark) => EVERY.map(([t]) => t).filter((t) => marks[t] === m);

	const mark = (t: string, m: Mark) => {
		const next = { ...marks, [t]: m };
		setMarks(next);
		setCopied('no');
		try {
			localStorage.setItem(KEY, JSON.stringify(next));
		} catch {
			// A private window: just this visit.
		}
	};
	const summary = `Keep: ${named('keep').join(', ') || 'none'}. Maybe: ${named('maybe').join(', ') || 'none'}. Drop: ${named('drop').join(', ') || 'none'}.`;
	// Only https and localhost have navigator.clipboard: elsewhere (the Wi-Fi address) the old way, off the box.
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(summary);
			setCopied('yes');
		} catch {
			line.current?.focus();
			line.current?.select();
			setCopied(document.execCommand('copy') ? 'yes' : 'failed');
		}
	};
	// The next or the one before, round the end.
	const step = (by: number) => {
		const i = shown.findIndex(([t]) => t === open);
		setOpen(shown[(Math.max(i, 0) + by + shown.length) % shown.length][0]);
	};

	const marker = (t: string) =>
		t && (
			<Segmented
				label={`Keep ${t}?`}
				options={MARKS}
				value={marks[t] ?? ''}
				onChange={(m) => mark(t, m as Mark)}
				haptic={null}
			/>
		);

	const controls = (
		<div className={s.controls}>
			<Segmented label="View" options={[...VIEWS]} value={view} onChange={setView} haptic={null} tabs />
			<div className={s.chips}>
				<Chip
					pressed={theme === 'dark'}
					icon={theme === 'dark' ? '🌙' : '☀️'}
					onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
				>
					{theme === 'dark' ? 'Dark' : 'Light'}
				</Chip>
				<span className={s.quiet}>Texture on:</span>
				{PARTS.map(([id, label]) => (
					<Chip
						key={id}
						pressed={parts.includes(id)}
						onClick={() => setParts(parts.includes(id) ? parts.filter((p) => p !== id) : [...parts, id])}
					>
						{label}
					</Chip>
				))}
			</div>
			<div className={s.grounds} role="group" aria-label="Page colour">
				{all.map((g) => (
					<button
						key={g.id}
						type="button"
						className={s.ground}
						aria-label={g.name}
						title={g.name}
						aria-pressed={g.id === ground.id}
						style={{ '--c': g.color } as CSSProperties}
						onClick={() => setGround(g.id)}
					/>
				))}
				<span className={s.quiet}>{ground.name}</span>
			</div>
		</div>
	);

	return (
		<div className={s.page}>
			<header className={s.bar}>{controls}</header>
			<main className={s.main}>
				<div className={s.summary}>
					<textarea
						ref={line}
						className={s.line}
						aria-label="Your picks"
						readOnly
						rows={3}
						value={summary}
						onFocus={(e) => e.currentTarget.select()}
					/>
					<Chip pressed={hideDropped} onClick={() => setHideDropped(!hideDropped)}>
						Hide dropped
					</Chip>
					<Button variant="secondary" size="sm" onClick={() => void copy()}>
						{copied === 'yes' ? 'Copied' : 'Copy picks'}
					</Button>
					{copied === 'failed' && <span>Couldn't copy: the words in the box are selected, copy them from there.</span>}
				</div>
				<ul className={s.gallery}>
					{shown.map(([t, what]) => (
						<li key={t || 'none'} className={`${s.texture} ${marks[t] === 'drop' ? s.dropped : ''}`}>
							<div>
								<strong>{nameOf(t)}</strong> <span className={s.quiet}>{what}</span>
							</div>
							<div className={s.thumb}>
								<TextureScene texture={t} ground={ground} parts={parts} view={view} />
								{/* Over the screen, not around it: the screen has buttons of its own. */}
								<button
									type="button"
									className={s.open}
									aria-label={`Preview ${nameOf(t)} full screen`}
									onClick={() => setOpen(t)}
								/>
							</div>
							<div className={s.swatches}>
								{all.map((g) => (
									<button
										key={g.id}
										type="button"
										className={s.swatch}
										aria-label={`${nameOf(t)} on ${g.name}`}
										title={g.name}
										style={{ '--c': g.color, '--t': textureUrl(t) } as CSSProperties}
										onClick={() => setGround(g.id)}
									/>
								))}
							</div>
							{marker(t)}
						</li>
					))}
				</ul>
			</main>

			<dialog ref={dialog} className={s.dialog} aria-label="Preview" onClose={() => setOpen(null)}>
				{open !== null && (
					<div className={s.preview}>
						<div className={s.previewBar}>
							<Button variant="secondary" onClick={() => step(-1)}>
								Previous
							</Button>
							<strong>{nameOf(open)}</strong>
							<Button variant="secondary" onClick={() => step(1)}>
								Next
							</Button>
							<div className={s.marker}>{marker(open)}</div>
							<Button variant="primary" onClick={() => setOpen(null)}>
								Close
							</Button>
						</div>
						{controls}
						<div className={s.big}>
							<TextureScene texture={open} ground={ground} parts={parts} view={view} />
						</div>
					</div>
				)}
			</dialog>
		</div>
	);
}
