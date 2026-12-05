/**
 * Portable contracts: one schema, read the same way in TypeScript, Rust and other languages.
 *
 * A Rust engine and a TypeScript service often read the same records: effects, meter readings, session
 * references. Writing the types twice drifts. Exporting plain JSON Schema loses what JSON Schema cannot say: a
 * default is only an annotation, a predicate is code, and a reader that keeps unknown fields looks the same as one
 * that drops them.
 *
 * This module adds what is missing:
 *
 * - `define()` names a schema, gives it a version and states how readers treat unknown fields (`preserve` by
 *   default, so a newer writer never breaks an older reader).
 * - Named rules (`instant`, `decimal`, `text`, `json`, `open`, constant defaults, safe integers) replace closures.
 *   Each rule has a TypeScript and a Rust implementation and shared fixtures.
 * - `describe()` exports the contract. Under the `portable` profile it fails, listing every part another
 *   language could not reproduce.
 *
 * ```text
 *  define(id, version, schema, { read: 'preserve', fixtures })
 *        │ describe()
 *        ▼
 *  document { directions (JSON Schema + x-kaiju-* markers), rules, fixtures, limits }
 *        │ bundle(): committed files, with derived newer-writer fixtures; verify() runs them in TypeScript;
 *        │ diff() classifies a change as compatible or breaking
 *        ▼
 *  Rust: kaiju-contract-gen writes types that keep unknown fields (Extra) and unknown enum values (Open)
 * ```
 *
 * @example
 * ```ts
 * import * as schema from '@kaiju-ind/schema';
 * import * as contract from '@kaiju-ind/schema/contract';
 *
 * const Reading = contract.define('example.reading', 1, schema.object({
 *   at: contract.instant(),
 *   value: contract.decimal({ scale: 3 }),
 *   access: contract.open(['http', 'browser']),
 * }, { unknownKeys: 'preserve' }));
 * console.log(Reading.describe().rules.map((use) => use.rule)); // ['open', 'rfc3339-instant', 'decimal-string']
 * ```
 *
 * @module
 */
export { ContractError, define } from './define.ts';
export type { ContractType } from './define.ts';
export { decimal, instant, isInstant, json, names, open, text } from './rules.ts';
export { bundle, format, generator, stale } from './bundle.ts';
export type { BundleOptions, EntryType, IndexType, SourceType, StaleType } from './bundle.ts';
export { canonical, digest, stringify } from './canonical.ts';
export { derive, newer } from './derive.ts';
export { breaking, diff, documents } from './diff.ts';
export type { ChangeType } from './diff.ts';
export { cases, verify } from './fixtures.ts';
export type { CasesType, FailureType } from './fixtures.ts';
export type { DecimalOptions, TextOptions } from './rules.ts';
export type * from './types.ts';
