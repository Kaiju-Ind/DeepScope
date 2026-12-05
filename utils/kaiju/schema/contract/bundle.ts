/**
 * Contract bundles: the committed files other languages read.
 *
 * A producer package collects its contracts into one bundle directory. A repository task writes it, CI checks that
 * it is current, and a generator in another language (Rust: `kaiju-contract-gen`) reads it without running
 * TypeScript.
 *
 * ```text
 *  contracts/
 *    index.json                 format, source, generator, dialect, entries [{ id, version, kind, file, digest }],
 *                               digest over the canonical JSON of the entries
 *    (each entry digest hashes its file's committed bytes, so any language can check it without re-encoding)
 *    <area>/<id>.json           one contract: directions, rules, fixtures (authored + derived), limits, deprecated
 * ```
 *
 * The digest detects a changed or hand-edited file. It does not prove that two implementations behave the same;
 * the fixtures do that.
 *
 * @module
 */
import { canonical, digest, stringify } from './canonical.ts';
import type { ContractType } from './define.ts';
import { cases } from './fixtures.ts';
import type { ContractKind } from './types.ts';

/** Bundle format name. Readers refuse other formats. */
export const format = 'kaiju.contract.bundle.v1';

/** Where the contracts come from. */
export interface SourceType {
	/** Repository, such as `Kaiju-Ind/Utils`. */
	readonly repository: string;
	/** Package that owns the contracts, such as `@kaiju-ind/capability`. */
	readonly package: string;
	/** Package version. */
	readonly version: string;
	/**
	 * Full source commit, when known. Leave it out of committed bundles: a commit cannot name itself, and the
	 * bundle would never be current.
	 */
	readonly commit?: string;
}

/** Options of `bundle()`. */
export interface BundleOptions {
	/** Where the contracts come from. */
	readonly source: SourceType;
	/** Folder of a contract inside the bundle. Default: its kind (`data`, `effect`, `meter`). */
	readonly area?: (contract: ContractType) => string;
}

/** One entry of `index.json`. */
export interface EntryType {
	/** Contract id. */
	readonly id: string;
	/** Major version. */
	readonly version: number;
	/** What it describes. */
	readonly kind: ContractKind;
	/** Path of its file, relative to the bundle directory. */
	readonly file: string;
	/** Digest of the file's committed text (UTF-8 bytes). */
	readonly digest: string;
}

/** `index.json` of a bundle. */
export interface IndexType {
	/** Always `kaiju.contract.bundle.v1`. */
	readonly format: typeof format;
	/** Where the contracts come from. */
	readonly source: SourceType;
	/** The program that wrote the bundle. */
	readonly generator: { readonly name: string; readonly version: string };
	/** JSON Schema dialect of every direction. */
	readonly dialect: 'draft-2020-12';
	/** Contracts, sorted by id. */
	readonly entries: readonly EntryType[];
	/** Digest of the canonical JSON of `entries`. */
	readonly digest: string;
}

/** Name and version of this writer, recorded in every bundle. */
export const generator = Object.freeze({ name: '@kaiju-ind/schema/contract', version: '1' });

const segment = /^[a-z0-9][a-z0-9._-]*$/u;

/**
 * Build the files of a bundle: `index.json` and one file per contract, as committed text.
 *
 * @throws {TypeError} When two contracts share an id, an area is not one lower-case path segment, or a contract
 * cannot be exported under its profile.
 */
export async function bundle(
	contracts: readonly ContractType[],
	options: BundleOptions,
): Promise<Readonly<Record<string, string>>> {
	const files: Record<string, string> = {};
	const entries: EntryType[] = [];
	const seen = new Set<string>();
	for (const contract of [...contracts].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)) {
		if (seen.has(contract.id)) throw new TypeError(`Duplicate contract id ${contract.id}.`);
		seen.add(contract.id);
		const area = options.area?.(contract) ?? contract.options.kind;
		if (!segment.test(area)) throw new TypeError(`${contract.id}: area must be one lower-case path segment.`);
		const document = contract.describe();
		const { accept, derived, reject } = cases(contract);
		const body = { ...document, fixtures: { accept, derived, reject } };
		const file = `${area}/${contract.id.replaceAll(':', '_')}.json`;
		files[file] = stringify(body);
		// Hash the committed text itself, so any language can check a file by hashing its bytes.
		entries.push({
			id: contract.id,
			version: contract.version,
			kind: contract.options.kind,
			file,
			digest: await digest(files[file]),
		});
	}
	const index: IndexType = {
		format,
		source: options.source,
		generator,
		dialect: 'draft-2020-12',
		entries,
		digest: await digest(canonical(entries)),
	};
	files['index.json'] = stringify(index);
	return files;
}

/** One file that differs from the expected bundle. */
export interface StaleType {
	/** Path relative to the bundle directory. */
	readonly file: string;
	/** `missing`, `changed` or `extra` (a file the bundle no longer has). */
	readonly state: 'missing' | 'changed' | 'extra';
}

/**
 * Compare a bundle with the files on disk. Pass the committed files as `actual`.
 *
 * @returns Every file to write or delete; empty when the committed bundle is current.
 */
export function stale(
	expected: Readonly<Record<string, string>>,
	actual: Readonly<Record<string, string>>,
): readonly StaleType[] {
	const result: StaleType[] = [];
	for (const [file, text] of Object.entries(expected)) {
		if (!(file in actual)) result.push({ file, state: 'missing' });
		else if (actual[file] !== text) result.push({ file, state: 'changed' });
	}
	for (const file of Object.keys(actual)) if (!(file in expected)) result.push({ file, state: 'extra' });
	return result.sort((left, right) => left.file < right.file ? -1 : 1);
}
