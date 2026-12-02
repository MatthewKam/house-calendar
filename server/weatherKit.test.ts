import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { appleWeather, fromApple, wmo } from './weatherKit.ts';

// 2026-10-07 in Honolulu (UTC-10, no daylight saving): 8 AM there is 18:00 UTC.
const ANSWER = {
	currentWeather: {
		asOf: '2026-10-07T18:20:00Z',
		temperature: 25,
		temperatureApparent: 27,
		humidity: 0.62,
		conditionCode: 'PartlyCloudy',
		daylight: true,
	},
	forecastDaily: {
		days: [
			{
				forecastStart: '2026-10-07T10:00:00Z',
				temperatureMax: 30,
				temperatureMin: 22,
				conditionCode: 'ScatteredShowers',
				precipitationChance: 0.4,
				sunrise: '2026-10-07T16:20:00Z',
				sunset: '2026-10-08T04:05:00Z',
				windSpeedMax: 32.18688,
			},
			{
				forecastStart: '2026-10-08T10:00:00Z',
				temperatureMax: 29,
				temperatureMin: 21,
				conditionCode: 'Clear',
				daytimeForecast: { cloudCover: 0.1, windSpeed: 16.09344 },
			},
		],
	},
	forecastHourly: {
		hours: [
			{
				forecastStart: '2026-10-07T18:00:00Z',
				temperature: 25,
				temperatureApparent: 27,
				precipitationChance: 0.1,
				conditionCode: 'MostlyClear',
				cloudCover: 0.2,
				windSpeed: 10,
			},
			{
				forecastStart: '2026-10-07T19:00:00Z',
				temperature: 26,
				temperatureApparent: 29,
				precipitationChance: 0.5,
				conditionCode: 'Rain',
				cloudCover: 0.6,
				windSpeed: 12,
			},
		],
	},
};

describe("Apple's weather", () => {
	it("reads Apple's answer as Open-Meteo's: °F, mph, %, WMO codes, the place's clock", () => {
		const w = fromApple(ANSWER, 'Pacific/Honolulu', 8, Date.parse('2026-10-07T18:20:00Z'));
		expect(w.utc_offset_seconds).toBe(-36000);
		expect(w.current).toEqual({
			time: '2026-10-07T08:20',
			temperature_2m: 77,
			apparent_temperature: 80.6,
			relative_humidity_2m: 62,
			weather_code: 2,
			is_day: 1,
		});
		expect(w.daily.time).toEqual(['2026-10-07', '2026-10-08']);
		expect(w.daily.temperature_2m_max).toEqual([86, 84.2]);
		expect(w.daily.weather_code).toEqual([80, 0]);
		expect(w.daily.sunrise[0]).toBe('2026-10-07T06:20');
		expect(w.daily.precipitation_probability_max).toEqual([40, 0]);
		// The day's own hours give how warm it feels at most and least, and its cloud; none on the second day.
		expect([w.daily.apparent_temperature_max[0], w.daily.apparent_temperature_min[0]]).toEqual([84.2, 80.6]);
		expect(w.daily.apparent_temperature_max[1]).toBeNull();
		expect(w.daily.cloud_cover_mean.map(Math.round)).toEqual([40, 10]);
		expect(w.daily.wind_speed_10m_max.map(Math.round)).toEqual([20, 10]);
		expect(w.hourly.time).toEqual(['2026-10-07T08:00', '2026-10-07T09:00']);
		expect(w.hourly.weather_code).toEqual([1, 63]);
	});

	it("picks the icon's code from Apple's conditions", () => {
		expect(
			[
				'Clear',
				'MostlyCloudy',
				'Foggy',
				'Drizzle',
				'HeavyRain',
				'Flurries',
				'Blizzard',
				'IsolatedThunderstorms',
				'Hail',
				'Something new',
			].map(wmo),
		).toEqual([0, 3, 45, 53, 65, 71, 75, 95, 96, 3]);
	});

	it('signs its own token and asks in the place’s time zone', async () => {
		const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
		const asked: { url: string; auth: string }[] = [];
		const net = (async (url: string, init: RequestInit) => {
			asked.push({ url, auth: (init.headers as Record<string, string>).Authorization });
			return new Response(JSON.stringify(ANSWER));
		}) as unknown as typeof fetch;
		const apple = appleWeather({
			key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().replace(/\n/g, '\\n'),
			keyId: 'KEY123',
			teamId: 'TEAM45',
			serviceId: 'com.sprigfamily.app',
		});
		const w = await apple.lookUp({ lat: 21.31, lon: -157.86 }, 'now', net);
		expect(w.timezone).toBe('Pacific/Honolulu');
		const url = new URL(asked[0].url);
		expect(url.pathname).toBe('/api/v1/weather/en/21.310/-157.860');
		expect(url.searchParams.get('timezone')).toBe('Pacific/Honolulu');
		expect(url.searchParams.get('dataSets')).toBe('currentWeather,forecastDaily,forecastHourly');
		const [head, body, sig] = asked[0].auth.replace('Bearer ', '').split('.');
		const part = (p: string) => JSON.parse(Buffer.from(p, 'base64url').toString());
		expect(part(head)).toEqual({ alg: 'ES256', kid: 'KEY123', id: 'TEAM45.com.sprigfamily.app' });
		expect(part(body)).toMatchObject({ iss: 'TEAM45', sub: 'com.sprigfamily.app' });
		expect(
			verify(
				'sha256',
				Buffer.from(`${head}.${body}`),
				{ key: publicKey, dsaEncoding: 'ieee-p1363' },
				Buffer.from(sig, 'base64url'),
			),
		).toBe(true);
		// Refused: an error, so Open-Meteo stands in.
		const refused = (async () => new Response('', { status: 401 })) as unknown as typeof fetch;
		await expect(apple.lookUp({ lat: 21.31, lon: -157.86 }, 'ahead', refused)).rejects.toThrow('401');
	});
});
