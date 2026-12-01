import { describe, expect, it } from 'vitest';
import { textureName, textureOf, textureUrl } from './texture';

describe('textures', () => {
	it('a pick that is gone, or never was, is none', () => {
		expect([textureOf('paper'), textureOf('velvet'), textureOf(null)]).toEqual(['paper', '', '']);
	});
	it('names and pictures', () => {
		expect([textureName('canvas-soft'), textureName(''), textureUrl('')]).toEqual(['Canvas soft', 'None', 'none']);
	});
});
