/** Bun's module Worker API uses the standard shared transport and explicit per-realm setup. @module */
export { open, protocol, reply, serve } from '@kaiju-ind/worker/thread';
export type {
	WorkerHandle,
	WorkerOpenOptions,
	WorkerProtocol,
	WorkerServeOptions,
	WorkerServer,
} from '@kaiju-ind/worker/thread';
