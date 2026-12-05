# @kaiju-ind/hash

## 0.2.3 — 2026-11-30

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.4, @kaiju-ind/schema@1.1.0, @kaiju-ind/streams@0.1.4, @kaiju-ind/worker@1.2.0

## 0.2.2 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.3, @kaiju-ind/schema@1.0.3, @kaiju-ind/streams@0.1.3, @kaiju-ind/worker@1.1.0

## 0.2.1 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/streams@0.1.2, @kaiju-ind/worker@1.0.2

## 0.2.0 — 2026-11-25

### Minor changes

- [b583fda](https://github.com/Kaiju-Ind/Utils/commit/b583fda61888cfd8dbdbbe02ff4807fe6854ab8a) Add `@kaiju-ind/hash/<family>/static` for hosts that allow only statically analyzable imports and refuse to compile WebAssembly at runtime, such as Cloudflare Workers. Import the family's `.wasm` file with your bundler (Wrangler and the Cloudflare Vite plugin turn it into a `WebAssembly.Module`) and pass it to `ready()`. The entry point has no `import()`, `import.meta`, `fetch`, embedded module or runtime compile, and refuses bytes and URLs. The default family paths stay dynamic and unchanged. They now look up `node:crypto` on first use instead of at import.
- [053cee3](https://github.com/Kaiju-Ind/Utils/commit/053cee310d7e7b24e9d5ea526462193dbf72f389) Add entry points that pin one hash backend with no fallback: `/packed` (the WebAssembly module embedded in the JavaScript), `/native` (`node:crypto`), `/portable` (pure JavaScript) and `/web` (Web Crypto, asynchronous), beside the existing `/wasm`. Export the raw modules as `@kaiju-ind/hash/wasm/<family>.wasm` for hosts and bundlers that import WebAssembly directly. Add KMAC128 and KMAC256 to the `sha3` family.
  
  The `fast` family loads a second build that uses the WebAssembly wide-arithmetic feature where the host has it (Bun, Firefox 155). rapidhash runs 5 to 7 times faster there, and short XXH3 inputs up to 2.6 times faster. Results are the same. The raw build is exported as `@kaiju-ind/hash/wasm/fast-wide.wasm`.
- [3b0be6e](https://github.com/Kaiju-Ind/Utils/commit/3b0be6ef01d8ade00b84fd2ccdb3851b8c320266) Add WebAssembly hash families built from maintained Rust crates, each with its own entry point: `sha2`, `sha3`, `blake`, `legacy`, `national`, `contest`, `fsb`, `mac`, `fast` and `checksum`. Together they cover every SHA-2 and SHA-3 variant, SHAKE, cSHAKE, TurboSHAKE, KangarooTwelve, BLAKE2 and BLAKE3 with keys and any BLAKE3 output length, MD2 to MD5, SHA-1 with collision detection, RIPEMD, Tiger, Streebog, GOST R 34.11-94, SM3, Kupyna, BelT, bash-hash, Ascon, Grøstl, JH, Skein, Shabal, Whirlpool, FSB, SipHash, HighwayHash, xxHash, rapidhash, SeaHash, FNV-1a, all 113 RevEng CRCs, Adler-32 and Fletcher-16. Each family exports `hash`, `create`, `ready` and `backend`. Calls are synchronous: they use `node:crypto` or `@noble/hashes` until the packed module has loaded, and `node:crypto` for SHA-1 and SHA-2 inputs of 512 bytes or more. Each family also has a `/wasm` entry point that loads nothing until `ready()`, accepts a module you loaded yourself and never falls back. `@kaiju-ind/hash/base64` and `@kaiju-ind/hash/hex` provide the strict encodings on their own, using the host's native codec where it has one.
  
  Breaking: `sha3.create`, `blake.create` and `checksum.create` now need an algorithm name. BLAKE names now carry the output size (`blake2b-512`, `blake2s-256`). `checksum.create` takes RevEng names (`CRC-32/ISO-HDLC`, `CRC-32/ISCSI`) and returns a byte hasher; `crc32` and `crc32c` still return numbers.
- [47d2c0f](https://github.com/Kaiju-Ind/Utils/commit/47d2c0fca0df98562d23169d00a67e5832ac1fec) CRC-32/ISO-HDLC runs on the host's built-in `zlib.crc32()` where it exists (Node.js 22.2 and later, Deno and Bun). It uses the CPU's carry-less multiply: 5 to 99 GB/s at 1 MiB, against about 2 GB/s for WebAssembly. The automatic entry uses it from 4 KiB in Deno and Node and from 512 B in Bun, where it beats the module, and for incremental states. A new `@kaiju-ind/hash/checksum/native` path runs it alone.
- [074033d](https://github.com/Kaiju-Ind/Utils/commit/074033d250385f96bacae5e62b2edac34d3b1670) Add `@kaiju-ind/hash/<family>/shared`: a pool of workers, built on `@kaiju-ind/worker/thread`, that hashes many inputs in parallel. `open(ctx, { workers })` starts the pool, and `many(ctx, name, inputs, options)` returns one digest per input, in order. A batch crosses to a worker as one buffer plus offsets, and inputs that are all views of one `SharedArrayBuffer` are not copied. `hash()` splits one BLAKE3 input of 1 MiB or more into subtrees across the workers and merges their chaining values, with the same digest as one pass.
  
  Short outputs (up to 64 bytes) from the family entry points are now views into a shared 8 KiB slab, as Node.js `Buffer` pools do. Deno allocates every typed array off the JavaScript heap, for about 800 ns; a 64-byte SHA-256 call there drops from 1.8 to 0.55 µs. Copy such an output with `slice()` before transferring its buffer. The pure JavaScript CRC-32 now uses slicing-by-8 and runs 50 to 80 times faster.

### Patch changes

- [d32be56](https://github.com/Kaiju-Ind/Utils/commit/d32be565cbb74a11796b971b144fcd8fe944d3e9) Use the host's built-in `node:crypto` SHA-2 in Deno, Node and Bun for the root, `digest` and `sync` paths, found at run time so browser bundles stay free of Node imports. Small async digests were 12 to 17 times slower than `node:crypto`, and sync digests about 10 times slower; both now run within 1.4 times of it. Browsers keep Web Crypto and Noble, and the Web Crypto path no longer makes a redundant copy of ordinary buffers. Results are unchanged.
- Updated dependencies: @kaiju-ind/context@1.0.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/streams@0.1.1, @kaiju-ind/worker@1.0.1

## 0.1.0 — 2026-11-08

### Minor changes

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Add asynchronous, synchronous and incremental digests, bounded stream hashing, HMAC signing and verification,
  strict digest encodings, secure random IDs and UUIDs. Keep optional SHA-3, BLAKE and checksum algorithms in focused
  subpaths. Stream callers choose cancellation and byte limits; checksums detect accidental corruption and do not
  authenticate data. Applications still own trusted expected digests and key lifetimes.

### Patch changes

- Updated dependencies: @kaiju-ind/streams@0.1.0

