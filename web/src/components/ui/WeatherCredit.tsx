import type { Weather } from '../../lib/types';
import s from './styles/WeatherCredit.module.css';

/** Apple's page of where its weather comes from, which it asks to be linked beside its logo. */
const LEGAL = 'https://developer.apple.com/weatherkit/data-source-attribution/';

/**
 * " Weather" under a forecast from Apple (WeatherKit), as Apple asks wherever its weather shows: its
 * logo, black on light and white on dark, linked to its data sources. Nothing when the forecast is
 * Open-Meteo's (Apple's didn't answer).
 */
export default function WeatherCredit({ source }: { source?: Weather['source'] }) {
	if (source !== 'apple') return null;
	const set = (c: 'blk' | 'wht') =>
		`/apple-weather/${c}@1x.png 1x, /apple-weather/${c}@2x.png 2x, /apple-weather/${c}@3x.png 3x`;
	return (
		<a className={s.credit} href={LEGAL} target="_blank" rel="noreferrer">
			<img className={s.light} src="/apple-weather/blk@1x.png" srcSet={set('blk')} alt="Apple Weather" />
			<img className={s.dark} src="/apple-weather/wht@1x.png" srcSet={set('wht')} alt="" aria-hidden="true" />
			<span className={s.sources}>Data sources</span>
		</a>
	);
}
