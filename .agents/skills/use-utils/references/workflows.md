# DeepScope scheduler and storage

Start at the extension’s [scheduler](../../../../apps/extension/src/lib/scheduler/).
Its browser database owns durable claim tokens and recovery. The caller keeps
document and tab identity and prevents an old claim from settling replacement
work. Private work stays in memory. Confirm those boundaries in the active
[scheduler tests](../../../../apps/extension/src/tests/scheduler/).

Use the [pinned complete packages](../../../../utils/README.md) to inspect
generic facilities before adding a new dependency. The historical IndexedDB
and labeled queue prototypes are preserved in [the pre-retirement tree](https://github.com/Kaiju-Ind/DeepScope/tree/387ac8ff4686cc779847c65851f342a1a3eac707).
