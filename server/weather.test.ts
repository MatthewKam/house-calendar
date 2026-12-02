import { describe, expect, it } from 'vitest';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';
import { dressingHours, forecast, geocode, wearFor } from './weather.ts';
import type { AppleWeather, OpenMeteoAnswer, Want } from './weatherKit.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const FORECAST = {
	utc_offset_seconds: -25200,
	current: { temperature_2m: 73.5, apparent_temperature: 71.6, relative_humidity_2m: 44.6, weather_code: 2, is_day: 1 },
	daily: {
		time: ['2026-10-07', '2026-10-08'],
		temperature_2m_max: [88.4, 91.1],
		temperature_2m_min: [66.9, 68.1],
		apparent_temperature_max: [90.2, 94.6],
		apparent_temperature_min: [64.4, 66],
		weather_code: [0, 3],
		sunrise: ['2026-10-07T06:50', '2026-10-08T06:50'],
		sunset: ['2026-10-07T18:31', '2026-10-08T18:30'],
		precipitation_probability_max: [10, 60],
		cloud_cover_mean: [22.4, 90],
		wind_speed_10m_max: [8.6, 20],
	},
	// A cool morning that warms up: 55°F at 7, 80°F by 1.
	hourly: {
		time: ['2026-10-07T06:00', '2026-10-07T07:00', '2026-10-07T10:00', '2026-10-07T13:00', '2026-10-08T08:00'],
		temperature_2m: [52, 57, 70, 82, 44],
		apparent_temperature: [50, 55, 68, 80, 40],
		precipitation_probability: [0, 5, 10, 0, 90],
		weather_code: [0, 0, 1, 2, 61],
	},
};

/** Answers like the Census geocoder (when `censusFinds`) and Open-Meteo; records each URL. */
function fakeNet(calls: string[], censusFinds = true) {
	return (async (url: string) => {
		calls.push(url);
		if (url.includes('census.gov'))
			return json({ result: { addressMatches: censusFinds ? [{ coordinates: { x: -117.8, y: 33.7 } }] : [] } });
		if (url.includes('geocoding-api'))
			return json({ results: url.includes('Irvine') ? [{ latitude: 33.68, longitude: -117.82 }] : [] });
		return json(FORECAST);
	}) as unknown as typeof fetch;
}

function appWithHome(calls: string[], address: string | null) {
	const db = openDb(':memory:');
	if (address) db.prepare(`INSERT INTO settings (key, value) VALUES ('homeAddress', ?)`).run(JSON.stringify(address));
	return buildApp(db, { weatherFetch: fakeNet(calls) });
}

