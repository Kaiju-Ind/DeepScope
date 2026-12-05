/**
 * Dispatch cost: how much of the shared capacity one item uses.
 *
 * An item that holds one tab of twelve and two proxy connections of forty uses `max(1/12, 2/40) = 1/12` of the
 * capacity: its dominant share. Charging the dominant share keeps a tenant whose items need a scarce resource from
 * taking more than its share of that resource.
 *
 * Costs are integers in units of 1/1000 of the whole capacity, with a floor of 1, so pass arithmetic stays exact.
 *
 * @module
 */

/** One whole share of capacity, in cost units. */
export const whole = 1000;

/** Default demand of an item that declares none. */
export const unit: Readonly<Record<string, number>> = Object.freeze({ slot: 1 });

/** Dominant-share cost of a demand against total capacity. A dimension without capacity is ignored. */
export function of(demand: Readonly<Record<string, number>>, capacity: Readonly<Record<string, number>>): number {
	let share = 0;
	for (const [dimension, units] of Object.entries(demand)) {
		const total = capacity[dimension];
		if (total === undefined || total <= 0) continue;
		share = Math.max(share, units / total);
	}
	return Math.max(1, Math.ceil(share * whole));
}

/** Return whether a demand fits the free units. A dimension the holder does not list is unlimited. */
export function fits(demand: Readonly<Record<string, number>>, free: Readonly<Record<string, number>>): boolean {
	for (const [dimension, units] of Object.entries(demand)) {
		const available = free[dimension];
		if (available !== undefined && units > available) return false;
	}
	return true;
}

/** Subtract a demand from free units in place. */
export function reserve(demand: Readonly<Record<string, number>>, free: Record<string, number>): void {
	for (const [dimension, units] of Object.entries(demand)) {
		if (free[dimension] !== undefined) free[dimension] -= units;
	}
}

/** Reject a demand with negative, fractional or non-finite units. */
export function assert(demand: Readonly<Record<string, number>>): void {
	for (const [dimension, units] of Object.entries(demand)) {
		if (!Number.isSafeInteger(units) || units < 0) {
			throw new RangeError(`Demand for ${dimension} must be a non-negative integer.`);
		}
	}
}
