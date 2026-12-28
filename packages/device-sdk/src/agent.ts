/** 具体执行器由宿主注册。名称仅约束跨端 ID 格式，不作为授权凭据。 */
export type DeviceAgent = string;

export function isDeviceAgent(value: unknown): value is DeviceAgent {
	return typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(value);
}
