# `@kaiju-ind/worker/process`

A child process is a separate program started by your application. It does not share your JavaScript objects. Input and
output cross streams: stdin carries bytes into the child, stdout carries its replies, and stderr carries diagnostics.
This module can own an ordinary command or use an explicit framed protocol for typed calls. A frame marks where one
message ends, because a stream read can contain part of a message or several messages together.

A media application may need to call an installed converter, or a command-line tool may need another executable's
output. `@kaiju-ind/worker/process` starts that separate program, gathers output within a limit, and owns its shutdown. You
get one place to await the child's exit and output collection instead of coordinating several listeners yourself.

A **subprocess** is a separate operating-system program. An **adapter** is the small runtime-specific implementation
that starts it in Deno or Node. The generic package keeps the caller's lifecycle contract the same across those hosts.

```text
Caller + Context -> chosen adapter -> child program
                                       |
                      stdout bytes <---+---> exit status
                            |                   |
                      enforce byte limit        |
                            +--------- join ----+
                                       |
                                exec() returns
```

Read the two output branches together: observing exit alone is not the complete captured-output result. Cancellation
requests shutdown through the adapter. Descendant handling depends on the selected ownership mode and platform; this is
not a promise to reap arbitrary grandchildren.

## Capture a short command's output

This example uses the Deno adapter and needs subprocess permission. Use the Node adapter with node:process.execPath on a
Node host.

