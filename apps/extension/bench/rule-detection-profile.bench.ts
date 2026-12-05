import { afterAll, describe, test } from 'vitest';

import { createCuratedRuleProfileCases, createGeneratedRuleMissCases, createGeneratedRulePassCases, createPayloadScanCases } from "@deepscope/detection/profile/cases";
import { findRuleProfileBudgetViolations, formatRuleTimingRecord, getRuleProfileBudgets, recordRuleProfile } from "@deepscope/detection/profile/report";
import { makeNextHydrationPayload, makeReactRouterHydrationPayload } from "@deepscope/detection/profile/observations";
import { profileRuleCase } from "@deepscope/detection/profile";
import { summarizeRuleProfileCoverage } from "@deepscope/detection/profile/catalog";
import { type RuleProfileCase, type RuleTimingRecord } from "@deepscope/detection/profile/types";
import { technologyDefinitions } from "@deepscope/registry";
import { RULE_PERFORMANCE_FIXTURES } from "@deepscope/detection/testing/rules";

const BENCHMARK_OPTIONS = {
	time: 250,
	warmupTime: 0,
	iterations: 1,
	warmupIterations: 0,
} as const;

const ENABLE_REGISTRY_WIDE_SCAN = process.env.KAIJU_DEEPSCOPE_RULE_BENCH_REGISTRY_SCAN === '1';
const ENABLE_GENERATED_PASS_SCAN = process.env.KAIJU_DEEPSCOPE_RULE_BENCH_GENERATED_PASS_SCAN === '1';
const registry = technologyDefinitions;
const budgets = getRuleProfileBudgets(process.env);
const curatedCases = createCuratedRuleProfileCases({
	registry,
	fixtures: RULE_PERFORMANCE_FIXTURES,
});
const generatedMissCases = createGeneratedRuleMissCases(registry);
const generatedPassCases = createGeneratedRulePassCases(registry);
const coverage = summarizeRuleProfileCoverage({
	registry,
	generatedMissCases,
	generatedPassCases,
	curatedFixtures: RULE_PERFORMANCE_FIXTURES,
});

let consumedMatchState = 0;
const report = {
	slowestByKey: new Map<string, RuleTimingRecord>(),
	mismatchesByKey: new Map<string, RuleTimingRecord>(),
};

describe('rule detection profile', () => {
	describe('curated passing and failing samples', () => {
		for (const profileCase of curatedCases) {
			test(profileCase.scenario, async ({ bench }) => {
				await bench(profileCase.scenario, () => {
					consumeProfiledCase(profileCase);
				}).run(BENCHMARK_OPTIONS);
			});
		}
	});

	describe('registry-wide generated misses', () => {
		test(`generated miss coverage across ${generatedMissCases.length} registry rules`, async ({ bench }) => {
			await bench(`generated miss coverage across ${generatedMissCases.length} registry rules`, () => {
				consumeProfiledCases(generatedMissCases);
			}).run(BENCHMARK_OPTIONS);
		});
	});

	if (ENABLE_GENERATED_PASS_SCAN) {
		describe('registry-wide generated passes', () => {
			test(`generated pass coverage across ${generatedPassCases.length} structural registry rules`, async ({ bench }) => {
				await bench(`generated pass coverage across ${generatedPassCases.length} structural registry rules`, () => {
					consumeProfiledCases(generatedPassCases);
				}).run(BENCHMARK_OPTIONS);
			});
		});
	}

	if (ENABLE_REGISTRY_WIDE_SCAN) {
		describe('registry-wide failing hydration scans', () => {
			const reactRouterHydrationMissCases = createPayloadScanCases({
				registry,
				scenario: 'react-router-hydration-miss',
				payload: makeReactRouterHydrationPayload(),
			});
			const nextHydrationMissCases = createPayloadScanCases({
				registry,
				scenario: 'next-hydration-miss',
				payload: makeNextHydrationPayload(),
			});

			test(`React Router hydration miss across ${reactRouterHydrationMissCases.length} content rules`, async ({ bench }) => {
				await bench(`React Router hydration miss across ${reactRouterHydrationMissCases.length} content rules`, () => {
					consumeProfiledCases(reactRouterHydrationMissCases);
				}).run(BENCHMARK_OPTIONS);
			});

			test(`Next hydration miss across ${nextHydrationMissCases.length} content rules`, async ({ bench }) => {
				await bench(`Next hydration miss across ${nextHydrationMissCases.length} content rules`, () => {
					consumeProfiledCases(nextHydrationMissCases);
				}).run(BENCHMARK_OPTIONS);
			});
		});
	}
});

