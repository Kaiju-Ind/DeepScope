# `@kaiju-ind/storage/workflow/postgres`

Someone submits a note for background saving. The worker can stop after completing a step but before the rest of
the job runs. Store the accepted job and its recorded progress in PostgreSQL so a compatible replacement worker
can continue from committed steps and use saved write receipts. The adapter supplies that job queue itself.

The application owns its Postgres.js pool, business SQL, authorization, and remote-write safety. The adapter borrows
that pool and owns the tables in `utils_workflow`. Importing it starts no worker, opens no pool, and runs no migration.

The adapter sends no SQL strings. Its tables, trigger functions and triggers are typed definitions in `schema/`, and
every statement is a named function in `statements/`, built with [`@kaiju-ind/sql`](../../../sql/README.md).
`statements.sql` holds their compiled SQL. The statement tests compare it and ask PostgreSQL to describe each one, so a
change to the SQL shows in review and a wrong column fails before it runs.

The adapter uses PostgreSQL `transaction_timeout` for its owned transactions. Run the complete repository tests with
PostgreSQL 18.3, which matches CI; a server without that setting rejects this workflow path. The separate state and
queue adapters have their own contracts and do not imply compatibility for this one.

PostgreSQL can apply its own timeouts only after a transaction gets a connection and while the server can respond.
If your application supplies the pool, limit how much work can wait for a connection. Set Postgres.js
`queue_timeout` and decide how the client detects a broken connection. When you choose a lease duration, allow time
to get a connection as well as time to run the SQL.

