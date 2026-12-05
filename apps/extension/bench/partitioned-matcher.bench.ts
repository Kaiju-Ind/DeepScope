import { beforeAll, describe, expect, test } from 'vitest';

import { createEvidenceCandidateBatch, refineEvidenceCandidateBatch } from "@deepscope/detection/candidates";
import { emitSiteAnalysisFromRefinedCandidates } from "@deepscope/detection/emission";
import type { SiteAnalysis } from "@deepscope/detection/types";
import { matchIndexedObservationBatch } from "@deepscope/detection/matcher";
import { createCompiledDetectionRegistry } from "@deepscope/detection/registry/graph";
import type { DetectionRule } from "@deepscope/registry/rules";
import type { MatcherTechnologyType, TechnologyDefinition } from "@deepscope/registry/types";
import { createMatcherPartitionTasks, createMatcherPipelineResult } from "../src/lib/matcher/index.ts";
import { createObservationKindTechnologyRegistry } from "@deepscope/detection/artifacts/packaged";
import { normalizePageSignals, type NormalizedObservationKind, type ObservationBatch } from "@deepscope/detection/observations";
import { createObservationMatcherIndex } from "@deepscope/detection/matcher/routing";
import { makePageSignals } from "@deepscope/detection/testing/fixtures";

/** Number of generated technologies used to approximate the shipped registry scale. */
const LARGE_REGISTRY_SIZE = 1_000;

/** Vitest benchmark settings tuned for local regression checks without excessive CI cost. */
const BENCHMARK_OPTIONS = {
	time: 1_000,
	warmupTime: 250,
	iterations: 64,
	warmupIterations: 16,
} as const;

/** Visible benchmark sink used because Tinybench does not expose `do_not_optimize()`. */
let consumedResultCount = 0;

/** Consume benchmark output through a visible side effect. */
function consumeResultCount(count: number): void {
	consumedResultCount = (consumedResultCount + count) % Number.MAX_SAFE_INTEGER;
}

/** Create a mixed registry with cheap key routes and expensive URL/content routes. */
function createBenchmarkRegistry(): TechnologyDefinition[] {
	return Array.from({ length: LARGE_REGISTRY_SIZE }, (_item, index) => {
		const rules: DetectionRule[] = [
			{ kind: 'meta', key: `generator-${index}`, valuePattern: /matched-generator/ },
			{ kind: 'dom', selector: `[data-tech-${index}]` },
			{ kind: 'scriptSrc', pattern: new RegExp(`tech-${index}\\.js`) },
			{ kind: 'resourceUrl', pattern: new RegExp(`resource-${index}\\.js`) },
			{ kind: 'scriptContent', pattern: new RegExp(`__TECH_${index}__`) },
		];

		return {
			id: `tech-${index}`,
			name: `Tech ${index}`,
			website: `https://tech-${index}.example`,
			categories: ['framework'],
			rules,
		};
	});
}

/** Create a heavy page snapshot that mixes fast metadata with many asset URLs. */
function createBenchmarkBatch(): ObservationBatch {
	return normalizePageSignals(makePageSignals({
		meta: { 'generator-10': ['matched-generator'] },
		dom: { selectors: { '[data-tech-20]': true } },
		scripts: Array.from({ length: 500 }, (_item, index) => `https://cdn.example/tech-${index}.js`),
		resources: Array.from({ length: 500 }, (_item, index) => ({
			url: `https://cdn.example/resource-${index}.js`,
			initiatorType: 'script',
		})),
		scriptContents: Array.from({ length: 25 }, (_item, index) => `window.__TECH_${index}__ = true;`),
	}));
}

const registry = createBenchmarkRegistry();
const matcherIndex = createObservationMatcherIndex(registry);
const shardArtifactByKind = new Map<NormalizedObservationKind, { readonly registry: readonly MatcherTechnologyType[]; readonly index: ReturnType<typeof createObservationMatcherIndex> }>();
const relationshipGraph = createCompiledDetectionRegistry(registry);
const batch = createBenchmarkBatch();
const job = {
	jobId: 'benchmark-job',
	tabId: 1,
	windowId: 1,
	expectedUrl: batch.target.url,
} as const;

