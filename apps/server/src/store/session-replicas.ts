/** 会话行上与消息副本同步相关的字段。 */
export interface SessionReplica {
	status: string | null;
	lastEventAt: string | null;
	idleEpoch: string | null;
	messagesSyncedEpoch: string | null;
	messagesSyncedEventId: string | null;
}
