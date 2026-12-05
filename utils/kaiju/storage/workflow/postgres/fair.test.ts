import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as scheduler from '@kaiju-ind/scheduler/fair';
import { partition } from '@kaiju-ind/workflow';
import * as fair from './fair.ts';

type Rows = Map<string, fair.NodeType>;

/** Claim one job the way the store does: pick, then write the charges into the saved rows. */
function claim(backlog: Map<string, number>, rows: Rows): string | undefined {
	const leaves = [...backlog].map(([leaf, ready]) => ({ leaf, ready }));
	const [leaf] = fair.order(leaves, [...rows.values()], 1);
	if (leaf === undefined) return undefined;
	for (const charge of fair.charges(leaves, [...rows.values()], leaf)) {
		const saved = rows.get(charge.path);
		rows.set(charge.path, {
			path: charge.path,
			weight: saved?.weight ?? null,
			pass: Math.max((saved?.pass ?? 0) + charge.delta, charge.start + charge.delta),
			vtime: Math.max(saved?.vtime ?? 0, charge.vtime),
			paused: saved?.paused ?? false,
		});
	}
	backlog.set(leaf, backlog.get(leaf)! - 1);
	return leaf;
}

const leaf = (path: readonly string[], band: partition.PriorityType = 3) => partition.leaf(band, path);

