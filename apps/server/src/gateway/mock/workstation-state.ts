import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** 演示 Provider 自己的运行数据，独立于 Kit 的 SQLite 索引。 */
export class WorkstationMockState<Snapshot> {
	constructor(private readonly path: string) {}

	read(): Snapshot | undefined {
		try {
			return JSON.parse(readFileSync(this.path, "utf8")) as Snapshot;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		}
	}

	write(snapshot: Snapshot) {
		const temporary = `${this.path}.${process.pid}.tmp`;
		writeFileSync(temporary, JSON.stringify(snapshot), { mode: 0o600 });
		renameSync(temporary, this.path);
	}
}
