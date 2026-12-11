import type { Sources, Technology, Rule } from './source.ts';
/**
 * Print registry counts and compiler diagnostic counts for a bundled registry source.
 *
 * Usage: node tools/registry/stats.ts [apps/extension/.wxt/registry-sources.mjs]
 *
 * `wxt prepare` writes `.wxt/registry-sources.mjs`, which exports the merged
 * `technologies` list and `compileTechnologyRegistry`.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const file = resolve(process.argv[2] ?? 'apps/extension/.wxt/registry-sources.mjs');
const { technologies, compileTechnologyRegistry }: Sources = await import(pathToFileURL(file).href);
const artifact = compileTechnologyRegistry({ technologies, sourceKind: 'typescript-definition' });

const diagnostics: Record<string, number> = {};
for (const diagnostic of artifact.diagnostics) {
	const key = `${diagnostic.severity}:${diagnostic.code}`;
	diagnostics[key] = (diagnostics[key] ?? 0) + 1;
}
const rulesByKind: Record<string, number> = {};
for (const technology of technologies) {
	for (const rule of technology.rules) rulesByKind[rule.kind] = (rulesByKind[rule.kind] ?? 0) + 1;
}

console.log(JSON.stringify({
	technologies: technologies.length,
	compiledTechnologies: artifact.technologies.length,
	authoredRules: Object.values(rulesByKind).reduce((sum, count) => sum + count, 0),
	matcherRules: artifact.matcherIndex.ruleCount,
	diagnostics: artifact.diagnostics.length,
	diagnosticsByCode: Object.fromEntries(Object.entries(diagnostics).sort()),
	rulesByKind: Object.fromEntries(Object.entries(rulesByKind).sort()),
}, null, '\t'));