describe('fair pick', () => {
	it('serves a small tenant at once even behind a large backlog of another tenant', () => {
		const backlog = new Map([[leaf(['org:a']), 10_000], [leaf(['org:b']), 1]]);
		const rows: Rows = new Map();
		const first = [claim(backlog, rows), claim(backlog, rows)];
		expect(first).toContain(leaf(['org:b']));
	});

	it('shares by weight at every level', () => {
		const backlog = new Map([
			[leaf(['org:a', 'p:x']), 10_000],
			[leaf(['org:a', 'p:y']), 10_000],
			[leaf(['org:b']), 10_000],
		]);
		const rows: Rows = new Map([
			[partition.encode(['band:3', 'org:a']), {
				path: partition.encode(['band:3', 'org:a']),
				weight: 2000,
				pass: 0,
				vtime: 0,
				paused: false,
			}],
		]);
		const counts = new Map<string, number>();
		for (let index = 0; index < 3000; index++) {
			const taken = claim(backlog, rows)!;
			counts.set(taken, (counts.get(taken) ?? 0) + 1);
		}
		// org:a weighs 2, org:b weighs 1; org:a splits its share evenly between its two profiles.
		expect(counts.get(leaf(['org:a', 'p:x']))).toBe(1000);
		expect(counts.get(leaf(['org:a', 'p:y']))).toBe(1000);
		expect(counts.get(leaf(['org:b']))).toBe(1000);
	});

	it('gives every band a share by its 64:16:4:2:1 weight', () => {
		const backlog = new Map([[leaf(['x'], 1), 100_000], [leaf(['x'], 5), 100_000]]);
		const rows: Rows = new Map();
		let low = 0;
		for (let index = 0; index < 650; index++) if (claim(backlog, rows) === leaf(['x'], 5)) low++;
		expect(low).toBe(10);
	});

	it('does not let a node that was idle spend saved credit in one burst', () => {
		const backlog = new Map([[leaf(['org:a']), 10_000]]);
		const rows: Rows = new Map();
		for (let index = 0; index < 500; index++) claim(backlog, rows);
		backlog.set(leaf(['org:b']), 10_000);
		const next = Array.from({ length: 20 }, () => claim(backlog, rows));
		// org:b starts at org:a's pass, so the two alternate instead of org:b taking 500 picks in a row.
		expect(next.filter((item) => item === leaf(['org:b'])).length).toBeLessThanOrEqual(11);
		expect(next.filter((item) => item === leaf(['org:a'])).length).toBeGreaterThanOrEqual(9);
	});

	it('skips paused subtrees and returns nothing when only paused work is ready', () => {
		const paused = partition.encode(['band:3', 'org:a']);
		const rows: Rows = new Map([[paused, { path: paused, weight: null, pass: 0, vtime: 0, paused: true }]]);
		expect(claim(new Map([[leaf(['org:a']), 5], [leaf(['org:b']), 1]]), rows)).toBe(leaf(['org:b']));
		expect(claim(new Map([[leaf(['org:a']), 5]]), rows)).toBeUndefined();
	});

	it('lists further leaves in fair order for a host whose first leaf is locked', () => {
		const leaves = [
			{ leaf: leaf(['org:a']), ready: 3 },
			{ leaf: leaf(['org:b']), ready: 3 },
			{ leaf: leaf(['org:c']), ready: 3 },
		];
		// Equal passes: ties go by the stable hash of each key, not by name.
		const byHash = leaves.map(({ leaf }) => leaf).sort((p, q) => scheduler.hash(p) - scheduler.hash(q));
		expect(fair.order(leaves, [], 3)).toEqual(byHash);
	});

	it('picks from backlog hints in the same order as from exact counts', () => {
		const exact = [
			{ leaf: partition.leaf(3, ['org:a']), ready: 5, head: 1000 },
			{ leaf: partition.leaf(3, ['org:b']), ready: 5, head: 2000 },
			{ leaf: partition.leaf(1, ['org:c']), ready: 5, head: 3000 },
		];
		const rows = [{ path: partition.leaf(3, ['org:a']), weight: null, pass: 50, vtime: 0, paused: false }];
		const hints = fair.hinted(exact.map(({ leaf, head }) => ({ leaf, head })));
		// A hint carries no count, so every hinted leaf stays backlogged until a claim there finds no job. The first
		// pick, the one a claim takes, depends only on which leaves are backlogged, so it is the same. Later lookahead
		// picks can differ, because exact counts let a leaf run out inside the lookahead.
		expect(hints.every((item) => item.ready === Infinity)).toBe(true);
		expect(fair.order(hints, rows, 1)).toEqual(fair.order(exact, rows, 1));
		fair.drop(hints, partition.leaf(3, ['org:b']));
		expect(fair.order(hints, rows, 3)).not.toContain(partition.leaf(3, ['org:b']));
	});

	it('produces picks lazily, the first equal to the first entry of the full order', () => {
		const leaves = Array.from({ length: 20 }, (_, index) => ({ leaf: partition.leaf(3, [`org:${index}`]), ready: 1 }));
		const picks = fair.picks(leaves, [], 8);
		expect(picks.next().value).toBe(fair.order(leaves, [], 8)[0]);
	});

	it('counts jobs without a leaf at the default leaf', () => {
		expect(fair.backlog([{ leaf: null, ready: 2 }, { leaf: fair.defaultLeaf, ready: 3 }])).toEqual([
			{ leaf: fair.defaultLeaf, ready: 5 },
		]);
	});

	it('backs up to the next sibling when every ready child of the entered node is held back', () => {
		const a = partition.encode(['band:3', 'org:a']);
		const b = partition.encode(['band:3', 'org:b']);
		const x = partition.encode(['band:3', 'org:a', 'p:x']);
		const leaves = [{ leaf: leaf(['org:a', 'p:x']), ready: 5 }, { leaf: leaf(['org:b']), ready: 5 }];
		// org:a has the lower pass, so the walk enters it first; its only child is paused, then full.
		const base = [
			{ path: a, weight: null, pass: 0, vtime: 0, paused: false },
			{ path: b, weight: null, pass: 1_000, vtime: 0, paused: false },
		];
		const paused = [...base, { path: x, weight: null, pass: 0, vtime: 0, paused: true }];
		expect(fair.order(leaves, paused, 1)).toEqual([leaf(['org:b'])]);
		const full = [...base, { path: x, weight: null, pass: 0, vtime: 0, paused: false, max_active: 1 }];
		const running = fair.running([{ leaf: leaf(['org:a', 'p:x']), ready: 1 }]);
		expect(fair.order(leaves, full, 1, running)).toEqual([leaf(['org:b'])]);
	});

	it('serves jobs held directly by a node that also has child nodes', () => {
		const backlog = new Map([[leaf(['org:a']), 50], [leaf(['org:a', 'p:x']), 50]]);
		const rows: Rows = new Map();
		const picks = Array.from({ length: 20 }, () => claim(backlog, rows));
		// The jobs of org:a itself compete with p:x as a sibling, so each gets half.
		expect(picks.filter((item) => item === leaf(['org:a'])).length).toBe(10);
		expect(picks.filter((item) => item === leaf(['org:a', 'p:x'])).length).toBe(10);
	});

	it('writes one charge per node for a batch, with the same result as one charge per claim', () => {
		const backlog = [
			{ leaf: leaf(['org:a', 'p:x']), ready: 20 },
			{ leaf: leaf(['org:a', 'p:y']), ready: 20 },
			{ leaf: leaf(['org:b']), ready: 20 },
		];
		/** Apply charges the way the SQL upsert does. */
		const apply = (rows: Rows, charges: readonly fair.ChargeType[]) => {
			for (const charge of charges) {
				const row = rows.get(charge.path);
				rows.set(charge.path, {
					path: charge.path,
					weight: row?.weight ?? null,
					pass: Math.max((row?.pass ?? 0) + charge.delta, charge.start + charge.delta),
					vtime: Math.max(row?.vtime ?? 0, charge.vtime),
					paused: false,
				});
			}
		};
		const single: Rows = new Map();
		const batch: Rows = new Map();
		const one = backlog.map((item) => ({ ...item }));
		const many = backlog.map((item) => ({ ...item }));
		const saved = fair.mutable([]);
		const running = new Map<string, number>();
		const pending = new Map<string, fair.ChargeType>();
		for (let index = 0; index < 16; index++) {
			const [first] = fair.order(one, [...single.values()], 1);
			const charges = fair.charges(one, [...single.values()], first!);
			apply(single, charges);
			one.find((item) => item.leaf === first)!.ready -= 1;
			const [next] = fair.order(many, [...saved.values()], 1, running);
			expect(next).toBe(first);
			const pended = fair.charges(many, [...saved.values()], next!);
			fair.claimed(many, saved, running, next!, pended);
			fair.pend(pending, saved, pended);
		}
		const written = fair.flush(pending);
		apply(batch, written);
		expect(written.map((charge) => charge.depth)).toEqual([...written.map((charge) => charge.depth)].sort());
		for (const [path, row] of single) {
			expect([path, batch.get(path)?.pass, batch.get(path)?.vtime]).toEqual([path, row.pass, row.vtime]);
		}
	});

	it('reads the row of the implicit child of a leaf that is also an inner node', () => {
		const keys = fair.nodes([{ leaf: leaf(['org:a']), ready: 1 }, { leaf: leaf(['org:a', 'p:x']), ready: 1 }]);
		expect(keys).toContain(leaf(['org:a']) + partition.separator + fair.self);
		expect(fair.nodes([{ leaf: leaf(['org:b']), ready: 1 }])).toEqual(['', 'band:3', leaf(['org:b'])]);
	});

	it('breaks a tie of passes by the older head job, then by a stable hash, not by key order', () => {
		const older = [
			{ leaf: leaf(['org:a']), ready: 1, head: 2_000 },
			{ leaf: leaf(['org:z']), ready: 1, head: 1_000 },
		];
		expect(fair.order(older, [], 1)).toEqual([leaf(['org:z'])]);
		const same = [{ leaf: leaf(['org:a']), ready: 1 }, { leaf: leaf(['org:z']), ready: 1 }];
		const byHash = [leaf(['org:a']), leaf(['org:z'])].sort((p, q) => scheduler.hash(p) - scheduler.hash(q));
		expect(fair.order(same, [], 1)).toEqual([byHash[0]]);
	});

	it('picks in the same order as the in-memory scheduler while every leaf stays backlogged', () => {
		let seed = 7;
		const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
		for (let trial = 0; trial < 20; trial++) {
			// Paths may nest: a leaf can also be an inner node, and its own jobs then compete as a sibling.
			const paths = Array.from({ length: 2 + Math.floor(random() * 6) }, () => {
				const depth = 1 + Math.floor(random() * 3);
				return Array.from({ length: depth }, () => `s${Math.floor(random() * 3)}`);
			}).filter((path, index, all) => all.findIndex((other) => other.join('/') === path.join('/')) === index);
			// A fixed clock gives every item the same head, as the leaves below carry none.
			const memory = scheduler.create<string>({ capacity: { slot: 1 }, clock: () => 0 });
			const backlog = new Map<string, number>();
			let id = 0;
			for (const path of paths) {
				backlog.set(leaf(path), 200);
				for (let item = 0; item < 200; item++) memory.add({ id: String(id++), path, value: leaf(path) });
			}
			const rows: Rows = new Map();
			for (let pick = 0; pick < 100; pick++) {
				const [lease] = memory.take({ free: { slot: 1 } }, 1);
				expect(claim(backlog, rows)).toBe(lease!.item.value);
				memory.settle(lease!, 0);
			}
		}
	});

	it('writes no rows for a claim where no level has competing children', () => {
		const only = [{ leaf: leaf(['org:a']), ready: 5 }];
		expect(fair.charges(only, [], leaf(['org:a']))).toEqual([]);
		const two = [{ leaf: leaf(['org:a', 'p:x']), ready: 5 }, { leaf: leaf(['org:b']), ready: 5 }];
		// Root and band:3 have one child each; only band:3's children compete.
		expect(fair.charges(two, [], leaf(['org:a', 'p:x'])).map((item) => [item.path, item.delta > 0, item.vtime]))
			.toEqual([
				['band:3', false, 0],
				[partition.encode(['band:3', 'org:a']), true, 0],
			]);
	});

	it('holds back a node at its running limit, counting picks it simulates', () => {
		const a = partition.encode(['band:3', 'org:a']);
		const rows = [{ path: a, weight: null, pass: 0, vtime: 0, paused: false, max_active: 2 }];
		const leaves = [{ leaf: leaf(['org:a']), ready: 10 }, { leaf: leaf(['org:b']), ready: 10 }];
		// org:a already runs 1, so only 1 more of its jobs fits among the next picks.
		const running = fair.running([{ leaf: leaf(['org:a']), ready: 1 }]);
		expect([...fair.order(leaves, rows, 2, running)].sort()).toEqual([leaf(['org:a']), leaf(['org:b'])].sort());
		expect(fair.order(leaves, rows, 3, fair.running([{ leaf: leaf(['org:a']), ready: 2 }]))).toEqual([
			leaf(['org:b']),
		]);
		expect(fair.limited(rows, leaf(['org:a', 'p:x']))).toEqual([a]);
		expect(fair.limited(rows, leaf(['org:b']))).toEqual([]);
	});

	it('still serves the lowest band at the most extreme band weights a store accepts', () => {
		const backlog = new Map([[partition.leaf(1, ['x']), 10_000], [partition.leaf(5, ['x']), 10_000]]);
		const rows = new Map([
			['band:1', { path: 'band:1', weight: partition.bandCeiling, pass: 0, vtime: 0, paused: false }],
			['band:5', { path: 'band:5', weight: partition.bandFloor, pass: 0, vtime: 0, paused: false }],
		]);
		const picks = Array.from({ length: 650 }, () => claim(backlog, rows));
		const low = picks.filter((item) => item === partition.leaf(5, ['x'])).length;
		// 1 part in 65. The stride lag bound keeps the gap between two band-5 claims to the weight ratio plus one claim
		// for the tie at the start.
		expect(low).toBe(10);
		let gap = 0;
		for (const item of picks) {
			gap = item === partition.leaf(5, ['x']) ? 0 : gap + 1;
			expect(gap).toBeLessThanOrEqual(66);
		}
	});

	it('rechecks rated and paused nodes under their row lock, not only limited ones', () => {
		const rated = partition.encode(['band:3', 'org:r']);
		const paused = partition.encode(['band:3', 'org:p']);
		const rows = [
			{ path: rated, weight: null, pass: 0, vtime: 0, paused: false, max_active: null, rate_milli: 500 },
			{ path: paused, weight: null, pass: 0, vtime: 0, paused: true, max_active: null, rate_milli: null },
		];
		expect(fair.limited(rows, leaf(['org:r', 'p:x']))).toEqual([rated]);
		expect(fair.limited(rows, leaf(['org:p']))).toEqual([paused]);
		expect(fair.limited(rows, leaf(['org:other']))).toEqual([]);
	});

	it('uses a weight saved on a node at the next pick, so weights change at runtime', () => {
		const leaves = [{ leaf: leaf(['org:a']), ready: 100 }, { leaf: leaf(['org:b']), ready: 100 }];
		expect(fair.order(leaves, [], 2)).toHaveLength(2);
		// A heavier org is entered more often in the following picks, with no code change.
		const heavy = [{ path: partition.encode(['band:3', 'org:b']), weight: 4000, pass: 0, vtime: 0, paused: false }];
		const rows = new Map(heavy.map((row) => [row.path, row]));
		const backlog = new Map(leaves.map(({ leaf, ready }) => [leaf, ready]));
		const picks = Array.from({ length: 50 }, () => claim(backlog, rows));
		expect(picks.filter((item) => item === leaf(['org:b'])).length).toBe(40);
	});

	it('sums running attempts per leaf into every node above it', () => {
		const counted = fair.running([{ leaf: leaf(['org:a', 'p:x']), ready: 2 }, { leaf: leaf(['org:a']), ready: 1 }]);
		expect(counted.get('band:3')).toBe(3);
		expect(counted.get(partition.encode(['band:3', 'org:a']))).toBe(3);
		expect(counted.get(partition.encode(['band:3', 'org:a', 'p:x']))).toBe(2);
	});
});

