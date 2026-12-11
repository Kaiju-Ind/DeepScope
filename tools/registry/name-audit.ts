import type { Sources, Technology, Rule } from './source.ts';
/**
 * Report distinct technology ids that share a display name or website, which
 * usually means one product is defined twice (for example `solid` and `solidjs`).
 *
 * Usage: node tools/registry/name-audit.ts [apps/extension/.wxt/registry-sources.mjs]
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { technologies }: Sources = await import(pathToFileURL(resolve(process.argv[2] ?? 'apps/extension/.wxt/registry-sources.mjs')).href);
/** Group likely equivalent names after removing a JavaScript suffix and non-alphanumeric spelling differences. */
const key = (value: string) => value.toLowerCase().replace(/\.js$|js$/, '').replace(/[^a-z0-9]+/g, '');
/** Normalize scheme, common www prefix and trailing slashes for website collision review. */
const site = (value: string) => value.toLowerCase().replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/+$/, '');
/** Report only normalization keys shared by multiple technologies, retaining each original technology ID. */
const group = (fn: (technology: Technology) => string) => {
	const map = new Map<string, string[]>();
	for (const technology of technologies) map.set(fn(technology), [...(map.get(fn(technology)) ?? []), technology.id]);
	return [...map].filter(([, ids]) => ids.length > 1).map(([k, ids]) => `${k}: ${ids.join(', ')}`);
};
const byName = group((technology) => key(technology.name));
const byWebsite = group((technology) => site(technology.website));
console.log(JSON.stringify({ sameName: byName.length, sameWebsite: byWebsite.length, byName, byWebsite }, null, '\t'));
