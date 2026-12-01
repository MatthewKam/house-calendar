import { useState, type CSSProperties } from 'react';
import { TEXTURES, textureName, textureOf, textureUrl, useTextureSetting } from '../../lib/texture';
import { canWear } from '../../../../shared/plans.ts';
import SeePlans from './SeePlans';
import { useAuthStatus, usePlan, useSetSetting, useSettings } from '../../lib/queries';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/Segmented';
import Sheet from '../ui/Sheet';
import { Tag } from '../ui/Chip';
import { Section } from './parts';
import { TextureScene, VIEWS, type View } from './TextureScene';
import s from './styles/TextureSetting.module.css';

const ALL = ['', ...TEXTURES.map(([id]) => id)];
const PAGE = { id: 'plain', name: 'Plain', color: 'var(--bg)' };
const PARTS = ['page', 'items'] as const;

/** The textures as swatches, one picked. */
function Swatches({
	value,
	onPick,
	premium,
}: {
	value: string;
	onPick: (id: string) => void;
	/** Part of Premium, which this family isn't on: marked so. */
	premium: (id: string) => boolean;
}) {
	return (
		<div className={s.swatches} role="radiogroup" aria-label="Texture">
			{ALL.map((id) => (
				<button
					key={id || 'none'}
					type="button"
					role="radio"
					aria-checked={id === value}
					className={s.swatch}
					onClick={() => onPick(id)}
				>
					<span className={s.dot} aria-hidden="true" style={{ '--t': textureUrl(id) } as CSSProperties} />
					{textureName(id)}
					{premium(id) && <Tag>Premium</Tag>}
				</button>
			))}
		</div>
	);
}

/** Look and feel's texture: a tap puts it on; Preview tries them on a few made-up screens first. */
export default function TextureSetting() {
	const auth = useAuthStatus().data;
	const settings = useSettings().data;
	const setSetting = useSetSetting();
	const [texture, setMine] = useTextureSetting();
	const wall = auth?.signedIn && auth.role === 'wall' ? auth : null;
	const holder = !!auth?.signedIn && auth.holder && auth.role === 'guardian';
	const plan = usePlan();
	// The one worn already can stay, whatever the plan.
	const premium = (id: string) => !canWear(id, plan?.textures, texture);
	const setTexture = (id: string) => {
		setMine(id);
		if (holder) setSetting.mutate({ key: 'texture', value: id });
	};
	// What the preview is wearing (null: it's closed).
	const [trying, setTrying] = useState<string | null>(null);
	const [view, setView] = useState<View>('today');
	if (wall) {
		return (
			<Section title="Texture" note={textureName(textureOf(settings?.texture))}>
				<p className={s.note}>The wall wears {wall.holderName ?? 'the account holder'}'s texture.</p>
			</Section>
		);
	}
	return (
		<Section title="Texture" note={textureName(texture)}>
			{/* One that's Premium's opens the preview: tried on, not put on. */}
			<Swatches value={texture} onPick={(id) => (premium(id) ? setTrying(id) : setTexture(id))} premium={premium} />
			{ALL.some(premium) && <SeePlans />}
			<Button variant="secondary" onClick={() => setTrying(texture)}>
				Preview
			</Button>
			<p className={s.note}>
				Behind every page and on events, the rows in cards and accent-colored buttons, on this device. Kid mode stays
				plain.
				{holder && ' The wall wears yours too.'}
			</p>
			{trying !== null && (
				<Sheet label="Preview textures" className={s.preview} onClose={() => setTrying(null)}>
					<Segmented label="Screen" options={[...VIEWS]} value={view} onChange={setView} tabs />
					<div className={s.screen}>
						<TextureScene texture={trying} ground={PAGE} parts={PARTS} view={view} />
					</div>
					<Swatches value={trying} onPick={setTrying} premium={premium} />
					<div className={s.actions}>
						<Button variant="secondary" onClick={() => setTrying(null)}>
							Cancel
						</Button>
						<Button
							variant="primary"
							disabled={premium(trying)}
							onClick={() => {
								setTexture(trying);
								setTrying(null);
							}}
						>
							Use this
						</Button>
					</div>
				</Sheet>
			)}
		</Section>
	);
}
