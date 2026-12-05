/**
 * Run a contract's fixtures against its TypeScript definition.
 *
 * Fixtures are the agreement between languages: every implementation of a contract must accept the same inputs,
 * return the same normalized values, write the same encoded values and reject the same inputs. This module is the
 * TypeScript side. The Rust crate `kaiju-contract` runs the same fixtures from the exported bundle.
 *
 * ```text
 *  accept (authored + derived newer-writer cases)
 *     input ──decode──► value == normalized ──encode (codecs)──► == encoded
 *  reject
 *     input ──decode──► must fail
 * ```
 *
 * @module
 */
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { Codec } from '../codec/types.ts';
import { canonical } from './canonical.ts';
import type { ContractType } from './define.ts';
import { derive } from './derive.ts';
import type { AcceptType } from './types.ts';

/** One fixture that an implementation failed. */
export interface FailureType {
	/** Which list the fixture came from. */
	readonly list: 'accept' | 'derived' | 'reject';
	/** Index in that list. */
	readonly index: number;
	/** What went wrong. */
	readonly message: string;
}

/** Every fixture case of a contract, as the bundle stores them. */
export interface CasesType {
	/** Authored accepted inputs. */
	readonly accept: readonly AcceptType[];
	/** Newer-writer inputs derived from `accept`. */
	readonly derived: readonly AcceptType[];
	/** Inputs that must fail. */
	readonly reject: readonly { readonly input: unknown; readonly note?: string }[];
}

/** The fixture cases of a contract: authored ones plus the derived newer-writer cases. */
export function cases(contract: ContractType): CasesType {
	const document = contract.describe();
	return { accept: document.fixtures.accept, derived: derive(document), reject: document.fixtures.reject };
}

async function run(schema: StandardSchemaV1, value: unknown): Promise<StandardSchemaV1.Result<unknown>> {
	return await schema['~standard'].validate(value);
}

function isCodec(definition: unknown): definition is Codec {
	return (definition as Codec).kind === 'codec';
}

/**
 * Run every fixture of a contract through its TypeScript definition. Returns the failures; an empty list means the
 * definition agrees with the fixtures.
 */
export async function verify(contract: ContractType): Promise<readonly FailureType[]> {
	const { accept, derived, reject } = cases(contract);
	const definition = contract.definition;
	const decode = (isCodec(definition) ? definition.decode : definition) as StandardSchemaV1;
	const failures: FailureType[] = [];
	const check = async (list: 'accept' | 'derived', fixtures: readonly AcceptType[]) => {
		for (const [index, fixture] of fixtures.entries()) {
			const decoded = await run(decode, fixture.input);
			if (decoded.issues !== undefined) {
				failures.push({ list, index, message: `rejected: ${decoded.issues.map((issue) => issue.message).join('; ')}` });
				continue;
			}
			const expected = fixture.normalized ?? fixture.input;
			if (canonical(decoded.value) !== canonical(expected)) {
				failures.push({
					list,
					index,
					message: `normalized ${canonical(decoded.value)}, expected ${canonical(expected)}`,
				});
				continue;
			}
			if (isCodec(definition) && fixture.encoded !== undefined) {
				const encoded = await run(definition.encode as StandardSchemaV1, decoded.value);
				if (encoded.issues !== undefined || canonical(encoded.value) !== canonical(fixture.encoded)) {
					failures.push({ list, index, message: 'encoded value differs from the fixture' });
				}
			}
		}
	};
	await check('accept', accept);
	await check('derived', derived);
	for (const [index, fixture] of reject.entries()) {
		const decoded = await run(decode, fixture.input);
		if (decoded.issues === undefined) {
			failures.push({ list: 'reject', index, message: 'accepted an input that must fail' });
		}
	}
	return failures;
}
