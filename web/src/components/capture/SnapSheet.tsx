import { useEffect, useRef, useState } from 'react';
import { NEEDS_INTERNET, useOnline } from '../../lib/useOnline';
import { useSmartLimit } from '../../lib/queries';
import LimitNote from '../settings/LimitNote';
import sheet from '../ui/styles/Sheet.module.css';
import s from './Capture.module.css';
import Sheet from '../ui/Sheet';
import { Button } from '../ui/Button';
import { CloseButton } from '../ui/CloseButton';

/** The most pictures a recipe is read from at once (as with From pictures). */
const MOST_PAGES = 6;

interface Props {
	photos: File[];
	onPhotos: (photos: File[]) => void;
	onFlyer: () => void;
	onRecipe: () => void;
	onClose: () => void;
}

/**
 * Snap it, once there's a photo: what it is (a flyer or a recipe), another page of it, or take it again.
 * Nothing is sent until one is picked. A flyer is read from one photo, so over several it's a recipe.
 */
export default function SnapSheet({ photos, onPhotos, onFlyer, onRecipe, onClose }: Props) {
	const online = useOnline();
	// The month's flyers and recipes, said before picking (a recipe can still be typed in from the photo).
	const smart = useSmartLimit();
	const another = useRef<HTMLInputElement>(null);
	const retake = useRef<HTMLInputElement>(null);
	const [previews, setPreviews] = useState<string[]>([]);
	useEffect(() => {
		const urls = photos.map((p) => URL.createObjectURL(p));
		setPreviews(urls);
		return () => urls.forEach((u) => URL.revokeObjectURL(u));
	}, [photos]);

	const taken = (input: HTMLInputElement) => {
		const files = [...(input.files ?? [])];
		input.value = '';
		return files;
	};

	return (
		// A stray tap outside mustn't lose the photo.
		<Sheet label="Snap it" onClose={onClose} keepOpen className={`${s.capture} ${sheet.bottom}`}>
			<header className={sheet.head}>
				<h2 className={sheet.heading}>Snap it</h2>
				<CloseButton onClick={onClose} />
			</header>
			<div className={s.snapped}>
				{previews.map((url, i) => (
					<img key={url} src={url} alt={photos.length > 1 ? `Page ${i + 1}` : 'Your photo'} />
				))}
			</div>
			{!online && <p className={s.error}>{NEEDS_INTERNET}</p>}
			{online && <LimitNote limit={smart} />}
			{online && (
				<div className={s.choices}>
					{photos.length === 1 && (
						<Button block icon="📅" disabled={smart?.state === 'used'} onClick={onFlyer}>
							<span className={s.choice}>
								Add a flyer
								<small>Events, to-dos and lists</small>
							</span>
						</Button>
					)}
					<Button block icon="🍲" onClick={onRecipe}>
						<span className={s.choice}>
							Add a recipe
							<small>Ingredients and steps</small>
						</span>
					</Button>
				</div>
			)}
			<div className={sheet.actions}>
				{photos.length < MOST_PAGES && (
					<Button size="sm" icon="＋" onClick={() => another.current?.click()}>
						Another page
					</Button>
				)}
				<span className={sheet.spacer} />
				<Button size="sm" onClick={() => retake.current?.click()}>
					{photos.length > 1 ? 'Retake last' : 'Retake'}
				</Button>
			</div>
			<input
				ref={another}
				type="file"
				accept="image/*"
				multiple
				hidden
				onChange={(e) => {
					const more = taken(e.target);
					if (more.length) onPhotos([...photos, ...more].slice(0, MOST_PAGES));
				}}
			/>
			<input
				ref={retake}
				type="file"
				accept="image/*"
				hidden
				onChange={(e) => {
					const [again] = taken(e.target);
					if (again) onPhotos([...photos.slice(0, -1), again]);
				}}
			/>
		</Sheet>
	);
}
