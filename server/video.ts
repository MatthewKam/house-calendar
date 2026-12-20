import { execFile, spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

// Videos for the album and screen saver: whatever the phone recorded (an iPhone's HEVC .mov, say)
// becomes an H.264 .mp4 that every browser and a Raspberry Pi can play: at most 1080p (1920 on the
// long side), 30 frames a second, its sound (AAC; the app plays every video muted for now, but it's
// kept for when sound is wanted), and the first 45 seconds.
// ffmpeg comes with the ffmpeg-static package, so nothing needs installing on the machine.

const run = promisify(execFile);
const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string | null;

/** The longest a video can be; longer ones keep their first 45 seconds. */
const MAX_SECONDS = 45;

interface VideoInfo {
	width: number;
	height: number;
	seconds: number;
}

/** A conversion that takes longer than this has got stuck: it's stopped, so the next can have its turn. */
const MAX_CONVERT_MS = 30 * 60_000;
/** The same, for looking at a file or taking a frame from it. */
const MAX_LOOK_MS = 60_000;

let turn = Promise.resolve();
/**
 * Runs `job` once every one before it is done: converting is heavy, so the whole server (every household)
 * does one video at a time. One that fails doesn't hold up the rest.
 */
export function inTurn(job: () => Promise<void>): Promise<void> {
	turn = turn.then(job).catch(() => {});
	return turn;
}

/** Reads a video's size and length from what ffmpeg prints about it. */
export function readInfo(text: string): VideoInfo | null {
	const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
	const v = /Video: [^\n]*?, (\d{2,5})x(\d{2,5})/.exec(text);
	if (!d || !v) return null;
	return { width: +v[1], height: +v[2], seconds: +d[1] * 3600 + +d[2] * 60 + +d[3] };
}

/**
 * What kind of video file it is, from its first bytes: an iPhone's .mov or an .mp4 (ISO "ftyp"), or a WebM or
 * .mkv (Matroska). Anything else is refused. ffmpeg is then told the kind instead of guessing it: left to
 * guess, a "video" that's really a playlist (HLS, concat) could make it read other files on the server.
 */
export async function containerOf(file: string): Promise<'mov' | 'matroska' | null> {
	const f = await open(file, 'r');
	try {
		const head = Buffer.alloc(12);
		const { bytesRead } = await f.read(head, 0, 12, 0);
		if (bytesRead >= 12 && head.toString('latin1', 4, 8) === 'ftyp') return 'mov';
		if (bytesRead >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
		return null;
	} finally {
		await f.close();
	}
}

/** What goes before an input: its kind, read from local files only. */
const inputOf = (format: 'mov' | 'matroska', file: string) => ['-f', format, '-protocol_whitelist', 'file', '-i', file];

async function info(format: 'mov' | 'matroska', file: string) {
	// With no output named, ffmpeg describes the file and exits with an error; the description is what we want.
	const out = await run(ffmpeg!, ['-hide_banner', ...inputOf(format, file)], { timeout: MAX_LOOK_MS }).catch(
		(e: { stderr?: string }) => ({
			stderr: e.stderr ?? '',
		}),
	);
	return readInfo(out.stderr);
}

/**
 * Converts `input` to the wall's .mp4 at `output` and a JPEG thumbnail at `thumb`, reporting how far
 * along it is (0 to 1) as it goes.
 */
export async function convertVideo(
	input: string,
	output: string,
	thumb: string,
	onProgress: (f: number) => void = () => {},
	/** Stops it (the household's closing). */
	signal?: AbortSignal,
): Promise<VideoInfo> {
	if (!ffmpeg) throw new Error('ffmpeg is missing (npm install ffmpeg-static)');
	const format = await containerOf(input);
	if (!format) throw new Error("That isn't a video this can play");
	// How much there is to convert, for the progress.
	const total = Math.min(MAX_SECONDS, (await info(format, input))?.seconds ?? MAX_SECONDS);
	await new Promise<void>((resolve, reject) => {
		const p = spawn(
			ffmpeg,
			[
				'-hide_banner',
				'-y',
				...inputOf(format, input),
				'-t',
				String(MAX_SECONDS),
				'-map',
				'0:v:0',
				// Its sound, if it has any (kept, though the app plays videos muted for now).
				'-map',
				'0:a:0?',
				'-c:a',
				'aac',
				'-b:a',
				'128k',
				// Fit inside 1920x1920 (keeping its shape), even sizes (H.264 needs them), 30 fps at most.
				'-vf',
				"scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30",
				'-c:v',
				'libx264',
				'-preset',
				'veryfast',
				'-crf',
				'23',
				'-pix_fmt',
				'yuv420p',
				// The index at the front, so it starts playing before it's all downloaded.
				// No metadata (where it was filmed, the phone, the date): only the picture is kept.
				'-map_metadata',
				'-1',
				'-map_chapters',
				'-1',
				'-movflags',
				'+faststart',
				// "out_time_us=..." lines as it goes: how much is done.
				'-progress',
				'pipe:1',
				'-nostats',
				output,
			],
			{ signal, timeout: MAX_CONVERT_MS, killSignal: 'SIGKILL' },
		);
		let errors = '';
		p.stdout.on('data', (chunk: Buffer) => {
			const done = /out_time_us=(\d+)/.exec(
				chunk
					.toString()
					.split('\n')
					.filter((l) => l.startsWith('out_time_us='))
					.at(-1) ?? '',
			);
			if (done && total > 0) onProgress(Math.min(0.99, +done[1] / 1e6 / total));
		});
		p.stderr.on('data', (chunk: Buffer) => (errors = (errors + chunk.toString()).slice(-2000)));
		p.on('error', reject);
		p.on('close', (code) =>
			code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${errors.trim().split('\n').at(-1)}`)),
		);
	});
	const meta = await info('mov', output);
	if (!meta) throw new Error("Couldn't read the converted video");
	// A frame from just in, 480 on its long side, for the album grid (and behind the video while it loads).
	await run(
		ffmpeg,
		[
			'-hide_banner',
			'-y',
			'-ss',
			String(Math.min(0.5, meta.seconds / 2)),
			...inputOf('mov', output),
			'-frames:v',
			'1',
			'-vf',
			"scale='if(gt(iw,ih),480,-2)':'if(gt(iw,ih),-2,480)'",
			'-q:v',
			'4',
			thumb,
		],
		{ timeout: MAX_LOOK_MS },
	);
	return meta;
}