describe('dominant share charge', () => {
	it('charges a plain job 1 and a job holding a scarce key its share in plain jobs', () => {
		expect(fair.dominant(null, {}, 8)).toBe(1);
		expect(fair.dominant(null, { 'proxy:pool': 40 }, 8)).toBe(1);
		expect(fair.dominant({ 'proxy:pool': 10 }, { 'proxy:pool': 40 }, 8)).toBe(2);
		expect(fair.dominant(null, { 'host:x': 2 }, 8)).toBe(4);
		// The largest share wins, and a key named `slot` cannot replace the slot dimension.
		expect(fair.dominant({ a: 1, b: 4 }, { a: 4, b: 8 }, 8)).toBe(4);
		expect(fair.dominant({ slot: 1 }, { slot: 1000 }, 8)).toBe(1);
	});

	it('matches the in-memory scheduler ratio of two items', () => {
		const capacity = { slot: 8, 'key:proxy:pool': 40 };
		const large = scheduler.cost.of({ slot: 1, 'key:proxy:pool': 10 }, capacity);
		const plain = scheduler.cost.of({ slot: 1 }, capacity);
		expect(fair.dominant({ 'proxy:pool': 10 }, { 'proxy:pool': 40 }, 8)).toBe(large / plain);
	});
});

describe('settle correction', () => {
	it('matches the bounded correction of the in-memory scheduler', () => {
		expect(fair.correction(1, 20, 100)).toBe(0);
		expect(fair.correction(4, 20, 100)).toBe(-3);
		expect(fair.correction(1, 400, 100)).toBe(3);
		expect(fair.correction(1, 60_000, 100)).toBe(8);
		expect(fair.correction(2, 100, 100)).toBe(0);
	});

	it('counts held and expected times below the floor as the floor', () => {
		expect(fair.correction(1, 40, 3, 100)).toBe(0);
		expect(fair.correction(1, 400, 3, 100)).toBe(3);
		expect(fair.correction(4, 1, 3, 100)).toBe(0);
		expect(fair.settling()).toEqual({ correct: true, floorMs: 100 });
		expect(() => fair.settling({ floorMs: -1 })).toThrow(RangeError);
		expect(() => fair.settling({ floorMs: 60_001 })).toThrow(RangeError);
	});

	it('corrects nothing without an expected time or a saved charge', () => {
		expect(fair.correction(1, 400, undefined)).toBe(0);
		expect(fair.correction(1, 400, 0)).toBe(0);
		expect(fair.correction(null, 400, 100)).toBe(0);
	});

	it('lists every node below the root on the path, the implicit child, and their default weights', () => {
		const leaf = partition.leaf(1, ['org:a']);
		expect(fair.path(leaf)).toEqual([
			{ path: partition.encode(['band:1']), weight: partition.bandWeights[0] },
			{ path: leaf, weight: partition.defaultWeight },
			{ path: leaf + partition.separator + fair.self, weight: partition.defaultWeight },
		]);
	});
});

