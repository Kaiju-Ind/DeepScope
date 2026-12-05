# Adopt a Kaiju Utils package

DeepScope builds from repository sources without private registry credentials.
The [utility guide](../../../../utils/README.md) maps extension imports to complete
package directories and contains the procedure for updating a copy.

1. Locate the consumer, check the export map and choose the narrowest public subpath.
2. Declare the local workspace alias in the manifest of the consumer that imports it.
3. Verify the chosen browser context can load that export. The native Temporal
   adapter and the Safari fallback are separate build paths.
4. Preserve the extension’s cancellation, persistence and wire contracts. Verify
   the caller’s main and failure paths, and rebuild the Firefox source archive.

Keep browser rules, tab fairness and data ownership in the extension. If an
upstream package lacks a generic capability, record the gap and propose it upstream.