describe('weather', () => {
	it("returns now, today's high and low, rounded, and caches them", async () => {
		const calls: string[] = [];
		const app = appWithHome(calls, '1 Main St, Irvine, CA 92618');
		const res = await app.inject({ url: '/api/weather' });
		expect(res.json()).toEqual({
			temp: 74,
			feels: 72,
			high: 88,
			low: 67,
			humidity: 45,
			code: 2,
			isDay: true,
			// Home's 6:50 AM at UTC-7.
			sunrise: '2026-10-07T13:50:00.000Z',
			sunset: '2026-10-08T01:31:00.000Z',
			days: [
				{ date: '2026-10-07', high: 88, low: 67, code: 0, rain: 10, wind: 9, feelsHigh: 90, feelsLow: 64 },
				{ date: '2026-10-08', high: 91, low: 68, code: 3, rain: 60, wind: 20, feelsHigh: 95, feelsLow: 66 },
			],
			// No time now given: from the first hour.
			hours: [
				{ time: '2026-10-07T13:00:00.000Z', temp: 52, feels: 50, rain: 0, code: 0 },
				{ time: '2026-10-07T14:00:00.000Z', temp: 57, feels: 55, rain: 5, code: 0 },
				{ time: '2026-10-07T17:00:00.000Z', temp: 70, feels: 68, rain: 10, code: 1 },
				{ time: '2026-10-07T20:00:00.000Z', temp: 82, feels: 80, rain: 0, code: 2 },
				{ time: '2026-10-08T15:00:00.000Z', temp: 44, feels: 40, rain: 90, code: 61 },
			],
			rainChance: 10,
			cloudCover: 22,
			wind: 9,
			// Only today's hours out (7 to 3) count: the cool start means a jacket, the warm afternoon no pants.
			wear: { pants: false, jacket: true, rain: false },
			source: 'open-meteo',
		});
		expect(calls.find((u) => u.includes('open-meteo.com/v1/forecast'))).toContain('latitude=33.700&longitude=-117.800');
		await app.inject({ url: '/api/weather' });
		expect(calls).toHaveLength(2);
	});

	it('works out what to wear from how it feels while out, rain and wind', () => {
		const day = (feels: number[], rain = 0) => feels.map((f) => ({ feels: f, rain }));
		expect(wearFor(day([75, 85]), 5)).toEqual({ pants: false, jacket: false, rain: false });
		expect(wearFor(day([60, 68]), 5)).toEqual({ pants: true, jacket: false, rain: false });
		expect(wearFor(day([50, 62]), 5)).toEqual({ pants: true, jacket: true, rain: false });
		// A windy cool day, and a warm wet one.
		expect(wearFor(day([62, 66]), 25)).toEqual({ pants: true, jacket: true, rain: false });
		expect(wearFor(day([72, 78], 60), 5)).toEqual({ pants: false, jacket: false, rain: true });
	});

	it('dresses for the hours still ahead, so a warm afternoon drops the morning jacket', async () => {
		const at = (time: string) =>
			(async () => json({ ...FORECAST, current: { ...FORECAST.current, time } })) as unknown as typeof fetch;
		// At 1 PM only the 80°F hour is left; at 6 AM the cool start still counts.
		expect((await forecast({ lat: 33.7, lon: -117.8 }, at('2026-10-07T13:15'))).wear).toEqual({
			pants: false,
			jacket: false,
			rain: false,
		});
		expect((await forecast({ lat: 33.7, lon: -117.8 }, at('2026-10-07T06:00'))).wear).toEqual({
			pants: false,
			jacket: true,
			rain: false,
		});
		// School day, then the evening, then the rest of the night.
		expect([dressingHours(6), dressingHours(10), dressingHours(16), dressingHours(21)]).toEqual([
			[7, 15],
			[10, 15],
			[16, 20],
			[21, 23],
		]);
		// The hours graph, here with only a few hours in the forecast: all of them.
		expect((await forecast({ lat: 33.7, lon: -117.8 }, at('2026-10-07T10:20'))).hours.map((h) => h.feels)).toEqual([
			50, 55, 68, 80, 40,
		]);
		expect((await forecast({ lat: 33.7, lon: -117.8 }, at('2026-10-07T06:00'))).hours.map((h) => h.feels)).toEqual([
			50, 55, 68, 80, 40,
		]);
	});

	it('graphs a whole day, from a 3-hour mark before the last one at or before now', async () => {
		// Every hour from 7 PM the day before (6 hours before 1 AM, as asked for) to the day after.
		const times = Array.from({ length: 60 }, (_, i) => {
			const d = new Date(Date.UTC(2026, 9, 6, 19 + i));
			return d.toISOString().slice(0, 13) + ':00';
		});
		const hourly = {
			time: times,
			temperature_2m: times.map(() => 60),
			apparent_temperature: times.map(() => 60),
			precipitation_probability: times.map(() => 0),
			weather_code: times.map(() => 0),
		};
		const calls: string[] = [];
		const at = (time: string) =>
			(async (url: string) => {
				calls.push(url);
				return json({ ...FORECAST, hourly, current: { ...FORECAST.current, time } });
			}) as unknown as typeof fetch;
		// Home's clock, as hours of the day (the fake's offset is UTC-7).
		const graph = async (time: string) =>
			(await forecast({ lat: 33.7, lon: -117.8 }, at(time))).hours.map((h) =>
				new Date(Date.parse(h.time) - 7 * 3_600_000).toISOString().slice(5, 13),
			);
		// 7:40: the last mark is 6 AM, so 3 AM to 3 AM tomorrow (both ends).
		const morning = await graph('2026-10-07T07:40');
		expect([morning[0], morning.at(-1), morning.length]).toEqual(['10-07T03', '10-08T03', 25]);
		// 9:00 on the mark: 6 AM to 6 AM.
		expect((await graph('2026-10-07T09:00'))[0]).toBe('10-07T06');
		// 1:20 AM: 9 PM the day before (hours from before midnight, asked for).
		expect((await graph('2026-10-07T01:20'))[0]).toBe('10-06T21');
		expect(calls[0]).toContain('past_hours=6');
	});

	it("takes Apple's weather first, and Open-Meteo's when Apple's doesn't answer", async () => {
		const calls: string[] = [];
		const db = openDb(':memory:');
		db.prepare(`INSERT INTO settings (key, value) VALUES ('homeAddress', ?)`).run(
			JSON.stringify('1 Main St, Irvine, CA'),
		);
		let appleUp = true;
		const asked: Want[] = [];
		const apple: AppleWeather = {
			async lookUp(_place, want) {
				asked.push(want);
				if (!appleUp) throw new Error('WeatherKit answered 503');
				return FORECAST as unknown as OpenMeteoAnswer;
			},
		};
		const app = buildApp(db, { weatherFetch: fakeNet(calls), appleWeather: apple });
		const home = (await app.inject({ url: '/api/weather' })).json();
		expect([home.source, home.temp, home.wear]).toEqual(['apple', 74, { pants: false, jacket: true, rain: false }]);
		expect(asked).toEqual(['now']);
		expect(calls.some((u) => u.includes('/v1/forecast'))).toBe(false);
		// Open-Meteo's only (Surprise me): Apple's isn't asked.
		const forAi = (await app.inject({ url: '/api/weather?source=open-meteo' })).json();
		expect([forAi.source, asked.length]).toEqual(['open-meteo', 1]);
		// Somewhere else, with Apple's down: Open-Meteo's.
		appleUp = false;
		const there = await app.inject({ url: '/api/weather?lat=21.3&lon=-157.8' });
		expect([there.statusCode, there.json().source]).toEqual([200, 'open-meteo']);
		expect(calls.filter((u) => u.includes('/v1/forecast'))).toHaveLength(2);
	});

	it('keeps the last forecast through a restart, for up to a day', async () => {
		const db = openDb(':memory:');
		db.prepare(`INSERT INTO settings (key, value) VALUES ('homeAddress', ?)`).run(
			JSON.stringify('1 Main St, Irvine, CA'),
		);
		await buildApp(db, { weatherFetch: fakeNet([]) }).inject({ url: '/api/weather' });
		// Restarted with no way out: the address and the last forecast (20 minutes old) are still there.
		const down = (async () => {
			throw new TypeError('fetch failed');
		}) as unknown as typeof fetch;
		const age = (ms: number) => db.prepare(`UPDATE weather_saved SET at = at - ? WHERE key LIKE 'now:%'`).run(ms);
		age(20 * 60_000);
		const restarted = buildApp(db, { weatherFetch: down });
		const res = await restarted.inject({ url: '/api/weather' });
		expect([res.statusCode, res.json().temp]).toEqual([200, 74]);
		// Two days old is too old to show.
		age(2 * 24 * 3_600_000);
		expect((await restarted.inject({ url: '/api/weather' })).statusCode).toBe(502);
	});

	it('asks for a home address first', async () => {
		const res = await appWithHome([], null).inject({ url: '/api/weather' });
		expect(res.statusCode).toBe(404);
	});

	it('falls back to the town when the street address is not found', async () => {
		const calls: string[] = [];
		expect(await geocode('1 Main St, Irvine, CA 92618', fakeNet(calls, false))).toEqual({ lat: 33.68, lon: -117.82 });
		expect(calls[1]).toContain('name=Irvine');
	});
});

