/** The background textures in public/textures/, and what each looks like. */
export const TEXTURES = [
	['bark', 'dense sideways grain'],
	['brushed', 'soft sideways streaks'],
	['canvas', 'an even grid of fine dots'],
	['cloud', 'big soft clouds'],
	['flecks', 'scattered short flecks'],
	['linen', 'sideways streaks, like linen'],
	['paper', 'fine speckle, like paper'],
	['stone', 'scratchy speckle, like stone'],
	['canvas-soft', 'a fainter canvas'],
	['linen-soft', 'a fainter linen'],
	['paper-soft', 'a fainter paper'],
] as const;

/** A texture as a background picture ('' for none). */
export const textureUrl = (name: string) => (name ? `url('/textures/${name}.png')` : 'none');