After the [checkout setup](../../../README.md#work-on-the-repository), run `mise run prepare` from the root.
Save the next complete TypeScript block as
`example.ts` at that root, then run `mise exec -- deno run --allow-run example.ts`.

```ts runnable
import * as context from '@kaiju-ind/context';
import * as process from '@kaiju-ind/worker/process';
import * as deno from '@kaiju-ind/runtime/deno/process';
await using ctx = context.create({ id: 'tool-output' });
// Bound captured output before starting the child. The returned exit includes the collected stdout bytes.
const exit = await process.exec(ctx, deno.create(), {
	command: Deno.execPath(),
	arguments: ['eval', 'console.log("ready")'],
	stdout: { type: 'capture', maximumBytes: 1024 },
	stderr: { type: 'discard' },
});
console.log(new TextDecoder().decode(exit.stdout).trim());
```

Expected output:

```text output
ready
```

`exec()` returns `Promise<ProcessExitType>` after the child and output capture settle. Its `stdout` is a captured
`Uint8Array`; the final string is `ready`. The operation owns and closes its child handle. Bounded capture failure
rejects, and the context signal requests termination according to the selected adapter and ownership mode.

## Follow captured bytes through child shutdown

The demo launches the current Deno executable with an instruction to print `ready`. It captures at most 1,024 stdout
bytes, discards stderr, waits for the child's lifecycle, and decodes those bytes to text. The final line is `ready`. Try
changing the child's printed text to see that it is subprocess output, not a value returned by an in-process function.
Deno needs permission to launch the subprocess; the utility does not grant that permission.

The adapter answers "how do I spawn on this host?". The utility answers "who waits for exit, collects bytes, and stops
the child?". A Context supplies the operation's cancellation signal and cleanup lifetime. Importing the generic package
does not select a runtime or launch a program; the call to `exec()` does.

| Contract                                    | Meaning in this example                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `StartOptionsType.command` and `arguments`  | Executable plus ordered argument strings, not a shell command expression.                        |
| `stdout: { type: 'capture', maximumBytes }` | Retain at most the byte limit in memory; reject if it is exceeded.                               |
| `ProcessExitType`                           | `{ code: number, success: boolean, signal?: string, stdout?: Uint8Array, stderr?: Uint8Array }`. |
| `exec()`                                    | Return `Promise<ProcessExitType>` after owned process and output work settle.                    |
| `start()`                                   | Return `Promise<Process>` with `wait()`, `stop()`, and optional live streams.                    |

Internally, the generic owner resolves the stdio and shutdown settings, starts the adapter, and collects captured
streams while the child runs. It joins output collection with exit status before returning. An exit code describes the
child's result; capture failures describe an incomplete result. This distinction prevents an exited child from being
mistaken for a fully collected output. See the [public source contracts](./mod.ts) for the adapter and shutdown shapes.

## Handle a nonzero exit as ordinary result data

A converter can report a bad input through its exit code. Here a tiny Deno child prints a diagnostic and exits with
code 7. `exec()` resolves with that status; the caller chooses whether it is an expected outcome or an error.

```ts runnable=exit-status.ts
import * as context from '@kaiju-ind/context';
import * as process from '@kaiju-ind/worker/process';
import * as deno from '@kaiju-ind/runtime/deno/process';
await using owner = context.create({ id: 'converter-check' });
const exit = await process.exec(owner, deno.create(), {
	command: Deno.execPath(),
	arguments: ['eval', 'console.error("Unsupported input"); Deno.exit(7);'],
	stdout: { type: 'discard' },
	stderr: { type: 'capture', maximumBytes: 1024 },
});
console.log(exit.success, exit.code);
console.log(new TextDecoder().decode(exit.stderr).trim());
```

```text output
false 7
Unsupported input
```

This requires Deno subprocess permission. On Node, choose `@kaiju-ind/runtime/node/process`, `node:process.execPath`, and
Node's arguments for the child program. Executable trust and runtime permissions remain application decisions.

- **Convert an uploaded picture:** give the command a [Context](../../context/README.md), bound its output, and use
  [Dispose](../../dispose/README.md) for application-owned temporary files. The application still decides which
  executable and arguments are trusted.
- **Consume a long-running tool's records:** stream its output through [Streams](../../streams/README.md) line framing
  rather than capturing everything. Use [Telemetry](../../telemetry/README.md) to report progress; process exit and
  joined output remain the terminal evidence.

## Choose capture, streaming, or a process protocol

Capture bounded output for short commands, stream it for long commands, and use the process channel for correlated
activity protocols. Select the Node adapter for Node hosts. Direct-child ownership and POSIX process-group ownership
have different guarantees; an exited leader can leave descendants alive. wait() owns output failures while disposal
joins termination without repeating a handled capture failure. Callers still own executable trust and runtime
permissions.

## Wait for descendants after the leader exits

An exited leader can leave descendants alive. With `tree: 'posix-process-group'`, `joinTree(timeoutMs)` waits for the
leader and then for every group member, without signalling any of them. It returns `true` when the group is empty in
time, and `false` when a descendant outlives the timeout. The caller then decides what that means: a build step can
fail and call `stop()`, which signals the whole group. A direct child has no group to probe, so `joinTree` rejects with
`UnsupportedTreeModeError`, as it does for an adapter without a group probe. The Deno adapter probes a group only with
`groupHost: 'system-kill'`; the Node adapter always can.

```ts runnable=join.ts
import * as context from '@kaiju-ind/context';
import * as process from '@kaiju-ind/worker/process';
import * as deno from '@kaiju-ind/runtime/deno/process';
await using ctx = context.create({ id: 'build-step' });
// The leader exits at once; the helper it starts in the background exits 100 ms later.
// The system group host probes the group with /bin/kill: `--allow-run=sh,/bin/kill --allow-env=NODE_V8_COVERAGE`.
await using child = await process.start(ctx, deno.create({ groupHost: 'system-kill' }), {
	command: 'sh',
	arguments: ['-c', 'sleep 0.1 & exit 0'],
	tree: 'posix-process-group',
	stdout: { type: 'discard' },
	stderr: { type: 'discard' },
});
await child.wait();
if (!(await child.joinTree(5_000))) throw new Error('A build helper outlived its parent.');
console.log('joined');
```

```text output
joined
```

## Stop descendants that start their own process group

A process group holds only processes that stay in it. Some programs leave on purpose: Playwright starts each browser
as the leader of a new process group, so `posix-process-group` signals the worker but misses the browser and its
renderers. Their parent IDs still lead back to the child, so `tree: 'posix-descendants'` finds them by walking parent
IDs instead.

```text
 child (tree root) ──► browser (its own group) ──► renderer, renderer, gpu
       ▲                     ▲                           ▲
       └─ signalled last     └───── found by parent ID, signalled deepest first
```

How it works, and why it is careful about it:

1. While the child lives, the adapter scans the process table every `refreshMs` (default 250 ms) and records each
   descendant with its **start identity**. A process ID alone can be reused by an unrelated process later; an ID
   with a different start identity is never signalled.
2. A descendant is found only while its parent lives. When a parent exits, the kernel moves its children to another
   parent, and the walk no longer reaches them. Recorded descendants stay tracked after that.
3. `stop()` scans once more, signals every live recorded descendant deepest first, then the child. `joinTree()` and
   the stop deadlines wait until the child has exited and no recorded descendant is alive. A zombie counts as gone.

```ts
import * as context from '@kaiju-ind/context';
import * as process from '@kaiju-ind/worker/process';
import * as deno from '@kaiju-ind/runtime/deno/process';
await using ctx = context.create({ id: 'browser-worker' });
await using worker = await process.start(ctx, deno.create({ groupHost: 'system-kill' }), {
	command: 'deno',
	arguments: ['run', '-A', 'worker.ts'],
	tree: 'posix-descendants',
	shutdown: { graceMs: 2_000, forceMs: 2_000 },
});
```

Use it when descendants may leave the child's group and the host is Linux or macOS. Prefer `posix-process-group` when
every descendant stays in the group: it signals the whole group in one call, with no scanning.

Limits:

- A descendant that starts and loses its parent within one refresh interval is never seen. Lower `refreshMs` for
  short-lived intermediate processes.
- On macOS the start identity has one-second precision.
- Under Deno, reading `/proc/<pid>` needs `--allow-all`, so with narrower permissions the adapter reads the table with
  `ps` (`--allow-run=ps`). Signalling a process that is not the direct child needs unrestricted `--allow-run`, or
  `groupHost: 'system-kill'` with `--allow-run=/bin/kill`. Node needs no extra permission.
- Windows has no adapter for this mode; `start()` rejects with `UnsupportedTreeModeError`.

## Framed requests and cancellation

The channel shares its request contracts and cleanup receipts with the thread adapter. A cancelled request stays
reserved until remote validation, encoding, handling and cleanup finish. `cancelMs` bounds that wait; if the child
cannot acknowledge release, the channel asks its Process owner to stop the child and waits for that owner before
settling requests. Ordinary protocol close leaves process lifetime authority with the Process owner.

Each JSON line has an explicit byte limit and must be valid UTF-8. Invalid byte sequences reject instead of becoming
replacement characters in an otherwise valid application string. Protocol contracts use native schemas for unchanged
representations or explicit codecs when application and serialized values differ.

## Choose adjacent capabilities

Runtime supplies native spawning. The application owns command selection and permission; a subprocess is not a durable
workflow.

The [package choice map](../README.md#choose-an-entry-point) lists the other public entries and when to use them.

## Read further

The [numbered guide](https://github.com/okikio/utils/blob/main/docs/process.md) explains the model, manual alternatives,
and composition.

Activity providers built on this process transport can select one child inside
a pool. The provider owns portable identity and retirement; process and channel
lifetimes still own native close. See [Physical hosts](../../../docs/workflows/19-hosts.md).