The adapter does not close your pool to force a pending call to end. The
[recovery tests](../../../../docs/maintenance/07-recovery.md#keep-permission-alive-during-a-long-database-run)
check three different failures: work waiting for a connection, a paused server, and a worker whose write permission expired.

Start with [the background-work walkthrough](../../../../docs/workflows/01-basics.md). Then read the complete
[HTTP service](../../../../tests/workflows/scenarios/service.ts),
[worker](../../../../tests/workflows/scenarios/host.ts), [Core import](../../../../tests/workflows/scenarios/core.ts),
and [Intelligence research](../../../../tests/workflows/scenarios/intelligence.ts) consumers. The
[test guide](../../../../docs/workflows/07-tests.md) explains both process recovery and actual service/worker
containers.

## Save one accepted note and reopen its result

Start with one note before adding a multi-step workflow. The client first accepts a note command. `serve` starts a
worker that performs the write, and a receipt records its result in the same transaction. A newly opened client then
reads the saved result, using the reference returned at acceptance.

Think of the receipt as a saved answer to “did this job already write this note?” It is stored in the same
transaction as the note. If a connection drops after commit, a retry can read that answer before writing again.

```mermaid
flowchart TD
    Command[Accept the note command] --> Accepted[Commit source command and job together]
    Accepted --> Worker[Worker claims the job]
    Worker --> Permission[Check current claim inside transaction]
    Permission --> Check[Check the saved receipt]
    Check -->|Found| Result[Return the saved result]
    Check -->|Missing| Write[Commit note and receipt together]
    Write --> Result
    Result --> Reopen[New client reads the saved result]
```

The names in the program describe different jobs:

| Name | What it does here |
| --- | --- |
| `SaveNote` | Declares the input, result, and resources the activity needs. It does not write a note. |
| `SaveNoteLive` | Implements that declaration with SQL. The worker calls it. |
| `Store` | Declares a resource the activity can request. The resource collection supplies the open store view. |
| `Policy` | Sets queue limits, attempt limits, lease renewal, and retention for accepted work. |
| `client` / `worker` | The client accepts commands and reads results. The worker claims accepted jobs and runs activities. |

Use a **disposable PostgreSQL 18.3 database**, Postgres.js 4.0.0 from this checkout, and the pinned Deno host. The
example creates application tables and explicitly migrates `utils_workflow`; do not point it at a production database.
From the repository root:

```sh
mise run prepare
docker run --name utils-docs-postgres --rm -d -e POSTGRES_PASSWORD=example -p 55432:5432 postgres:18.3
```

Wait until `docker exec utils-docs-postgres pg_isready -U postgres` succeeds. Save the following program as `save-note.ts`
at the repository root, then run:

```sh
DATABASE_URL=postgres://postgres:example@127.0.0.1:55432/postgres mise exec -- deno run --allow-env --allow-net save-note.ts
```

The environment permission lets the program read its URL and Postgres.js read driver defaults; network permission lets
it connect to PostgreSQL. `open` borrows the SQL pool. `migrate` is explicit setup, and the outer `finally` closes that
pool only after worker/resource/store cleanup. In a deployment, run migration as a maintenance step before workers start.

```ts
import postgresjs from 'postgres';
import * as postgres from '@kaiju-ind/storage/workflow/postgres';
import * as workflow from '@kaiju-ind/workflow';
import * as activity from '@kaiju-ind/activity';
import * as engine from '@kaiju-ind/activity/engine';
import * as context from '@kaiju-ind/context';
import * as resource from '@kaiju-ind/capability/resource';
import * as schema from '@kaiju-ind/schema';

// The application owns this pool. Close it after the worker and store views stop.
const url = Deno.env.get('DATABASE_URL');
if (!url) throw new Error('DATABASE_URL must select a disposable PostgreSQL 18.3 database.');
const sql = postgresjs(url, { max: 4, onnotice() {} });
const namespace = 'docs-save-note-v1';

// Describe where the activity can run and which borrowed resource it needs.
const Local = engine.define({ id: 'notes.local' });
const Store = resource.define<postgres.StoreType>()({
	id: 'notes.store',
	description: 'Borrow the workflow store for guarded SQL.',
});

// This declaration checks input and output. The implementation below performs the write.
const SaveNote = activity.define({
	id: 'notes.save',
	version: '1',
	input: schema.object({ id: schema.string(), title: schema.string({ minLength: 1 }) }),
	result: schema.object({ id: schema.string() }),
	placement: engine.require(Local),
	resources: [Store],
});

// Bound accepted work, retries, and saved data. Lease durations and deadlines are milliseconds.
const Policy = workflow.PolicySchema.parse({
	id: 'notes.policy',
	version: '1',
	limits: {
		inputBytes: 4096,
		resultBytes: 4096,
		historyBytes: 16384,
		pendingRoots: 4,
		reservedSuccessors: 0,
		pendingChildren: 0,
		pendingFinalizers: 0,
	},
	claims: { leaseMs: 5000, renewEveryMs: 500, recoverEveryMs: 100 },
	activities: [{
		definition: SaveNote,
		maxAttempts: 3,
		deadlineMs: 20000,
		retry: 'transient',
		delay: { initialMs: 50, maximumMs: 500 },
		recovery: 'retry',
		requires: ['postgres.transactions', 'postgres.receipts'],
	}],
	workflows: [],
	successors: [],
	finalizers: [],
	retention: { dedupeMs: 60000, resultsMs: 60000, auditMs: 60000 },
});
try {
	// An explicit setup step for this disposable example, not import-time behavior.
	await postgres.migrate({ database: sql });
	await sql`create table if not exists utils_docs_commands(namespace text, id text, title text, primary key(namespace,id))`;
	await sql`create table if not exists utils_docs_notes(namespace text, id text, title text)`;
	let ref: workflow.ReferenceType;
	{
		await using store = postgres.open({ database: sql, namespace, notifications: false });
		const client = workflow.client({ store, policy: Policy });
		const input = { id: 'note-1', title: 'Summer trip' };

		// Commit the source command and its accepted job together. No activity runs in this transaction.
		ref = await postgres.begin(sql, async (tx) => {
			await tx`insert into utils_docs_commands values (${namespace},${input.id},${input.title}) on conflict do nothing`;
			return await client.in(tx).submit(SaveNote, input, { scope: 'account-1', key: input.id });
		});
		const repeated = await client.trigger(SaveNote, input, { scope: 'account-1', key: input.id });
		console.log('Same accepted run:', ref.id === repeated.id);

		/** Save the note once for this job and write key, including after a lost commit reply. */
		const SaveNoteLive = activity.implement(SaveNote, {
			/** Use the worker-issued claim to check permission before changing business data. */
			async run(ctx) {
				const database = await ctx.get(Store);
				const saved = await database.transaction(ctx.claim, {
					key: 'note-write-v1',
					input: ctx.input,
					result: SaveNote.result,
				}, async (tx, receipt) => {
					// A prior receipt means this insert already committed. Return it without inserting again.
					const previous = await receipt.get();
					if (previous !== undefined) return previous;
					await tx`insert into utils_docs_notes values (${namespace},${ctx.input.id},${ctx.input.title})`;
					// The note and receipt commit together when this callback returns.
					return await receipt.save({ id: ctx.input.id });
				});
				return saved.value;
			},
		});

		// The context owns local resource lifetime. The resource collection lends the store to the activity.
		await using owner = context.create({ id: 'note-host' });
		await using resources = resource.create(
			resource.implementations(resource.implement(Store, { create: () => store })),
			{ ctx: owner, host: {} },
		);

		// Start the worker after setup and activity implementation. It claims the accepted job.
		await using worker = await workflow.serve({
			store,
			resources,
			engine: Local,
			policies: [Policy],
			activities: [SaveNoteLive],
			workflows: [],
			hostId: 'note-host',
			shutdown: new AbortController().signal,
			pollIntervalMs: 100,
			capacity: { activations: 1, activities: 1, finalizers: 1, control: 1 },
		});
		console.log('Saved:', (await client.wait(SaveNote, ref, { signal: AbortSignal.timeout(30000) })).id);
		// Stop accepting local work and wait for active work before the scope disposes its owners.
		await worker.drain();
	}
	// A new view reads committed state. This is owner reconstruction, not a process-kill test.
	await using reopened = postgres.open({ database: sql, namespace, notifications: false });
	const reader = workflow.client({ store: reopened, policy: Policy });
	console.log('Reopened result:', (await reader.wait(SaveNote, ref, { signal: AbortSignal.timeout(5000) })).id);
	const rows = await sql`select count(*)::integer as count from utils_docs_notes where namespace=${namespace}`;
	console.log('Business writes:', rows[0]!.count);
} finally {
	await sql.end();
}
```

Expected application output in this disposable database:

```text
Same accepted run: true
Saved: note-1
Reopened result: note-1
Business writes: 1
```

The first transaction saves the source command and accepts `SaveNote` together. The second matching submission returns
the same run. The worker later saves the note and its receipt in another transaction. The callback checks the receipt
before writing: when a replacement retries after that transaction committed, it returns the saved receipt rather than
inserting again. The receipt belongs to that logical activity job and key, not to every note with the same title.

Closing a store view and reopening it reads saved state without rerunning the activity. This program demonstrates
acceptance deduplication and owner reconstruction; it deliberately does not kill the process between write and result
publication. The [recovery suite](../../../../tests/workflows/recovery.test.ts) exercises that distinct crash window. Repeating
this script while the same command/result are retained reattaches to the same run. After pruning ends deduplication,
new acceptance can write again: production domain keys or retention policy must protect the intended business lifetime.

| Failure point | What remains | Recovery |
| --- | --- | --- |
| Before acceptance commit | Neither source command nor job from that transaction. | Retry with the same command key. |
| During note/receipt transaction | Both roll back. | A permitted replacement executes the write. |
| After note/receipt commit, before result publication | Note and receipt remain. | Replacement reads receipt and returns its result. |
| Old worker attempts a new guarded write after replacement | Old permission is stale. | Store rejects; it cannot replace the current result. |
| Remote API succeeds but reply is lost | SQL cannot infer that API's outcome. | Reconcile or reuse a receiver-owned idempotency key. |

Stop the disposable database after the example with `docker stop utils-docs-postgres`. No automatic retention loop or
container lifecycle is installed by the library.

The [transaction guide](../../../../docs/postgres/01-workflow.md) explains the same note's commit boundaries and exact
receipt calls. [Connected consumers](../../../../docs/workflows/14-consumers.md) extend this model with process/thread
engines, standard progress and registered durable cleanup. The application remains responsible for authorization and
remote-write safety.

## Optionally check that construction stays lazy

For an import-safe start, construct and close a store without requesting database work:

Postgres.js reads its `PG*` environment defaults during construction. Deno must permit those named reads, even when the
connection URL is explicit. The example runner grants only the driver defaults and no network permission.

```ts runnable
import postgresjs from 'postgres';
import * as postgres from '@kaiju-ind/storage/workflow/postgres';

const sql = postgresjs('postgres://fixture:fixture@127.0.0.1:1/example');
await using store = postgres.open({ database: sql, namespace: 'example' });
console.log(store.namespace);
await sql.end();
```

```text output
example
```

## Execution and wake-ups

The [execution guide](https://github.com/okikio/utils/blob/main/docs/workflows/13-execution.md) explains the common
activity and workflow operations across local and durable hosts. It also covers saved parallel branches, relative sleep,
race cancellation, notification ownership, and crash tests. A PostgreSQL worker listens before scanning and keeps a
bounded fallback scan. `serve({ pollIntervalMs })` sets the maximum idle interval; its default is 1000 ms.
`postgres.open({ database, namespace, notifications: false })` selects polling for transaction-pooled connections. The
worker owns its notification session. The application owns its query pool and closes it after worker drain.

## Claim several jobs in one transaction

`store.takeMany(host, definitions, limit)` claims up to 64 jobs in one transaction; `serve` uses it for activities and
finalizers, up to its `claimBatch` (default 16). The jobs and their order equal the same number of single `take`
calls in a row. The batch reads the host, capacity, backlog and fairness rows once, keeps them current in memory, and
writes each fairness node once at the end, root first:

```text
 take × 16       per claim: read host, slots, leaves, rows … claim … charge band:3, org:a, p:x
 takeMany(16)    once: read host, slots, leaves, rows
                 16×: claim (job, attempt, limited rows and keys under lock)
                 once: charge band:3, org:a, p:x   pass = greatest(pass + Σdelta, final pass)
```

A busy org's row is then written once per batch, not once per job. A batch never waits for a limited node or key row
that another host holds; it skips that leaf or job and tries the next fair one. Batches therefore cannot lock rows in
opposite orders, and the only rows they wait on are charge rows, which every host writes in the same order. A single
`take` still waits for those rows, as before. If the process dies before commit, the batch rolls back and its jobs
stay ready.

## Admit work in parallel

Admission checks limits and duplicate keys. Each limit has its own lock, so admissions that share no limit do not wait
for each other:

```text
root run            lock (namespace, policy id, policy version)   pending-root and reservation limits
child or successor  lock (namespace, parent run)                  the parent's child and successor counts
same key twice      INSERT .. ON CONFLICT DO NOTHING              the saved run wins; a different request conflicts
```

Roots under one policy still admit one at a time, because they share that policy's limits. A key that two racing
requests submit resolves to one run, or to `admission_conflict` when the requests differ.

## Share hosts fairly between tenants

A claim does not take the oldest ready job. It walks the tenant tree from the root and enters the backlogged child
with the lowest virtual pass at each level, then takes the oldest job at the chosen leaf:

```text
take(host)
  leaves  := leaves the backlog hint says hold due work this host may run    (one row per leaf, not per job)
  rows    := partitions rows of the root and every node above them
  for leaf in fair order (up to 8):                                try the next one if other hosts hold it
     job := oldest claimable job at leaf                            SKIP LOCKED, same checks as before
     if job: charge each level where children compete, root first; return job
```

### Find backlogged leaves without counting every job

A claim needs the leaves that hold ready work, but it does not need to count every ready job to find them. The
`backlog` table is a hint with one row per leaf, definition and finalizer flag. A trigger on `jobs` writes it when a
job becomes ready or its `available` time moves while ready, so every writer keeps it, including recovery, retries and
operator SQL. Claims never write it, so a claim adds no write here.

```text
 jobs row becomes ready ──trigger──► backlog (leaf, definition, finalizer)
                                      head    = least(head, available)    a lower bound of the oldest due time
                                      version = version + 1               tells a concurrent repair the row changed

 claim reads backlog rows with head <= now ──► fair pick ──► candidates at the chosen leaf (exact checks)
                                                                 │
                                       no job there at all ◄─────┘  a miss: repair the hint, try the next leaf
```

The hint can be stale in one direction only: a row can outlive its jobs, but a ready job always has a row whose
`head` is at or before its `available` time. A claim that finds no job at a hinted leaf repairs the row:

| What the claim finds for that row       | Repair                                                        |
| --------------------------------------- | ------------------------------------------------------------- |
| no ready job left                       | delete the row, if its `version` is unchanged                 |
| the oldest ready job is not yet due     | raise `head` to that time, if its `version` is unchanged      |
| a due job, but this host cannot take it | leave the row; the job is paused, placed elsewhere or locked  |

The version check keeps a job that becomes ready at the same moment: its trigger bumps the version first, or waits
for the repair to commit and then writes a fresh row. When a claim misses on hinted leaves and still finds nothing,
it counts the ready jobs this host may run once, exactly, and picks again, so a host that cannot take the hinted work
still reaches work elsewhere.

Revision 5 adds the table and fills it from the ready jobs at upgrade time. On 1,000 backlogged tenants this read
costs about 4 ms on the database instead of about 16 ms for the per-claim count, and the claim no longer grows with
the number of ready jobs per tenant. Numbers are from one local PostgreSQL 18 run; compare on your own hardware.

### Reuse the pick state between claims

With many tenants, reading and decoding the hinted leaves and the fairness rows above them cost more than the rest of
the claim. Each store view therefore keeps that pick state between its claims and updates it in memory as it claims,
the same way one batch does. It reads the state again in the claim transaction when the state is older than
`pick.maxAgeMs` (default 250), when its leaves ran out, or when a cached pick finds nothing:

```text
 claim 1 (cold)        read hints + passes in the transaction ─► pick ─► commit ─► keep state
 claim 2..n            reuse state ────────────────────────────► pick ─► commit ─► keep state
 state too old         read again in the transaction ──────────► pick ─► commit ─► keep state
 cached pick empty     read again in the same transaction, pick once more
```

The state only orders the leaves to try. Pauses, limits, constraint keys, units and the job are still read and
locked in the claim, so a stale state never admits a claim that should be refused. What it can cost is fairness for a
short time: other hosts' charges and new tenants reach this host's picks at its next read, so at most
`pick.maxAgeMs` later. A host that claims alone picks exactly as without the cache. Pass `pick: { maxAgeMs: 0 }` to
`open()` to read the state in every claim.

```ts
const store = postgres.open({ database: sql, namespace: 'jobs', pick: { maxAgeMs: 100 } });
```

On 1,000 backlogged tenants with 10,000 saved nodes, one local PostgreSQL 18 run measured a claim at p50 18.9 ms and
p99 42.7 ms before, and p50 9.8–10.6 ms and p99 24.4–28.7 ms with the cache. The remaining time is the claim's own
round trips and their encoding, not the pick.

### Send a claim's statements in fewer round trips

A claim that waits for each statement before it sends the next one pays one round trip per statement. On a
Postgres.js connection the store sends statements that do not need each other's results together, and the server still
runs them in the order sent, so locks and reads behave as before:

```text
 before   limits │ lineage │ ancestors │ host │ slot lock │ slots │ candidates │ run │ job │ claim │ attempt │ charges │ commit
 after    limits + host check + slot lock + slots │ candidates │ run + job │ claim + attempt + charges + commit
```

- The transaction limits go out with the first statements of the transaction instead of on their own.
- A host generation never changes its lineage or affinity, so the store reads them once per generation and keeps them.
  Later claims send the ancestor locks, the host lock and the slot check together.
- The run and the job of a candidate are read together. The candidate query already holds the run lock, so the lock
  order stays run, then job.
- Writes whose results the claim does not need (the claim, the attempt, rate state, held units and the fairness
  charges) are sent without waiting and checked once before the commit. If one fails, the store reports that write's
  error, not the error of the statement after it.
- The charge step reads only the path it charges, not a second full tree of the backlog.

Any other executor runs the same statements one at a time, in the same order. Skipping the lineage read saves one
statement per claim (12.15 to 11.15 for one tenant). WAL per claim is unchanged; what drops is the time a claim waits.

On 1,000 backlogged tenants with 10,000 saved nodes, one local PostgreSQL 18 runner measured a single claim at p50
10.1–11.3 ms and p99 31–47 ms before, and p50 6.6–7.2 ms and p99 22–37 ms after, on a shared machine. The target of
5 ms p50 is not met yet: the rest is the client's own work per statement (encoding, socket writes and parsing).

The latest run on the same workload, after the latency, fairness and scheduling changes, measured a single claim at
p50 6.1 ms and p99 20.9 ms. The p99 target of 25 ms is met. The p50 target of 5 ms is not met yet. The remaining
time is client CPU: encoding statements, writing to the socket and parsing replies, not the database or the pick.

Splitting a namespace into shards (one fairness tree per shard) is not built. Shards spread database work, and the
database is no longer the slow part. Measure client CPU per claim on the target hosts first. Build shards only if the
database becomes the limit again.

### How a claim charges the tree

A claim adds `2^20 * cost / weight` to the pass of each node on its path whose parent chose between two or more
backlogged children, so a node with twice the weight is entered twice as often. Uncontested levels are not written: a
namespace with one busy tenant claims without any shared fairness row. Bands weigh 64:16:4:2:1 unless configured, so band 5 still runs while band 1 is busy. A node that was
idle re-enters at its parent's `vtime`, the start pass of the last child charged there, so idle time earns no burst.
Charges only add, with `greatest()`, so concurrent claims on many hosts all count.

Operators set a node's weight, running-attempt limit and pause with `configurePartition`. A path without a band
applies under every band. Each change needs the node's current revision. Weights are data on each node, read at
every claim, so a change applies to the next claim without a restart. A node without a saved weight uses the default,
which is the same for every node below a band. The store knows nothing about plans or prices: a caller that wants
weights to follow a plan writes those weights itself.

```ts ignore
await store.configurePartition(['org:acme'], { weight: 2000, maxActive: 40 }, { revision: 0 }); // { revision: 1 }
await store.configurePartition(['band:3', 'org:zed'], { paused: true }, { revision: 0 });
```

A claim skips nodes that are paused or at their limit. Before it takes a job under a limited node, it locks that
node's row and counts its running attempts again, so hosts never pass the limit together.

The walk backs up. If it enters a node whose ready children are all paused or full, it returns to the parent and
tries the next child in fair order, so one blocked subtree never stops the claim for everyone else:

```text
 band:3 ──┬── org:a (lowest pass) ── p:x  paused     1. enter org:a, no open child
          └── org:b ── ready                         2. back up, enter org:b, claim there
```

A node can hold jobs of its own and have child nodes at the same time, for example partition `[org:a]` next to
`[org:a, p:x]`. Its own jobs then sit in an implicit child with the empty segment, which no partition may use, and
compete with `p:x` as a sibling. The in-memory scheduler keeps every item in the same kind of queue node, so both
pick alike.

When passes are equal, the child whose oldest ready job became available first goes first, then the child with the
lower stable hash of its key (`hash` from `@kaiju-ind/scheduler/fair`). Key order is only the last resort, so no
tenant wins ties just because its name sorts early.

No setting can stop a priority band. A band itself takes only a weight from 1,000 to 64,000 milli-units; a pause, a
limit or a rate on a band is refused. Urgent work can take most of the capacity (64 parts in 65 at the bounds), never
all of it. Pause or limit tenants below a band instead.

The application sets each run's band (`priority`) from the kind of work, for example 1 for an interactive request
and 5 for a nightly refresh. The store does not grant bands to tenants: every tenant can submit work in every band, and
the tenant tree below each band keeps tenants fair with each other there.

### Limit shared keys and starts per second

Some limits lie across the tree. Two orgs can crawl the same target host, and every tenant shares one proxy pool. An
activity names up to 4 **constraint keys**, and the operator gives a key a running-attempt limit, a rate or a pause:

```ts ignore
await store.configureConstraint('host:example.com', { maxActive: 2, rate: { perSecond: 1, burst: 1 } }, { revision: 0 });
await store.configurePartition(['org:free'], { rate: { perSecond: 5, burst: 10 } }, { revision: 0 });
```

```text
 claim a job at the fair leaf:
   lock each limited node on its path, root first      paused? at maxActive? rate refuses a start now?
   for each of the job's keys, sorted:                 paused? rate (locks the key row)? enough free units?
   any check fails  -> try the next job at this leaf (it may name other keys), then the next fair leaf
   every check passes -> claim, hold the units, save the new rate state (TAT) of every rated node and key
```

#### Share one pool between every tenant

A key's `maxActive` counts **units**, and an activity holds 1 unit of each key it names unless its `demand` says more.
One key can therefore model a real pool, such as a proxy that allows 40 connections in total:

```ts ignore
await store.configureConstraint('proxy:pool', { maxActive: 40 }, { revision: 0 });
// In a workflow: this attempt holds 2 of the 40 connections while it runs.
yield* activity.request(Fetch, input, { constraints: ['proxy:pool'], demand: { 'proxy:pool': 2 } });
```

Each unit is a row in `capacity`. A claim locks free unit rows with `SKIP LOCKED` and writes its job into them, so 16
hosts that claim from one 40-unit key lock 16 different rows instead of waiting for one counter row:

```text
 capacity  proxy:pool   slot 0 job a   slot 1 job b   slot 2 free   …   slot 39 free
 host 1 claims ── locks slot 2 ──┐
 host 2 claims ── slot 2 locked, skip ── locks slot 3
 host 3 claims ── slots 2, 3 locked, skip ── locks slot 4
```

A unit is free when its job no longer holds it: the job is gone, it was retried (new generation), it is no longer
claimed, or its lease expired. Settle, cancel and recovery therefore free units without writing to `capacity`. Because a
lock can see a unit row newer than the statement's snapshot, the claim reads its locked units once more in a new
statement and drops any unit that a racing claim took first.

The tenant tree still decides whose job gets each free unit, and a claim charges the job's **dominant share** instead
of 1. The share is the largest of 1 host slot out of the host's activity slots and `demand / maxActive` of each limited
key, divided by the share of one slot, so a plain job still costs 1:

```text
 host with 8 slots, proxy:pool 40     demand 2  ->  max(1/8, 2/40)  = 1/8  -> cost 1
                                      demand 10 ->  max(1/8, 10/40) = 1/4  -> cost 2
 host with 8 slots, host:x 2          demand 1  ->  max(1/8, 1/2)   = 1/2  -> cost 4
```

A tenant whose jobs hold a scarce key moves its pass further per claim, so it cannot take more than its share of that
key. The same `cost.of` as `@kaiju-ind/scheduler/fair` computes the share.

#### Cap each tenant's part of a pool

The dominant-share charge slows a tenant down, but a tenant alone on a quiet pool can still take every unit. A key's
`share` caps the units one tenant holds at once. The tenant is the first partition segment of the run, so `org:a` and
`org:a␟profile:x` count as one tenant. The share is the same number for every tenant: it is data on the key, not a
grant to one organization.

```ts ignore
await store.configureConstraint('proxy:pool', { maxActive: 40, share: 10 }, { revision: 0 });
```

A tenant's units are rows of a second key, the pool key and the tenant joined by U+001F. No configured key can name
it, because keys cannot hold control characters. A claim locks a tenant unit first and a pool unit second, both with
`SKIP LOCKED`:

```text
 claim for org:a of proxy:pool (max 40, share 10)
   proxy:pool␟org:a   lock 1 free unit below 10    none free -> the job waits; no pool unit is locked
   proxy:pool         lock 1 free unit below 40    none free -> the job waits
   hold both units for the job                     settle frees both; nothing writes to free them
```

A tenant's rows are added on its first claim of the key, once per process and share. The store remembers that only
after the claim commits, so a rolled-back claim adds them again next time. Measured by `tests/workflows/claim-cost.test.ts` (two tenants, one key of 1,000 units):

| Claim of a job that names the key | Statements per claim | WAL per claim, median |
| --- | --- | --- |
| without `share` | 17.15 | 4,316 B |
| with `share` 500 | 20.15 | 4,673 B |

The 3 more statements lock, confirm and hold the tenant unit. Both locks use `SKIP LOCKED`, so a claim never waits
on a unit another claim holds.

`inspect.constraints()` lists the `share`, and `inspect.explain()` gives the cause `share` with the tenant, its held
units and the share when a job waits for its tenant.

#### Lend a resource session as units

A resource session (`@kaiju-ind/capability/resource/session`) lends one live resource, such as a browser, to at most
`maximumBorrows` callers. `constraint.session(id)` names the key that holds its borrows. Configure it with the
session's `maximumBorrows`, and name it on the activities that `placement.session` sends to the session's owner:

```ts ignore
await store.configureConstraint(constraint.session(id), { maxActive: 4, share: 2 }, { revision: 0 });
yield* activity.request(Browse, input, { placement: placement.session(saved), constraints: [constraint.session(id)] });
```

A claim then starts a borrowing activity only while a borrow is free, so the session's `borrow` does not refuse it as
busy, and with a `share` no tenant takes every borrow of a session that tenants share.

#### Count a host's own units

A key is shared by every host. Some limits belong to one host instead: the browser tabs it can open, or its memory.
A served host declares them as `units`, and keeps what its running attempts hold in memory. Each claim passes both,
so the store skips a job that needs more of a dimension than is free and charges that dimension in the dominant share:

```text
 serve({ units: { tabs: 8 } })          held in memory: tabs 7
 claim:  job demand { tabs: 2 }         skip: 1 tab free, try the next job or leaf
         job demand { tabs: 1 }         claim; held tabs 8 until its attempt settles
         job demand { 'proxy:pool': 1 } no host dimension named: only the key's units count
```

A dimension the demand does not name holds 0, unlike a key, where a missing demand holds 1: a plain fetch opens no tab.
Nothing is written for host units, so a crashed host frees them with nothing to clean up. Other stores' `takeMany`
must apply the same rule; `serve` refuses `units` with a store that has no `takeMany`.

```ts
await workflow.serve({ ...options, units: { tabs: 8, memoryMiB: 4096 } });
```

Rates use GCRA: one saved instant, the theoretical arrival time, with the database clock. A rate of 1 per second with
burst 3 lets 3 starts through after an idle period, then 1 per second. A start that did not happen spends no rate.
A key without a saved policy has no limit. Keys are not part of an instruction's fingerprint, so a program can change
them without a replay conflict. Only this store enforces keys; other stores ignore them.

### Correct the charge by the time an attempt held

A claim charges its cost before the attempt runs, so it cannot know how long the attempt holds its slot. A tenant whose
jobs run 10 times as long as another tenant's jobs would hold 10 times the slot time at equal claim counts. Settle
corrects that, as `settle` of `@kaiju-ind/scheduler/fair` does in memory:

```text
 claim    jobs.charged := cost                             (same UPDATE as the claim, no extra statement)
 settle   actual     := charged * max(held, floor) / max(average, floor)
          correction := clamp(round(actual - charged), 1 - charged, 8 * charged)
          correction != 0:  pass += div(2^20 * correction, weight) on the saved rows of the job's path, never below 0
 commit   timings: average := 0.8 * average + 0.2 * held   (own statement; the host keeps the new average)
```

```text
 floor 100 ms, definition average 2 s, charged 1
   held 1.5 s   actual 0.75   correction  0    the bound keeps at least 1 job charged
   held 6 s     actual 3      correction +2    the tenant waits 2 claims longer for its next turn
   held 60 s    actual 30     correction +8    one long attempt moves a pass at most 8 charges
 charged 4 (scarce key), held 0.5 s           correction -3    a short attempt gets most of its charge back
```

The host measures the held time itself, from claim to settle, so no clock is read in SQL. Attempts shorter than the
floor (`settle: { floorMs }`, default 100 ms) are never corrected, because their differences are timer and round-trip
noise. A correction of 0, the usual case, writes no fairness row. Every host settles the same definitions, so the
`timings` upsert runs on its own after the settle commits and holds its row lock only for that statement. A host
corrects with the average it last saw, so its first settle of a definition only adds a sample.
The bound keeps one settle from moving a pass far, so no tenant is shut out, and nothing that runs is stopped.
`settle: { correct: false }` keeps every charge as claimed and still saves the averages.

### Sweep the oldest job against starvation

The fair pick bounds how far a tenant falls behind, but only while its pass is right. A pass that drifted, a leaf whose
rows another host keeps locked, or a defect in the pick could still leave one job waiting. A sweep puts a ceiling on
that wait. 1 claim in 16 of each store view may sweep: when the oldest ready job of the host's backlog has waited
longer than 60 s, that claim tries its leaf first. The claim still charges the leaf's path, so the swept tenant pays
for the job as usual.

```text
 claim  1..15   fair order
 claim 16       oldest head 75 s ago (org:b)  -> try org:b first, then the fair order
 claim 32       oldest head 20 s ago          -> fair order, no sweep
```

A young backlog never sweeps, so a burst keeps its fair order. A job that every fair pick skips starts within about
`60 s + 16 / R` at a claim rate of `R` per second. Both numbers are data in `settings`, per namespace:

```ts ignore
await store.configureSweep({ every: 8, ageMs: 10_000 }, { revision: 0 }); // 0 for a namespace with no saved settings
await store.configureSweep({ every: 0 }, { revision: 1 }); // turn the sweep off
```

`every` is 0 (off) or 2 to 1024; a sweep of every claim would replace fair order with oldest-first, so 1 is refused.
Hosts read the settings with the pick state, so a change applies within the pick cache age, and a cached claim reads
nothing more. Each sweep claim emits the `postgres.workflow.claim.sweep` notice.

Not yet: strict bands with promotion. `fair.ts` holds the pure pick and `fair.test.ts` checks it against
`@kaiju-ind/scheduler/fair`.

## Give the queue its own database

The store writes only to the `utils_workflow` schema of the database you pass as `database`. That database can be
the application's own, or one used only for workflows. Both work; the choice decides what can commit together.

```text
 shared database                                 separate workflow database
 ┌──────────────────────────────┐               ┌───────────────┐   ┌──────────────────────┐
 │ app tables + utils_workflow  │               │ app tables    │   │ utils_workflow       │
 │  admit work in the app's     │               │               │   │  claims, leases,     │
 │  transaction; receipts and   │               │  no shared    │   │  history, receipts   │
 │  app rows commit together    │               │  transaction  │   │                      │
 └──────────────────────────────┘               └───────────────┘   └──────────────────────┘
```

- **Shared:** `postgres.begin(db, (tx) => client.in(tx).submit(…))` accepts a run in the same transaction as the
  application's rows, and `store.transaction()` commits an activity's write with its receipt. A crash cannot leave one
  without the other.
- **Separate:** claims, lease renewals, heartbeats, history and their WAL, vacuum and failover stay off the
  application's primary, and the queue can use a different instance size. The cost is atomicity across the two:
  admission is a separate step after the application commits (use an outbox in the application database, or make
  the submit key idempotent and retry it), and an activity that writes application rows makes that write idempotent
  itself, because `store.transaction()` can only commit rows in the workflow database.

Open each store, client and inspector on the database that holds `utils_workflow`, and run `migrate` there. The
`claim-cost` suite in `tests/workflows` measures what each claim costs that primary: statements, WAL bytes, sampled
lock waits, and the WAL of lease renewals and host heartbeats.

## Run on another PostgreSQL client

`database` may also be any [`@kaiju-ind/sql`](../../../sql/README.md) database instead of a Postgres.js pool, such as
`database(pool)` from `@kaiju-ind/sql/postgres/pg` for a node-postgres pool, or the Drizzle or Kysely binding. The
store, `begin`, the inspector and the maintenance calls run the same statements on it. Two things differ:

- Domain SQL receives an `Executor` rather than a native Postgres.js transaction, so run it with `sql.execute(tx, …)`.
  `postgres.begin(db, async (tx) => client.in(tx).submit(…))` still admits work in the caller's transaction.
- The port has no `LISTEN`, so workers poll at `serve({ pollIntervalMs })`. `notifications: true` throws.

```ts ignore
import pg from 'pg';
import { database } from '@kaiju-ind/sql/postgres/pg';

const db = database(new pg.Pool({ connectionString }));
await postgres.migrate({ database: db });
const store = postgres.open({ database: db, namespace: 'imports' });
await store.transaction(claim, write, async (tx, receipt) => {
	await sql.execute(tx, sql.insert(notes, { id, value }));
	return await receipt.save(value);
});
```

## Control and inspection

Schema revision 2 adds persisted admission pause/resume, a committed operational timeline, bounded terminal-family
pruning, and bounded root continuation. Start with [operations](../../../../docs/workflows/16-operations.md), then the
[inspector API](../../../../docs/postgres/03-inspection.md). `inspector({ database, namespace })` starts no background
work; each read is bounded and does not claim or renew a job. Run actual schema upgrades only after draining old
workers.

### Ask why a job is not running

Three inspector calls cover fair scheduling. They read one snapshot, take no lock and grant no execution authority:

```ts ignore
const operations = postgres.inspector({ database, namespace: 'crawl' });
await operations.partitions({ prefix: ['band:3', 'org:acme'] }); // weight, limits, rate, pass, vtime, ready, running
await operations.constraints(); // each configured key: limits, running attempts, next allowed start
await operations.explain(ref, jobId); // every reason the job waits, and the ready jobs before it at its leaf
```

```text
 explain(ref, job)
   state ready? ── due now? ── run paused? ── each node on its path, root first ── each key, sorted
      'state'       'not_due'    'run_paused'      'node': paused | concurrency | rate     'key': same causes
   no reason found -> eligible: it still waits for a free host slot and its fair turn ('ahead' jobs first)
```

`explain` returns **every** reason, not only the first, because clearing one limit can reveal the next. A rate reason
carries `retryAt`. New reason kinds may appear in later releases; readers should skip kinds they do not know.
`partitions` lists only nodes with a saved row, which a node gets when it was charged or configured. A node that
has its own jobs and child nodes also has an implicit child for its own jobs, so they compete as one sibling of its
children. That row has `own: true`, a path that ends with an empty segment, and a `label` for people:

```text
 path                          own    label                          ready + running
 [band:3, org:a]               false  band:3 / org:a                 every job at or below org:a
 [band:3, org:a, p:x]          false  band:3 / org:a / p:x           jobs of profile p:x
 [band:3, org:a, ""]           true   band:3 / org:a / (own jobs)    jobs submitted to org:a itself
```

`labelOf(path)` gives the same label for any path. Expose
`partitions` and `constraints` to namespace operators only; `explain` is bound to one run reference like `inspect`.

Inspection timestamps use four-digit UTC years and exactly three or six fractional digits. Temporal validates the
calendar and clock values while the schema retains the exact input text. Queue cursors can therefore preserve PostgreSQL
microseconds without a Date conversion. Ordinary Postgres.js reads still supply native Date values where the driver
promises millisecond precision; the adapter converts those values once when constructing its public record. It does not
reinterpret an arbitrary local-time string as a saved instant.

Worker polling, renewal cadence, recovery spacing, and scan-age readiness use monotonic host time. The first recovery
scan runs immediately, including immediately after host startup. PostgreSQL remains authoritative for persisted lease
expiry. A readiness `checkedAt` is a wall-time Temporal instant serialized with milliseconds, independent of those
elapsed scheduling decisions.

## Choose adjacent capabilities

Workflow owns the instruction and execution model; this adapter owns persisted jobs and receipts through a borrowed SQL
pool. Context State stores one snapshot, and Queue stores logical items without supplying an entire workflow engine.

The [package choice map](../../README.md#choose-an-entry-point) lists the other public entries and when to use them.

## Plan maintenance before applying it

`await migrationStatus({ database: sql })` reports the saved revision, this library's target revision, compatibility and
whether unexpired non-draining hosts exist. `await planMigrations({ database: sql })` adds a bounded authored install or
forward-upgrade step and `ready`. Both calls use read-only repeatable-read transactions and apply no DDL. A current
schema needs no transition. A future or malformed revision is incompatible; this library never proposes a downgrade. An
upgrade with live non-draining hosts reports `ready: false`.

The plan is an observation, not a maintenance lease. Drain workers and call `migrate({ database: sql })` explicitly;
that call obtains the migration advisory lock, repeats the revision/host checks and commits the complete migration
transaction atomically. Registration uses the same lock. Unrelated readers and older workers still require operational
draining. Concurrent external DDL can invalidate a read-only observation and cause a database error; refresh the plan
rather than treating an old `ready` result as authority. All calls borrow the application's pool and leave it open.

Schema revision 3 persists required placement, activity affinity, and compute generations. Revision 4 adds the fairness tree: a partition and priority on each run, a leaf on each job, and the `partitions` and `constraints` tables. Older jobs read as band 3 of the `default` partition. Revision 5 adds the `backlog` hint table. Revision 6 adds `capacity`, one row per unit of each limited key, and `demand` on jobs; the upgrade gives each attempt still running one unit of each limited key it names. Revision 7 adds `charged` on jobs and the `timings` table for the settle correction. Revision 8 adds `settings`, the sweep settings per namespace. Drain older workers before each explicit upgrade. The [placement guide](../../../../docs/workflows/17-placement.md) explains ancestor budgets, inherited child constraints, executor replacement, and the trusted registration boundary.

## Read further

Continue in the [numbered guide](https://github.com/okikio/utils/blob/main/docs/postgres/01-workflow.md) for
composition, ownership, and failure behavior.
