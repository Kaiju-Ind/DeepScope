/** Browser module Workers use the standard shared transport; no Node or Deno host code is imported. @module */
export { open, protocol, reply, serve } from '@kaiju-ind/worker/thread';
export type {
	WorkerHandle,
	WorkerOpenOptions,
	WorkerProtocol,
	WorkerServeOptions,
	WorkerServer,
} from '@kaiju-ind/worker/thread';
