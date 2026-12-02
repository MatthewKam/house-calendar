import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import tzLookup from '@photostructure/tz-lookup';

// Apple's weather (WeatherKit), the main source; Open-Meteo stands in when it fails (weather.ts). Signed
// with a key from Apple Developer → Keys with WeatherKit turned on (a .p8, like the push key). Apple's
// answer is turned into Open-Meteo's shape (°F, mph, WMO codes, the place's clock), so the forecast is
// read the same way from either.

export interface WeatherKitKey {
	/** The .p8 file's text (WEATHERKIT_KEY); `\n` written out in a secret is read as a line break. */
	key: string;
	/** The key's ID beside it in Apple Developer (WEATHERKIT_KEY_ID). */
	keyId: string;
	/** The developer team (WEATHERKIT_TEAM_ID, else APNS_TEAM_ID). */
	teamId: string;
	/** The App ID with WeatherKit turned on (WEATHERKIT_SERVICE_ID, else the app's bundle ID). */
	serviceId: string;
}

/** How a place's weather is asked for: today's (now, the hours around it, the week) or the days ahead (events). */
export type Want = 'now' | 'ahead';

export interface AppleWeather {
	/** The weather at a place, in Open-Meteo's shape. Throws when Apple can't answer. */
	lookUp(place: { lat: number; lon: number }, want: Want, fetchImpl: typeof fetch): Promise<OpenMeteoAnswer>;
}

/** The parts of Open-Meteo's answer weather.ts reads (the place's clock: "2026-10-07T06:50"). */
export interface OpenMeteoAnswer {
	utc_offset_seconds: number;
	timezone: string;
	current?: {
		time: string;
		temperature_2m: number;
		apparent_temperature: number;
		relative_humidity_2m: number;
		weather_code: number;
		is_day: number;
	};
	daily: {
		time: string[];
		temperature_2m_max: number[];
		temperature_2m_min: number[];
		apparent_temperature_max: (number | null)[];
		apparent_temperature_min: (number | null)[];
		weather_code: number[];
		sunrise: string[];
		sunset: string[];
		precipitation_probability_max: number[];
		cloud_cover_mean: number[];
		wind_speed_10m_max: number[];
	};
	hourly: {
		time: string[];
		temperature_2m: number[];
		apparent_temperature: number[];
		precipitation_probability: number[];
		weather_code: number[];
	};
}

/** Apple takes a token up to an hour old; a new one is made after 50 minutes. */
const TOKEN_AGE = 50 * 60_000;
/** Hours gone by that today's graph asks for (as Open-Meteo's past_hours). */
const PAST_HOURS = 6;
/** Today and the next seven days for today's weather; as far as Apple goes (10 days) for events. */
const DAYS = { now: 8, ahead: 10 };

export function appleWeather({ key, keyId, teamId, serviceId }: WeatherKitKey): AppleWeather {
	const privateKey: KeyObject = createPrivateKey(key.replace(/\\n/g, '\n'));
	let token = { value: '', at: 0 };
	const bearer = () => {
		const now = Date.now();
		if (now - token.at > TOKEN_AGE) {
			const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
			const iat = Math.floor(now / 1000);
			const head = `${part({ alg: 'ES256', kid: keyId, id: `${teamId}.${serviceId}` })}.${part({ iss: teamId, iat, exp: iat + 3600, sub: serviceId })}`;
			const signature = sign('sha256', Buffer.from(head), { key: privateKey, dsaEncoding: 'ieee-p1363' });
			token = { value: `${head}.${signature.toString('base64url')}`, at: now };
		}
		return token.value;
	};
	return {
		async lookUp(place, want, fetchImpl) {
			const timeZone = tzLookup(place.lat, place.lon);
			const now = Date.now();
			const hour = now - (now % 3_600_000);
			const days = DAYS[want];
			const query = new URLSearchParams({
				dataSets: want === 'now' ? 'currentWeather,forecastDaily,forecastHourly' : 'forecastDaily,forecastHourly',
				timezone: timeZone,
				hourlyStart: new Date(hour - (want === 'now' ? PAST_HOURS : 0) * 3_600_000).toISOString(),
				hourlyEnd: new Date(hour + days * 24 * 3_600_000).toISOString(),
			});
			const res = await fetchImpl(
				`https://weatherkit.apple.com/api/v1/weather/en/${place.lat.toFixed(3)}/${place.lon.toFixed(3)}?${query}`,
				{ headers: { Authorization: `Bearer ${bearer()}` }, signal: AbortSignal.timeout(10_000) },
			);
			if (!res.ok) throw new Error(`WeatherKit answered ${res.status}`);
			return fromApple(await res.json(), timeZone, days, now);
		},
	};
}

interface AppleHour {
	forecastStart: string;
	temperature: number;
	temperatureApparent?: number;
	precipitationChance?: number;
	conditionCode: string;
	cloudCover?: number;
	windSpeed?: number;
}
interface AppleDay {
	forecastStart: string;
	temperatureMax: number;
	temperatureMin: number;
	conditionCode: string;
	precipitationChance?: number;
	sunrise?: string;
	sunset?: string;
	windSpeedMax?: number;
	daytimeForecast?: { cloudCover?: number; windSpeed?: number };
}
interface AppleAnswer {
	currentWeather?: {
		asOf: string;
		temperature: number;
		temperatureApparent?: number;
		humidity?: number;
		conditionCode: string;
		daylight?: boolean;
	};
	forecastDaily?: { days: AppleDay[] };
	forecastHourly?: { hours: AppleHour[] };
}

