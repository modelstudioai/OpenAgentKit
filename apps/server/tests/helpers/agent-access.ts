import { AgentAccessService } from "../../src/service/shared/agent-access.ts";
import { CatalogService } from "../../src/service/shared/catalog.ts";
import { SessionIndexService } from "../../src/service/shared/session/session-index.ts";
import type { StoreDatabase } from "../../src/store/database.ts";

/** 保留存量用例的准备期数据合同，强制鉴权单独通过员工端接口验收。 */
export function createCatalogFixture(db: StoreDatabase) {
	return new CatalogService(db, new AgentAccessService(db, { agentAccessMode: "prepare" }));
}

export function createSessionIndexFixture(db: StoreDatabase) {
	return new SessionIndexService(db, new AgentAccessService(db, { agentAccessMode: "prepare" }));
}
