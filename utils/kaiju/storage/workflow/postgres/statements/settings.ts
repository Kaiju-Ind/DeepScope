/**
 * Namespace-wide claim settings. See `settings` in the schema.
 *
 * @module
 */
import * as sql from '@kaiju-ind/sql/postgres';
import { settings } from '../schema/mod.ts';

const s = settings.c;

/** The saved settings of a namespace; no row means the defaults. */
export function read(namespace: string) {
	return sql.select({ sweep_every: s.sweep_every, sweep_age_ms: s.sweep_age_ms, revision: s.revision }).from(settings)
		.where(s.namespace.eq(namespace));
}

/**
 * Save the sweep settings when the saved revision still matches. A missing row has revision 0. Returns the new
 * revision, or nothing when another operator changed the settings first.
 */
export function sweep(namespace: string, value: { every: number; ageMs: number; revision: number }) {
	const excluded = sql.excluded(settings).c;
	return sql.insert(settings, {
		namespace,
		sweep_every: value.every,
		sweep_age_ms: value.ageMs,
		revision: value.revision + 1,
	}).onConflict({
		target: [s.namespace],
		action: 'update',
		set: { sweep_every: excluded.sweep_every, sweep_age_ms: excluded.sweep_age_ms, revision: excluded.revision },
		where: s.revision.eq(value.revision),
	}).returning({ revision: s.revision });
}