describe('oldest-first sweep', () => {
	it('takes the leaf of the oldest head only when it waited past the age limit', () => {
		const sweep = { every: 16, ageMs: 60_000 };
		const now = 1_000_000;
		const backlog = [
			{ leaf: 'a', ready: 5, head: now - 2_000 },
			{ leaf: 'b', ready: 1, head: now - 75_000 },
			{ leaf: 'c', ready: 3 },
		];
		expect(fair.swept(backlog, now, sweep)).toBe('b');
		expect(fair.swept(backlog, now, { every: 16, ageMs: 80_000 })).toBeUndefined();
		expect(fair.swept([{ leaf: 'c', ready: 3 }], now, sweep)).toBeUndefined();
	});

	it('keeps the sweep settings in range, with 1 in 16 and 60 s as defaults', () => {
		expect(fair.sweeping({})).toEqual({ every: 16, ageMs: 60_000 });
		expect(fair.sweeping({ every: 0 })).toEqual({ every: 0, ageMs: 60_000 });
		expect(() => fair.sweeping({ every: 1 })).toThrow(RangeError);
		expect(() => fair.sweeping({ every: 1025 })).toThrow(RangeError);
		expect(() => fair.sweeping({ ageMs: -1 })).toThrow(RangeError);
	});
});

describe('charge contest', () => {
	/**
	 * The levels a claim charges, computed from first principles: a node is contested when its backlogged children,
	 * counting its own jobs as one more child when it also has child nodes, number two or more.
	 */
	function reference(leaves: readonly fair.LeafType[], target: string): string[] {
		const keys = ['', ...partition.prefixes(target)];
		const groups = keys.map(() => new Set<string>());
		const own = keys.map(() => false);
		for (const { leaf, ready } of leaves) {
			if (ready <= 0) continue;
			const prefixes = partition.prefixes(leaf);
			keys.forEach((key, index) => {
				const under = index === 0 || prefixes[index - 1] === key;
				if (!under) return;
				if (prefixes.length > index) groups[index]!.add(prefixes[index]!);
				else own[index] = true;
			});
		}
		const contested = keys.map((_, index) => groups[index]!.size + (own[index] && groups[index]!.size > 0 ? 1 : 0) > 1);
		const charged: string[] = [];
		keys.forEach((key, index) => {
			if (index > 0 && contested[index - 1]) charged.push(key);
		});
		const last = keys.length - 1;
		if (own[last] && groups[last]!.size > 0 && contested[last]) charged.push(target + partition.separator + fair.self);
		return charged;
	}

	it('charges the same levels as a full tree, on random trees', () => {
		let seed = 7;
		const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
		for (let round = 0; round < 500; round++) {
			const leaves: fair.LeafType[] = [];
			const count = 1 + Math.floor(random() * 12);
			for (let index = 0; index < count; index++) {
				const depth = 1 + Math.floor(random() * 3);
				const path = Array.from({ length: depth }, (_, level) => `n${level}:${Math.floor(random() * 3)}`);
				leaves.push({ leaf: leaf(path), ready: Math.floor(random() * 3) });
			}
			const ready = leaves.filter((item) => item.ready > 0);
			if (ready.length === 0) continue;
			const target = ready[Math.floor(random() * ready.length)]!.leaf;
			const charged = fair.charges(leaves, [], target).filter((item) => item.delta > 0).map((item) => item.path);
			expect(charged).toEqual(reference(leaves, target));
		}
	});
});