describe('weather away from home', () => {
	// Home in Irvine; Honolulu is far, Tustin is close by.
	const AT: Record<string, { x: number; y: number }> = {
		Irvine: { x: -117.8, y: 33.7 },
		Honolulu: { x: -157.86, y: 21.31 },
		Tustin: { x: -117.83, y: 33.74 },
	};
	const HAWAII = {
		utc_offset_seconds: -36000,
		daily: {
			time: ['2026-10-07', '2026-10-08', '2026-10-09'],
			temperature_2m_max: [84.2, 85, 83],
			temperature_2m_min: [72, 73.4, 71],
			apparent_temperature_max: [88, 90, 87],
			apparent_temperature_min: [74, 75, 73],
			weather_code: [1, 61, 2],
			precipitation_probability_max: [10, 70, 20],
			wind_speed_10m_max: [12, 15, 10],
		},
		hourly: {
			time: ['2026-10-08T09:00', '2026-10-08T10:00'],
			temperature_2m: [79.6, 81],
			apparent_temperature: [82, 84],
			precipitation_probability: [40, 50],
			weather_code: [61, 61],
		},
	};
	function setup(apple?: AppleWeather) {
		const calls: string[] = [];
		const net = (async (url: string) => {
			calls.push(url);
			if (url.includes('census.gov')) {
				const town = Object.keys(AT).find((t) => decodeURIComponent(url).includes(t));
				return json({ result: { addressMatches: town ? [{ coordinates: AT[town] }] : [] } });
			}
			if (url.includes('geocoding-api')) return json({ results: [] });
			return json(url.includes('forecast_days=16') ? HAWAII : FORECAST);
		}) as unknown as typeof fetch;
		const db = openDb(':memory:');
		db.prepare(`INSERT INTO settings (key, value) VALUES ('homeAddress', ?)`).run(
			JSON.stringify('1 Main St, Irvine, CA'),
		);
		const app = buildApp(db, { weatherFetch: net, appleWeather: apple });
		const add = async (title: string, location: string, allDay: boolean, start: string, end: string) =>
			(
				await app.inject({ method: 'POST', url: '/api/events', payload: { title, location, allDay, start, end } })
			).json().id as string;
		return { app, calls, add };
	}

	it("gives where this device is today's weather, rounded to about a kilometre", async () => {
		const { app, calls } = setup();
		const res = await app.inject({ url: '/api/weather?lat=21.30694&lon=-157.85833' });
		expect(res.statusCode).toBe(200);
		expect(calls.at(-1)).toContain('latitude=21.310&longitude=-157.860');
		expect((await app.inject({ url: '/api/weather?lat=200&lon=0' })).statusCode).toBe(400);
	});

	it('finds a place typed in, for its weather', async () => {
		const { app, calls } = setup();
		const res = await app.inject({ url: '/api/weather/place?q=' + encodeURIComponent('Honolulu, HI, USA') });
		expect(res.json()).toEqual({ lat: 21.31, lon: -157.86 });
		expect((await app.inject({ url: '/api/weather/place?q=Nowhere' })).statusCode).toBe(404);
		// Not found as an address: the town, but never "HI" or "USA" on their own.
		expect(
			calls.filter((u) => u.includes('geocoding-api')).map((u) => decodeURIComponent(u.split('name=')[1])),
		).toEqual(['Nowhere']);
	});

	it('forecasts far-away events on their days, and leaves nearby ones be', async () => {
		const { app, add } = setup();
		const trip = await add('Hawaii trip', 'Waikiki, Honolulu, HI', true, '2026-10-08', '2026-10-10');
		// 9 AM in Honolulu (UTC-10).
		const luau = await add(
			'Luau',
			'Beach, Honolulu, HI',
			false,
			'2026-10-08T19:00:00.000Z',
			'2026-10-08T21:00:00.000Z',
		);
		const park = await add(
			'Park',
			'1 Park Rd, Tustin, CA',
			false,
			'2026-10-08T19:00:00.000Z',
			'2026-10-08T20:00:00.000Z',
		);
		const far = await add('Next year', 'Waikiki, Honolulu, HI', true, '2027-10-08', '2027-10-09');
		const res = (await app.inject({ url: `/api/weather/events?ids=${[trip, luau, park, far].join(',')}` })).json();
		expect(Object.keys(res).sort()).toEqual([trip, luau, far].sort());
		expect(res[trip]).toEqual({
			miles: 2581,
			later: false,
			days: [
				{ date: '2026-10-08', high: 85, low: 73, code: 61, rain: 70, feelsHigh: 90, feelsLow: 75 },
				{ date: '2026-10-09', high: 83, low: 71, code: 2, rain: 20, feelsHigh: 87, feelsLow: 73 },
			],
			wear: { pants: false, jacket: false, rain: true },
			source: 'open-meteo',
		});
		expect(res[luau].at).toEqual({ temp: 80, feels: 82, rain: 40, code: 61 });
		expect(res[luau].days.map((d: { date: string }) => d.date)).toEqual(['2026-10-08']);
		expect(res[far]).toMatchObject({ days: [], wear: null, later: true });
	});

	it("goes to Open-Meteo for an event past Apple's 10 days", async () => {
		// Apple's days ahead stop before the trip.
		const apple: AppleWeather = {
			async lookUp() {
				return {
					...HAWAII,
					daily: Object.fromEntries(Object.entries(HAWAII.daily).map(([k, v]) => [k, v.slice(0, 1)])),
				} as unknown as OpenMeteoAnswer;
			},
		};
		const { app, add, calls } = setup(apple);
		const trip = await add('Hawaii trip', 'Waikiki, Honolulu, HI', true, '2026-10-08', '2026-10-10');
		const res = (await app.inject({ url: `/api/weather/events?ids=${trip}` })).json();
		expect(res[trip]).toMatchObject({ later: false, source: 'open-meteo' });
		expect(res[trip].days).toHaveLength(2);
		expect(calls.filter((u) => u.includes('forecast_days=16'))).toHaveLength(1);
	});
});
