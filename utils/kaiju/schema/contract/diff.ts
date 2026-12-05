/**
 * Classify the change between two versions of a bundle.
 *
 * CI should fail when a change would break an existing reader, and only then. Adding an optional field or an open
 * enum value is compatible: a `preserve` reader keeps what it does not know. Adding a required field, narrowing a
 * bound or changing a type is breaking. Removing a field is compatible only while it is listed as deprecated.
 *
 * | Change | Class |
 * | --- | --- |
 * | contract added, optional field added, open enum value added, bound widened, rule removed | compatible |
 * | deprecated field removed (it was listed in `deprecated`) | compatible |
 * | contract removed, version changed, required field added, field removed without deprecation | breaking |
 * | type changed, bound narrowed, pattern changed, closed enum changed, rule added or changed | breaking |
 * | reader policy changed from `preserve` to `strip` or `reject` | breaking |
 *
 * The comparison follows the reading direction (`decodeInput`, else `decoded`), because that is the shape an older
 * reader receives from a newer writer.
 *
 * @module
 */
import { canonical } from './canonical.ts';
import type { DocumentType } from './types.ts';

/** One classified change. */
export interface ChangeType {
	/** Contract id. */
	readonly id: string;
	/** Whether an existing reader keeps working. */
	readonly class: 'compatible' | 'breaking';
	/** Data path of the change, such as `/attributes/host`; empty for the whole contract. */
	readonly path: string;
	/** What changed. */
	readonly reason: string;
}

type Node = Record<string, unknown>;
type Doc = Pick<DocumentType, 'id' | 'version' | 'read' | 'directions' | 'deprecated'>;

const bounds = [
	['minimum', 'lower'],
	['exclusiveMinimum', 'lower'],
	['minLength', 'lower'],
	['minItems', 'lower'],
	['maximum', 'upper'],
	['exclusiveMaximum', 'upper'],
	['maxLength', 'upper'],
	['maxItems', 'upper'],
] as const;

/** Compare two sets of exported contracts. Changes are sorted by id, then path. */
export function diff(before: readonly Doc[], after: readonly Doc[]): readonly ChangeType[] {
	const changes: ChangeType[] = [];
	const old = new Map(before.map((document) => [document.id, document]));
	const next = new Map(after.map((document) => [document.id, document]));
	for (const [id, document] of old) {
		const current = next.get(id);
		if (current === undefined) {
			changes.push({ id, class: 'breaking', path: '', reason: 'contract removed' });
			continue;
		}
		if (current.version !== document.version) {
			changes.push({ id, class: 'breaking', path: '', reason: `version ${document.version} → ${current.version}` });
			continue;
		}
		if (document.read !== current.read) {
			changes.push({
				id,
				class: document.read === 'preserve' ? 'breaking' : 'compatible',
				path: '',
				reason: `read policy ${document.read} → ${current.read}`,
			});
		}
		const deprecated = new Set(document.deprecated.map((entry) => entry.path));
		const reading = (doc: Doc) => (doc.directions.decodeInput ?? doc.directions.decoded ?? {}) as Node;
		compare(id, reading(document), reading(current), '', deprecated, changes);
	}
	for (const id of next.keys()) {
		if (!old.has(id)) changes.push({ id, class: 'compatible', path: '', reason: 'contract added' });
	}
	return changes.sort((left, right) =>
		left.id === right.id ? (left.path < right.path ? -1 : left.path > right.path ? 1 : 0) : left.id < right.id ? -1 : 1
	);
}

/** Only the breaking changes. */
export function breaking(changes: readonly ChangeType[]): readonly ChangeType[] {
	return changes.filter((change) => change.class === 'breaking');
}