afterAll(() => {
	const slowest = [...report.slowestByKey.values()]
		.sort((left, right) => right.durationMs - left.durationMs)
		.slice(0, budgets.reportLimit);
	const records = [...report.slowestByKey.values()];
	const expectationMismatches = [...report.mismatchesByKey.values()];
	const budgetViolations = findRuleProfileBudgetViolations(records, budgets);

	console.log('\n[kaiju-deepscope][rule-profile] coverage');
	console.log([
		`technologies=${coverage.technologyCount}`,
		`rules=${coverage.ruleCount}`,
		`generatedMissCases=${coverage.generatedMissCaseCount}`,
		`generatedMissUncoveredRules=${coverage.generatedMissUncoveredRuleCount}`,
		`generatedPassCases=${coverage.generatedPassCaseCount}`,
		`generatedPassUncoveredRules=${coverage.generatedPassUncoveredRuleCount}`,
		`curatedFixtures=${coverage.curatedFixtureCount}`,
		`passBudgetMs=${budgets.passBudgetMs}`,
		`missBudgetMs=${budgets.missBudgetMs}`,
		`failOnBudget=${budgets.failOnBudget}`,
	].join(' '));

	if (slowest.length > 0) {
		console.log('\n[kaiju-deepscope][rule-profile] slowest rule evaluations');
		for (const record of slowest) {
			console.log(formatRuleTimingRecord(record));
		}
	}

	if (expectationMismatches.length > 0) {
		console.log('\n[kaiju-deepscope][rule-profile] expectation mismatches');
		for (const record of expectationMismatches.slice(0, budgets.reportLimit)) {
			console.log(formatRuleTimingRecord(record));
		}
		throw new Error(`Rule profile expectations failed for ${expectationMismatches.length} evaluated rules.`);
	}

	if (budgetViolations.length === 0) {
		return;
	}

	console.log('\n[kaiju-deepscope][rule-profile] budget violations');
	for (const record of budgetViolations.slice(0, budgets.reportLimit)) {
		console.log(formatRuleTimingRecord(record));
	}

	if (budgets.failOnBudget) {
		throw new Error(`Rule performance budget exceeded by ${budgetViolations.length} profiled evaluations.`);
	}
});

/** Profile each selected case with fixed warmup and sample counts, retaining slow-rule records and consuming its match result. */
function consumeProfiledCases(cases: readonly RuleProfileCase[]): void {
	let matchCount = 0;
	for (const profileCase of cases) {
		const record = profileRuleCase(profileCase, { samples: 5, warmup: 1 });
		recordRuleProfile(report, record);
		if (record.matched) {
			matchCount += 1;
		}
	}
	consumeMatchState(matchCount);
}

/** Profile one rule case with the same sampling policy as batch cases and retain its observable match result. */
function consumeProfiledCase(profileCase: RuleProfileCase): void {
	const record = profileRuleCase(profileCase, { samples: 5, warmup: 1 });
	recordRuleProfile(report, record);
	consumeMatchState(record.matched ? 1 : 0);
}

/** Keep benchmark results observable through a bounded accumulator so repeated work is not an unused result. */
function consumeMatchState(value: number): void {
	consumedMatchState = (consumedMatchState + value) % Number.MAX_SAFE_INTEGER;
}
