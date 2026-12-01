import type { AppKind } from '../../../shared/calendarApps.ts';

// The apps that can be synced into the calendar (Settings → Calendars → Apps): what each is called, and where
// it keeps its calendar link. A new one is a line here and in shared/calendarApps.ts.

export interface AppInfo {
	id: AppKind;
	name: string;
	/** Under its name, where the apps are picked from. */
	detail: string;
	icon: string;
	/** How to get its link, a step at a time. */
	steps: string[];
	/** What to know when the steps don't match what they see. */
	help: string;
	/** An example of what to call it. */
	example: string;
}

export const APPS: AppInfo[] = [
	{
		id: 'gamechanger',
		name: 'GameChanger',
		detail: 'A team’s games and practices',
		icon: '⚾',
		steps: [
			'Open the team in the GameChanger app.',
			'Tap the gear, then Schedule Sync.',
			'Tap Sync Schedule to Your Calendar, then Copy Calendar Link.',
			'Come back here and paste it below.',
		],
		help: 'Players, parents and staff get practices too; followers get only games. No Schedule Sync? Ask the team’s manager for the link.',
		example: 'Baseball',
	},
	{
		id: 'other',
		name: 'Another app',
		detail: 'A school, club or any app with a calendar link',
		icon: '🔗',
		steps: [
			'In the app or on its website, look for Subscribe, Sync calendar or Export calendar.',
			'Copy the calendar link. It often starts with webcal:// or ends in .ics.',
			'Come back here and paste it below.',
		],
		help: 'It has to be a link. A calendar file you download doesn’t stay up to date.',
		example: 'School',
	},
];

export const appInfo = (id: AppKind) => APPS.find((a) => a.id === id) ?? APPS[APPS.length - 1];

/** "24 events coming up". */
export const comingText = (n: number) =>
	n === 0 ? 'nothing coming up yet' : `${n} ${n === 1 ? 'event' : 'events'} coming up`;

/** What an event's details say about the app it's from, and where to change it. */
export function fromApp(calendar: string, kind: AppKind | undefined) {
	const app = kind && kind !== 'other' ? appInfo(kind).name : null;
	return {
		from: app && app.toLowerCase() !== calendar.toLowerCase() ? `${calendar} (${app})` : calendar,
		change: app ? `To change the event itself, use ${app}.` : 'To change the event itself, use the app it comes from.',
	};
}