function compare(
	id: string,
	before: Node,
	after: Node,
	path: string,
	deprecated: ReadonlySet<string>,
	changes: ChangeType[],
): void {
	const push = (kind: ChangeType['class'], reason: string, at = path) =>
		changes.push({ id, class: kind, path: at, reason });
	if (canonical(before['type']) !== canonical(after['type'])) {
		push('breaking', `type ${canonical(before['type'])} → ${canonical(after['type'])}`);
		return;
	}
	if (before['x-kaiju-rule'] !== after['x-kaiju-rule']) {
		if (after['x-kaiju-rule'] === undefined) push('compatible', `rule ${String(before['x-kaiju-rule'])} removed`);
		else push('breaking', `rule ${String(before['x-kaiju-rule'] ?? 'none')} → ${String(after['x-kaiju-rule'])}`);
	}
	if (Array.isArray(before['enum']) || Array.isArray(after['enum'])) {
		if (canonical(before['enum']) !== canonical(after['enum'])) push('breaking', 'closed enum changed');
	}
	const known = (node: Node) => new Set((node['x-kaiju-known'] as string[] | undefined) ?? []);
	for (const value of known(after)) if (!known(before).has(value)) push('compatible', `enum value ${value} added`);
	for (const value of known(before)) {
		if (!known(after).has(value)) push('compatible', `enum value ${value} no longer listed`);
	}
	if (before['pattern'] !== after['pattern']) {
		push(after['pattern'] === undefined ? 'compatible' : 'breaking', 'pattern changed');
	}
	for (const [keyword, side] of bounds) {
		const was = before[keyword] as number | undefined;
		const now = after[keyword] as number | undefined;
		if (was === now) continue;
		const narrower = now !== undefined && (was === undefined || (side === 'lower' ? now > was : now < was));
		push(narrower ? 'breaking' : 'compatible', `${keyword} ${was ?? 'none'} → ${now ?? 'none'}`);
	}
	if (before['additionalProperties'] !== false && after['additionalProperties'] === false) {
		push('breaking', 'unknown fields now rejected');
	}
	if (canonical(before['anyOf'] ?? null) !== canonical(after['anyOf'] ?? null)) push('breaking', 'choices changed');
	if (before['items'] !== undefined && after['items'] !== undefined) {
		compare(id, before['items'] as Node, after['items'] as Node, `${path}/*`, deprecated, changes);
	}
	const properties = (node: Node) => (node['properties'] ?? {}) as Record<string, Node>;
	const required = (node: Node) => new Set((node['required'] as string[] | undefined) ?? []);
	for (const [name, schema] of Object.entries(properties(before))) {
		const at = `${path}/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`;
		const next = properties(after)[name];
		if (next === undefined) {
			if (deprecated.has(at)) push('compatible', 'deprecated field removed', at);
			else push('breaking', 'field removed', at);
			continue;
		}
		if (!required(before).has(name) && required(after).has(name)) push('breaking', 'field now required', at);
		if (required(before).has(name) && !required(after).has(name)) push('compatible', 'field now optional', at);
		compare(id, schema, next, at, deprecated, changes);
	}
	for (const name of Object.keys(properties(after))) {
		if (name in properties(before)) continue;
		const at = `${path}/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`;
		push(
			required(after).has(name) ? 'breaking' : 'compatible',
			required(after).has(name) ? 'required field added' : 'field added',
			at,
		);
	}
}

/**
 * Read the contract documents of a bundle from its committed files.
 *
 * @throws {TypeError} When `index.json` is missing, has another format, or names a missing file.
 */
export function documents(files: Readonly<Record<string, string>>): readonly DocumentType[] {
	const text = files['index.json'];
	if (text === undefined) throw new TypeError('The bundle has no index.json.');
	const index = JSON.parse(text) as { format?: unknown; entries?: { file: string }[] };
	if (index.format !== 'kaiju.contract.bundle.v1') {
		throw new TypeError(`Unknown bundle format ${String(index.format)}.`);
	}
	return (index.entries ?? []).map((entry) => {
		const body = files[entry.file];
		if (body === undefined) throw new TypeError(`The bundle is missing ${entry.file}.`);
		return JSON.parse(body) as DocumentType;
	});
}
