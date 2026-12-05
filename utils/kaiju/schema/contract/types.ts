/** Types of portable contracts. @module */
import type { StandardTypedV1 } from '@standard-schema/spec';
import type { Codec } from '../codec/types.ts';

/** What a contract describes. An effect or meter contract is looked up by its effect or meter id. */
export type ContractKind = 'data' | 'effect' | 'meter';

/**
 * How strict the export is.
 *
 * - `portable`: every check must be reproducible in another language. The export fails on a function default, an
 *   unnamed refine or transform, `unknown()` and other opaque readers.
 * - `typescript`: the export marks those parts `native: 'unsupported'` instead, and generators for other
 *   languages refuse the contract. Use it for contracts that only TypeScript reads.
 */
export type ProfileName = 'portable' | 'typescript';

/**
 * What a reader does with fields it does not know.
 *
 * - `preserve` (default): keep them. A newer writer that adds a field never breaks an older reader. Every object
 *   must use `unknownKeys: 'preserve'`, and every enum must be open (`contract.open()`).
 * - `strip`: drop them.
 * - `reject`: fail. Only for input from a source you do not trust and must keep exact.
 */
export type ReadPolicy = 'preserve' | 'strip' | 'reject';

/** A writer emits exactly the declared fields, plus fields it read and carries on unchanged. */
export type WritePolicy = 'exact';

/** Limits that are behaviour, not shape. Readers in every language enforce them before decoding. */
export interface LimitsType {
	/** Largest encoded document in bytes. */
	readonly maximumBytes?: number;
	/** Deepest object or array nesting. */
	readonly maximumDepth?: number;
	/** Most values in one document. */
	readonly maximumNodes?: number;
}

/** One accepted example. */
export interface AcceptType {
	/** What a writer sends. */
	readonly input: unknown;
	/** What the reader returns after defaults and rules. Omit when it equals `input`. */
	readonly normalized?: unknown;
	/** What a writer of the normalized value sends. Omit when it equals `normalized`. */
	readonly encoded?: unknown;
	/** Short reason this example exists. */
	readonly note?: string;
}

/** One rejected example. */
export interface RejectType {
	/** What a writer sends. */
	readonly input: unknown;
	/** Short reason it must fail. */
	readonly note?: string;
}

/** Examples that every implementation of a contract must pass. */
export interface FixturesType {
	/** Inputs every reader must accept. */
	readonly accept?: readonly AcceptType[];
	/** Inputs every reader must reject. */
	readonly reject?: readonly RejectType[];
}

/** A field that is still read but no longer written. Removing it before `until` is a compatible change. */
export interface DeprecatedType {
	/** JSON pointer of the field, such as `/attributes/host`. */
	readonly path: string;
	/** Contract version or date the field was deprecated. */
	readonly since: string;
	/** Earliest date the field may be removed, as `YYYY-MM-DD`. */
	readonly until: string;
}

/** Options of `define()`. */
export interface ContractOptions {
	/** What the contract describes. Default `data`. */
	readonly kind?: ContractKind;
	/** Export strictness. Default `portable`. */
	readonly profile?: ProfileName;
	/** Unknown-field policy of readers. Default `preserve`. */
	readonly read?: ReadPolicy;
	/** Writer policy. Always `exact`. */
	readonly write?: WritePolicy;
	/** Behaviour limits. */
	readonly limits?: LimitsType;
	/** Examples every implementation must pass. */
	readonly fixtures?: FixturesType;
	/** Fields that are still read but no longer written. */
	readonly deprecated?: readonly DeprecatedType[];
	/** One-line description, copied into generated code. */
	readonly description?: string;
	/**
	 * Facts a generator needs that are not part of the value's shape, as JSON. A meter contract carries its unit,
	 * value kind, aggregation and scale here.
	 */
	readonly meta?: Readonly<Record<string, unknown>>;
}

/** A reader or a codec that a contract can describe. */
export type DefinitionType = StandardTypedV1 | Codec;

/** One named rule use, found in the exported schema. */
export interface RuleUseType {
	/** Rule name, such as `rfc3339-instant` or `default`. */
	readonly rule: string;
	/** Direction the rule appears in. */
	readonly direction: DirectionName;
	/** JSON pointer of the node inside that direction's schema. */
	readonly path: string;
}

/** One construct that another language cannot reproduce. */
export interface ProblemType {
	/** Why it is not portable: `default`, `refine`, `transform`, `unknown`, `opaque`, `closed-object` or `closed-enum`. */
	readonly reason: string;
	/** Direction it appears in. */
	readonly direction: DirectionName;
	/** JSON pointer of the node. */
	readonly path: string;
}

/**
 * The four shapes a contract can have. A plain reader has `decodeInput` (when it differs) and `decoded`. A codec
 * adds `encodeInput` (when it differs from `decoded`) and `encoded`.
 */
export type DirectionName = 'decodeInput' | 'decoded' | 'encodeInput' | 'encoded';

/** The exported description of one contract: what a generator in another language reads. */
export interface DocumentType {
	/** Contract id, such as `kaiju.crawl.content.projected` or `meter:usage.cpu.user`. */
	readonly id: string;
	/** Major version. Compatible changes keep it. */
	readonly version: number;
	/** What the contract describes. */
	readonly kind: ContractKind;
	/** Export strictness. */
	readonly profile: ProfileName;
	/** Reader policy for unknown fields. */
	readonly read: ReadPolicy;
	/** Writer policy. */
	readonly write: WritePolicy;
	/** `supported` when every part is portable, else `unsupported` (only under the `typescript` profile). */
	readonly native: 'supported' | 'unsupported';
	/** One-line description. */
	readonly description?: string;
	/** Facts that are not part of the value's shape, such as a meter's unit. */
	readonly meta?: Readonly<Record<string, unknown>>;
	/** JSON Schema (draft 2020-12) of each direction that exists. */
	readonly directions: Readonly<Partial<Record<DirectionName, Readonly<Record<string, unknown>>>>>;
	/** Named rules a native reader must apply, sorted by direction then path. */
	readonly rules: readonly RuleUseType[];
	/** Non-portable parts. Empty under the `portable` profile, which throws instead. */
	readonly problems: readonly ProblemType[];
	/** Behaviour limits. */
	readonly limits: LimitsType;
	/** Authored examples. */
	readonly fixtures: Required<FixturesType>;
	/** Deprecated fields. */
	readonly deprecated: readonly DeprecatedType[];
}
