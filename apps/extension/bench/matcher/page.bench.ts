import { describe, test } from 'vitest';

import { matchIndexedObservationBatch } from "@deepscope/detection/matcher";
import type { TechnologyDefinition } from "@deepscope/registry/types";
import type { NormalizedObservation, ObservationBatch } from "@deepscope/detection/observations";
import { normalizePageSignals } from "@deepscope/detection/observations/page";
import { normalizePackagedRegistryObservationKind, type PackagedRegistryObservationKind } from "@deepscope/detection/artifacts/packaged";
import { technologyDefinitions } from "@deepscope/registry";

import { page } from "../../src/tests/support/corpus.ts";
import { loadShard, parseShard, renderShard, type LoadedShard } from "../../src/tests/support/shards.ts";

/**
 * Real-catalog matcher cost for one generated store page (about 1,100 observations).
 *
 * One case matches on prehydrated shards. The other parses and hydrates the
 * same JSON before matching. Both run in Node with inputs already in memory.
 */

const registry = technologyDefinitions as readonly TechnologyDefinition[];
/** Choose sorted keyed-rule inputs from the selected packaged shard so benchmark cases remain deterministic. */
const keys = (kind: 'jsGlobal' | 'dom' | 'htmlMatch') => Object.keys(loadShard(registry, kind).index.keyedRules[kind] ?? {}).sort();
const signals = page({ globals: keys('jsGlobal'), selectors: keys('dom'), probes: keys('htmlMatch') });
const observations = normalizePageSignals(signals, { observedAt: 1 }).observations;

const parts = new Map<PackagedRegistryObservationKind, NormalizedObservation[]>();
for (const observation of observations) {
	const kind = normalizePackagedRegistryObservationKind(observation.kind);
	parts.set(kind, [...(parts.get(kind) ?? []), observation]);
}
const batches = [...parts].map(([kind, list]) => ({
	kind,
	json: renderShard(registry, kind),
	batch: { target: list[0]!.target, interface: 'extension', observedAt: 1, observations: list } satisfies ObservationBatch,
}));
const warm = new Map(batches.map(({ kind, json }) => [kind, parseShard(json, kind)]));

let sink = 0;

/** Match every partition against its shard. */
function run(shards: ReadonlyMap<PackagedRegistryObservationKind, LoadedShard>): void {
	for (const { kind, batch } of batches) {
		const shard = shards.get(kind)!;
		sink += matchIndexedObservationBatch({ registry: shard.technologies, batch, index: shard.index }).matches.length;
	}
}

describe('real-catalog page match', () => {
	test('match prehydrated shards', async ({ bench }) => {
		await bench('match prehydrated shards', () => run(warm)).run({ time: 5_000, iterations: 30, warmupIterations: 5 });
	});
	test('parse and hydrate shards, then match', async ({ bench }) => {
		await bench('parse and hydrate shards, then match', () => run(new Map(batches.map(({ kind, json }) => [kind, parseShard(json, kind)])))).run({ time: 5_000, iterations: 20, warmupIterations: 1 });
	});
});

export { sink };
