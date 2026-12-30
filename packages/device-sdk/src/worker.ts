// 纯 Node SDK。启动、登录及执行器选择由宿主负责，导入此入口不会加载 CLI 或启动子进程。

export { connectDeviceApplication } from "./device/application.js";
export { assertWorkerSettled } from "./device/journal.js";
export type { DeviceAgent, DeviceAssignment, DeviceResult, DeviceScope, Driver } from "./device/protocol.js";
export { WorkerError } from "./device/protocol.js";
export {
	createDeviceWorker,
	type DeviceWorkerOptions,
	type WorkerApplication,
	type WorkerEvent,
	type WorkerPhase,
} from "./device/worker.js";