/** Match the complete batch and emit the same public results as the partitioned paths. */
function matchWholeBatch(): SiteAnalysis {
	const matches = matchIndexedObservationBatch({ registry, batch, index: matcherIndex });
	const candidates = createEvidenceCandidateBatch({ registry, evidence: matches.evidenceBatch });
	const refined = refineEvidenceCandidateBatch({ batch: candidates, compiledRegistry: relationshipGraph });
	return emitSiteAnalysisFromRefinedCandidates({ batch: refined, analyzedAt: batch.observedAt }).analysis;
}

/** Cache each observation-kind registry and index outside repeated benchmark execution. */
function getShardArtifact(kind: NormalizedObservationKind) {
	const existing = shardArtifactByKind.get(kind);
	if (existing) {
		return existing;
	}

	const shardRegistry = createObservationKindTechnologyRegistry(registry, kind);
	const artifact = {
		registry: shardRegistry,
		index: createObservationMatcherIndex(shardRegistry),
	};
	shardArtifactByKind.set(kind, artifact);
	return artifact;
}

/** Match partitions and merge their evidence on the current thread. */
function matchPartitionedBatch(): SiteAnalysis {
	const partitions = createMatcherPartitionTasks({ job, batch }).map((task) => {
		const indexed = matchIndexedObservationBatch({ registry, batch: task.batch, index: matcherIndex });
		const observationIndexes = new Map(task.batch.observations.map((observation, index) => [
			observation,
			task.observationIndexes[index] ?? index,
		]));

		return {
			job: task.job,
			partitionId: task.partitionId,
			kind: task.kind,
			priority: task.priority,
			observationCount: task.batch.observations.length,
			matches: indexed.matches.map((match, matchIndex) => ({
				observationIndex: observationIndexes.get(match.observation) ?? matchIndex,
				matchIndex,
				match,
			})),
			diagnostics: indexed.diagnostics,
			completedAt: batch.observedAt,
		};
	});
	const result = createMatcherPipelineResult({
		batch,
		registry,
		relationshipGraph,
		partitions,
	});
	return result.analysis;
}

/** Run the partitioned path with the same kind-sharded registries workers load. */
function matchShardedBatch(): SiteAnalysis {
	const partitions = createMatcherPartitionTasks({ job, batch }).map((task) => {
		const shard = getShardArtifact(task.kind);
		const indexed = matchIndexedObservationBatch({ registry: shard.registry, batch: task.batch, index: shard.index });
		const observationIndexes = new Map(task.batch.observations.map((observation, index) => [
			observation,
			task.observationIndexes[index] ?? index,
		]));

		return {
			job: task.job,
			partitionId: task.partitionId,
			kind: task.kind,
			priority: task.priority,
			observationCount: task.batch.observations.length,
			matches: indexed.matches.map((match, matchIndex) => ({
				observationIndex: observationIndexes.get(match.observation) ?? matchIndex,
				matchIndex,
				match,
			})),
			diagnostics: indexed.diagnostics,
			completedAt: batch.observedAt,
		};
	});
	const result = createMatcherPipelineResult({
		batch,
		registry,
		relationshipGraph,
		partitions,
	});
	return result.analysis;
}

/**
 * Compare the current whole-batch matcher with the partition merge path.
 *
 * Worker parallelism is intentionally not included here because Vitest runs in a
 * Node process, while the extension pool runs in Chrome. The benchmark protects
 * the cost of the in-process paths through emission. Partitioned arms include
 * merging and recording pipeline events. They do not measure the worker pool.
 */
describe('partitioned matcher', () => {
	beforeAll(() => {
		const whole = matchWholeBatch();
		expect(whole.results.map(({ technologyId }) => technologyId)).toContain('tech-10');
		expect(matchPartitionedBatch()).toEqual(whole);
		expect(matchShardedBatch()).toEqual(whole);
	});
	test('whole indexed matcher baseline', async ({ bench }) => {
		await bench('whole indexed matcher baseline', () => {
			consumeResultCount(matchWholeBatch().results.length);
		}).run(BENCHMARK_OPTIONS);
	});

	test('partitioned matcher merge', async ({ bench }) => {
		await bench('partitioned matcher merge', () => {
			consumeResultCount(matchPartitionedBatch().results.length);
		}).run(BENCHMARK_OPTIONS);
	});

	test('kind-sharded partitioned matcher merge', async ({ bench }) => {
		await bench('kind-sharded partitioned matcher merge', () => {
			consumeResultCount(matchShardedBatch().results.length);
		}).run(BENCHMARK_OPTIONS);
	});
});
