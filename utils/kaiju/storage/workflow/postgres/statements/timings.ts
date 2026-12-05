/**
 * Expected held time per activity definition, for the held-time correction at settle. See `timings` in the schema.
 *
 * @module
 */
import * as sql from '@kaiju-ind/sql/postgres';
import { types } from '@kaiju-ind/sql/postgres';
import { timings } from '../schema/mod.ts';

const t = timings.c;

/**
 * Add one attempt's held time to its definition's average and return the new average and sample count. The first
 * sample sets the average. The store sends it on its own after the settle commits, so the row is locked only for this
 * statement.
 */
export function observe(namespace: string, definition: unknown, heldMs: number) {
	const excluded = sql.excluded(timings).c;
	return sql.insert(timings, { namespace, definition, average: heldMs, samples: 1 }).onConflict({
		target: [t.namespace, t.definition],
		action: 'update',
		set: {
			average: sql.add(sql.multiply(t.average, 0.8), sql.multiply(excluded.average, 0.2)),
			samples: sql.add(t.samples, sql.value(1, types.long)),
		},
	}).returning({ average: t.average, samples: t.samples });
}

/** The expected held time of each definition, for inspection. */
export function list(namespace: string) {
	return sql.select({ definition: t.definition, average: t.average, samples: t.samples }).from(timings).where(
		t.namespace.eq(namespace),
	);
}