const fahrenheit = (c: number) => (c * 9) / 5 + 32;
const mph = (kmh: number) => kmh / 1.609344;
const percent = (fraction = 0) => fraction * 100;

/** Apple's answer as Open-Meteo would have given it, on the place's clock; `now` for the offset. */
export function fromApple(a: AppleAnswer, timeZone: string, days: number, now = Date.now()): OpenMeteoAnswer {
	const clock = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	});
	const local = (iso: string | number) => {
		const p = Object.fromEntries(clock.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
		return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
	};
	const minute = now - (now % 60_000);
	const offset = (Date.parse(`${local(minute)}:00Z`) - minute) / 1000;
	const hours = a.forecastHourly?.hours ?? [];
	const dayList = (a.forecastDaily?.days ?? []).slice(0, days);
	const hourTimes = hours.map((h) => local(h.forecastStart));
	// The day's own hours: how warm it feels at most and least, average cloud, strongest wind.
	const ofDay = (date: string) => hours.filter((_, i) => hourTimes[i].startsWith(date));
	const most = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
	const least = (xs: number[]) => (xs.length ? Math.min(...xs) : null);
	const dates = dayList.map((d) => local(d.forecastStart).slice(0, 10));
	const daily = dayList.map((d, i) => {
		const own = ofDay(dates[i]);
		const feels = own.map((h) => fahrenheit(h.temperatureApparent ?? h.temperature));
		const clouds = own.map((h) => percent(h.cloudCover));
		const wind = d.windSpeedMax ?? most(own.map((h) => h.windSpeed ?? 0)) ?? d.daytimeForecast?.windSpeed ?? 0;
		return {
			feelsHigh: most(feels),
			feelsLow: least(feels),
			cloud: clouds.length ? clouds.reduce((s, c) => s + c, 0) / clouds.length : percent(d.daytimeForecast?.cloudCover),
			wind: mph(wind),
		};
	});
	const c = a.currentWeather;
	return {
		utc_offset_seconds: offset,
		timezone: timeZone,
		...(c
			? {
					current: {
						time: local(c.asOf),
						temperature_2m: fahrenheit(c.temperature),
						apparent_temperature: fahrenheit(c.temperatureApparent ?? c.temperature),
						relative_humidity_2m: percent(c.humidity),
						weather_code: wmo(c.conditionCode),
						is_day: c.daylight === false ? 0 : 1,
					},
				}
			: {}),
		daily: {
			time: dates,
			temperature_2m_max: dayList.map((d) => fahrenheit(d.temperatureMax)),
			temperature_2m_min: dayList.map((d) => fahrenheit(d.temperatureMin)),
			apparent_temperature_max: daily.map((d) => d.feelsHigh),
			apparent_temperature_min: daily.map((d) => d.feelsLow),
			weather_code: dayList.map((d) => wmo(d.conditionCode)),
			// No sunrise (far north in winter): the day's start stands in.
			sunrise: dayList.map((d) => local(d.sunrise ?? d.forecastStart)),
			sunset: dayList.map((d) => local(d.sunset ?? d.forecastStart)),
			precipitation_probability_max: dayList.map((d) => percent(d.precipitationChance)),
			cloud_cover_mean: daily.map((d) => d.cloud),
			wind_speed_10m_max: daily.map((d) => d.wind),
		},
		hourly: {
			time: hourTimes,
			temperature_2m: hours.map((h) => fahrenheit(h.temperature)),
			apparent_temperature: hours.map((h) => fahrenheit(h.temperatureApparent ?? h.temperature)),
			precipitation_probability: hours.map((h) => percent(h.precipitationChance)),
			weather_code: hours.map((h) => wmo(h.conditionCode)),
		},
	};
}

/** Apple's condition ("PartlyCloudy", "ScatteredThunderstorms") as the WMO code that picks the icon (web/src/lib/weather.ts). */
export function wmo(condition: string): number {
	const c = condition.toLowerCase();
	if (c === 'hail') return 96;
	if (/thunder|storm|hurricane|tornado/.test(c)) return 95;
	if (c === 'freezingrain' || c === 'freezingdrizzle') return c === 'freezingrain' ? 66 : 56;
	if (/heavysnow|blizzard|blowingsnow/.test(c)) return 75;
	if (/flurries/.test(c)) return 71;
	if (/snow|sleet|wintrymix/.test(c)) return 73;
	if (c === 'drizzle') return 53;
	if (c === 'heavyrain') return 65;
	if (/showers/.test(c)) return 80;
	if (/rain/.test(c)) return 63;
	if (/fog|haze|smok|dust/.test(c)) return 45;
	if (c === 'partlycloudy') return 2;
	if (c === 'mostlycloudy' || c === 'cloudy') return 3;
	if (c === 'mostlyclear' || c === 'breezy' || c === 'windy') return 1;
	if (c === 'clear' || c === 'hot' || c === 'frigid') return 0;
	return 3;
}
