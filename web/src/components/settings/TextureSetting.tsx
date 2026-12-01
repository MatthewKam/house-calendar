import { useState, type CSSProperties } from 'react';
import { TEXTURES, textureName, textureUrl, useTextureSetting } from '../../lib/texture';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/Segmented';
import Sheet from '../ui/Sheet';
import { Section } from './parts';
import { TextureScene, VIEWS, type View } from './TextureScene';
import s from './styles/TextureSetting.module.css';

const ALL = ['', ...TEXTURES.map(([id]) => id)];
const PAGE = { id: 'plain', name: 'Plain', color: 'var(--bg)' };
const PARTS = ['page', 'items'] as const;

/** The textures as swatches, one picked. */
function Swatches({ value, onPick }: { value: string; onPick: (id: string) => void }) {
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
				</button>
			))}
		</div>
	);
}

/** Look and feel's texture: a tap puts it on; Preview tries them on a few made-up screens first. */
export default function TextureSetting() {
	const [texture, setTexture] = useTextureSetting();
	// What the preview is wearing (null: it's closed).
	const [trying, setTrying] = useState<string | null>(null);
	const [view, setView] = useState<View>('today');
	return (
		<Section title="Texture" note={textureName(texture)}>
			<Swatches value={texture} onPick={setTexture} />
			<Button variant="secondary" onClick={() => setTrying(texture)}>
				Preview
			</Button>
			<p className={s.note}>Behind every page and on list items, on this device. Kid mode stays plain.</p>
			{trying !== null && (
				<Sheet label="Preview textures" className={s.preview} onClose={() => setTrying(null)}>
					<Segmented label="Screen" options={[...VIEWS]} value={view} onChange={setView} tabs />
					<div className={s.screen}>
						<TextureScene texture={trying} ground={PAGE} parts={PARTS} view={view} />
					</div>
					<Swatches value={trying} onPick={setTrying} />
					<div className={s.actions}>
						<Button variant="secondary" onClick={() => setTrying(null)}>
							Cancel
						</Button>
						<Button
							variant="primary"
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
