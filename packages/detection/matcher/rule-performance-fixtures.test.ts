import { describe, expect, it } from 'vitest';

import { createCuratedRuleProfileCases, createGeneratedRuleMissCases, createGeneratedRulePassCases } from "../profile/cases.ts";
import { recordRuleProfile } from "../profile/report.ts";
import { profileRuleCase } from "../profile/index.ts";
import { summarizeRuleProfileCoverage } from "../profile/catalog.ts";
import { technologyDefinitions } from "@deepscope/registry";
import { RULE_PERFORMANCE_FIXTURES } from "../testing/rules.ts";

const SEMANTIC_MISS_PAYLOAD_CHARS = 256;

describe('rule performance fixtures', () => {
	it('keep curated passing and failing samples semantically correct', () => {
		const cases = createCuratedRuleProfileCases({
			registry: technologyDefinitions,
			fixtures: RULE_PERFORMANCE_FIXTURES,
		});

		for (const profileCase of cases) {
			const record = profileRuleCase(profileCase);
			expect(record.matched, profileCase.scenario).toBe(profileCase.expected === 'match');
		}
	});

	it('keeps an early mismatch when the final measured sample matches', () => {
		const [profileCase] = createCuratedRuleProfileCases({
			registry: technologyDefinitions,
			fixtures: RULE_PERFORMANCE_FIXTURES,
		}).filter(({ expected }) => expected === 'match');
		if (!profileCase) throw new Error('A curated match case is required');
		const expectedKind = profileCase.observation.kind;
		const otherKind = expectedKind === 'html' ? 'meta' : 'html';
		let firstRead = true;
		const record = profileRuleCase({
			...profileCase,
			observation: {
				...profileCase.observation,
				get kind() {
					if (!firstRead) return expectedKind;
					firstRead = false;
					return otherKind;
				},
			},
		}, { samples: 2 });

		expect(record.matched).toBe(true);
		expect(record.mismatchedSamples).toBe(1);
	});

	it('reports a fast semantic mismatch beside a slower correct timing', () => {
		const [profileCase] = createCuratedRuleProfileCases({
			registry: technologyDefinitions,
			fixtures: RULE_PERFORMANCE_FIXTURES,
		});
		if (!profileCase) throw new Error('A curated rule case is required');
		const timing = profileRuleCase(profileCase);
		const report = { slowestByKey: new Map(), mismatchesByKey: new Map() };
		const slowerCorrect = { ...timing, durationMs: 2, mismatchedSamples: 0 };
		const fasterWrong = { ...timing, durationMs: 1, mismatchedSamples: 1 };

		recordRuleProfile(report, fasterWrong);
		recordRuleProfile(report, slowerCorrect);

		expect([...report.slowestByKey.values()]).toEqual([slowerCorrect]);
		expect([...report.mismatchesByKey.values()]).toEqual([fasterWrong]);
	});

	it('create generated miss coverage only for rules that can be missed safely', () => {
		const cases = createGeneratedRuleMissCases(technologyDefinitions, {
			contentPayloadChars: SEMANTIC_MISS_PAYLOAD_CHARS,
		});
		const coverage = summarizeRuleProfileCoverage({
			registry: technologyDefinitions,
			generatedMissCases: cases,
			generatedPassCases: [],
			curatedFixtures: RULE_PERFORMANCE_FIXTURES,
		});

		expect(cases.length).toBeGreaterThan(0);
		expect(cases.length + coverage.generatedMissUncoveredRuleCount).toBe(coverage.ruleCount);
		for (const profileCase of cases) {
			const record = profileRuleCase(profileCase);
			expect(record.matched, profileCase.scenario).toBe(false);
		}
	});

	it('create generated pass coverage for structural rules with unambiguous observations', () => {
		const cases = createGeneratedRulePassCases(technologyDefinitions);
		const coverage = summarizeRuleProfileCoverage({
			registry: technologyDefinitions,
			generatedMissCases: [],
			generatedPassCases: cases,
			curatedFixtures: RULE_PERFORMANCE_FIXTURES,
		});

		expect(cases.length).toBeGreaterThan(0);
		expect(cases.length + coverage.generatedPassUncoveredRuleCount).toBe(coverage.ruleCount);
		for (const profileCase of cases) {
			const record = profileRuleCase(profileCase);
			expect(record.matched, profileCase.scenario).toBe(true);
		}
	});
});
