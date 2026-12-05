/** Input checks of the fair scheduler. @module */
import * as cost from './cost.ts';
import type { NodeState } from './tree.ts';
import type { ItemType, PathType } from './types.ts';

/** Thrown for an invalid path, demand or duplicate item id. */
export class FairPathError extends TypeError {
	constructor(message: string) {
		super(message);
		this.name = 'FairPathError';
	}
}

/** Find an existing node by its full path. */
export function find<Value>(root: NodeState<Value>, path: PathType): NodeState<Value> | undefined {
	let node: NodeState<Value> | undefined = root;
	for (const segment of path) node = node?.children.get(segment);
	return node;
}

/** Reject an item with an invalid id, path, band, demand or too many constraint keys. */
export function validate<Value>(item: ItemType<Value>): void {
	if (typeof item.id !== 'string' || item.id.length === 0) throw new FairPathError('An item needs a non-empty id.');
	validatePath(item.path);
	if (item.band !== undefined && ![1, 2, 3, 4, 5].includes(item.band)) {
		throw new FairPathError('band must be 1, 2, 3, 4 or 5.');
	}
	if ((item.constraints?.length ?? 0) > 4) throw new FairPathError('An item can name at most 4 constraint keys.');
	if (item.demand !== undefined) {
		try {
			cost.assert(item.demand);
		} catch (error) {
			throw new FairPathError((error as Error).message);
		}
	}
}

/** Reject a path that is not 1 to 6 segments of 1 to 128 characters. */
export function validatePath(path: PathType): void {
	if (!Array.isArray(path) || path.length < 1 || path.length > 6) {
		throw new FairPathError('A path needs 1 to 6 segments.');
	}
	for (const segment of path) {
		if (typeof segment !== 'string' || segment.length < 1 || segment.length > 128) {
			throw new FairPathError('Each path segment needs 1 to 128 characters.');
		}
	}
}
