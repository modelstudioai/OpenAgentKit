import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import { IsNull, Not } from "typeorm";
import { KitUsageLimitRequestsEntity } from "../../../entity/tables/kit-usage-limit-requests.entity.ts";
import { KitUsageLimitSessionsEntity } from "../../../entity/tables/kit-usage-limit-sessions.entity.ts";
import { KitUsageSegmentsEntity } from "../../../entity/tables/kit-usage-segments.entity.ts";
import type { ProviderGateway } from "../../../gateway/types.ts";
import type { StoreDatabase } from "../../../store/database.ts";
import type { UsageCalendar } from "../../../utils/usage-calendar.ts";
import type { UsageAccountingService, UsageLimitSession } from "./usage-accounting.ts";
import { type DurationSegment, UsageDurationEventsService } from "./usage-duration-events.ts";

type Receipt = Pick<
	KitUsageLimitRequestsEntity,
	| "request_key"
	| "created_at"
	| "duration_day"
	| "duration_provisional"
	| "duration_provisional_until"
	| "duration_measured"
	| "duration_incomplete"
>;

interface Reading {
	seconds?: number;
	running?: boolean;
	waiting?: boolean;
	force?: boolean;
	deleted?: boolean;
	event?: SessionEvent;
}

interface Changes {
	days: Map<string, number>;
	receipts: Receipt[];
	segments: KitUsageSegmentsEntity[];
	expected: number | null;
	pending: boolean;
	until: string | null;
}

const ms = (seconds: number) => Math.round(seconds * 1000);

function add(days: Map<string, number>, day: string, deltaMs: number) {
	days.set(day, (days.get(day) ?? 0) + deltaMs);
}

/** 请求按受理时间倒序。归属只用于抵扣暂记，正式时长按运行段本身分日。 */
function owner(requests: Receipt[], startMs: number) {
	let left = 0;
	let right = requests.length;
	while (left < right) {
		const mid = Math.floor((left + right) / 2);
		if (Date.parse(requests[mid]!.created_at) > startMs) left = mid + 1;
		else right = mid;
	}
	if (requests[left + 1]?.created_at === requests[left]?.created_at) return;
	return requests[left];
}

/** 时长有独立的历史进度。远端读取和只读试算不写账；提交时校验同一会话的账本版本。 */
export class UsageDurationService {
	private readonly events: UsageDurationEventsService;
	constructor(
		private readonly db: StoreDatabase,
		private readonly accounting: UsageAccountingService,
		gateway: ProviderGateway,
		timeoutMs: number,
	) {
		this.events = new UsageDurationEventsService(gateway, timeoutMs);
	}

	private receipts(sessionId: string) {
		return this.db.read((manager) =>
			manager.find(KitUsageLimitRequestsEntity, {
				select: {
					request_key: true,
					created_at: true,
					duration_day: true,
					duration_provisional: true,
					duration_provisional_until: true,
					duration_measured: true,
					duration_incomplete: true,
				},
				where: { session_id: sessionId, duration_day: Not(IsNull()) },
				order: { created_at: "DESC", request_key: "DESC" },
			}),
		);
	}

	private async read(row: UsageLimitSession, requests: Receipt[], until: string, reading: Reading) {
		if (reading.event) {
			const segment = this.events.parse(row.session_id, reading.event);
			return { segments: segment ? [segment] : [], missing: [], complete: false, waiting: undefined };
		}
		const origin = row.duration_from!;
		// 未核平的受理记录可能早于重叠窗口，不能只从上次读到的最后一页恢复。
		const last = row.duration_synced_until;
		let start = last ? new Date(Date.parse(last) - 300_000).toISOString() : origin;
		for (const r of requests) {
			if ((r.duration_incomplete || r.duration_provisional || !r.duration_measured) && r.created_at < start)
				start = r.created_at;
		}
		if (
			!row.duration_pending &&
			reading.seconds !== undefined &&
			row.duration_expected !== null &&
			ms(reading.seconds) > ms(row.duration_expected)
		)
			start = origin;
		try {
			const result = await this.events.read(row.session_id, start < origin ? origin : start, until);
			return { ...result, complete: true };
		} catch {
			// 历史读取失败不能挡住有效差值，也不能向前推进补采进度。
			return { segments: [], missing: [], complete: false, waiting: undefined };
		}
	}

	private async known(sessionId: string, segments: DurationSegment[]) {
		if (!segments.length) return [];
		const from = new Date(segments[0]!.startMs).toISOString();
		const until = new Date(segments[segments.length - 1]!.endMs).toISOString();
		return this.db.read((manager) =>
			manager
				.createQueryBuilder(KitUsageSegmentsEntity, "d")
				.where("d.session_id = :sessionId AND d.start_at <= :until AND d.end_at >= :from", { sessionId, from, until })
				.orderBy("d.start_at", "ASC")
				.getMany(),
		);
	}

	private record(row: UsageLimitSession, changes: Changes, request: Receipt, segment: DurationSegment) {
		const start = new Date(segment.startMs).toISOString();
		const end = new Date(segment.endMs).toISOString();
		changes.segments.push({
			hash: segment.key,
			session_id: row.session_id,
			request_key: request.request_key,
			start_at: start,
			end_at: end,
			runtime_ms: segment.runtimeMs,
		});
		for (const [day, value] of this.events.split(segment)) add(changes.days, day, value);
		request.duration_measured = 1;
		request.duration_incomplete = 0;
		// 审批恢复后的新段不能抵扣恢复前的暂记。只替换同一请求且已被快照覆盖的部分。
		const replace =
			request.duration_provisional_until && end <= request.duration_provisional_until
				? Math.min(ms(request.duration_provisional), segment.runtimeMs)
				: 0;
		if (replace) {
			request.duration_provisional = (ms(request.duration_provisional) - replace) / 1000;
			if (!request.duration_provisional) request.duration_provisional_until = null;
			add(changes.days, request.duration_day!, -replace);
		}
		if (changes.expected !== null && (!row.duration_base_at || start >= row.duration_base_at))
			changes.expected = (ms(changes.expected) + segment.runtimeMs - replace) / 1000;
	}

	private async applySegments(
		row: UsageLimitSession,
		requests: Receipt[],
		changes: Changes,
		segments: DurationSegment[],
	) {
		const saved = await this.known(row.session_id, segments);
		const keys = new Set(saved.map((r) => r.hash));
		let conflict = false;
		let index = 0;
		for (const segment of segments) {
			if (keys.has(segment.key)) continue;
			const receipt = owner(requests, segment.startMs);
			while (index < saved.length && Date.parse(saved[index]!.end_at) <= segment.startMs) index++;
			const other = saved[index];
			if (!receipt || (other && Date.parse(other.start_at) < segment.endMs)) {
				conflict = true;
				continue;
			}
			this.record(row, changes, receipt, segment);
		}
		return conflict;
	}

	// 读完当前历史页时，仍可能有整条事件尚未到达。只撤销同次请求可由秒级取整解释的尾差。
	private releaseRoundingRemainder(
		requests: Receipt[],
		changes: Changes,
		segments: DurationSegment[],
		unresolved: Set<Receipt | undefined>,
	) {
		const coveredMs = new Map<Receipt, number>();
		for (const segment of segments) {
			const r = owner(requests, segment.startMs);
			if (!r?.duration_provisional_until || unresolved.has(r)) continue;
			if (segment.endMs > Date.parse(r.duration_provisional_until)) continue;
			coveredMs.set(r, (coveredMs.get(r) ?? 0) + segment.runtimeMs);
		}
		for (const [r, measured] of coveredMs) {
			const remainder = ms(r.duration_provisional);
			// 有效的零时长段也能更正暂记的 1 秒。其余差额保留暂记，继续从原请求补采。
			const rounded = measured === 0 ? 1000 : Math.ceil(measured / 1000) * 1000;
			if (measured + remainder !== rounded) continue;
			add(changes.days, r.duration_day!, -remainder);
			r.duration_provisional = 0;
			r.duration_provisional_until = null;
		}
	}

	private resolveHistory(
		requests: Receipt[],
		changes: Changes,
		history: Awaited<ReturnType<UsageDurationService["read"]>>,
		reading: Reading,
	) {
		const current = requests[0]!;
		const unresolved = new Set(history.missing.map((end) => owner(requests, end)));
		for (const r of unresolved) {
			if (r && !r.duration_provisional) r.duration_incomplete = 1;
		}
		if (history.complete) this.releaseRoundingRemainder(requests, changes, history.segments, unresolved);
		// 同一批次仍在等待其他审批，已经批准的这一项并未启动新运行段。
		const batch = history.waiting;
		if (reading.waiting && batch && reading.seconds === changes.expected) {
			const prefix = `approval:${batch.batch}:`;
			if (current.request_key.startsWith(prefix) && !batch.pending.includes(current.request_key.slice(prefix.length))) {
				current.duration_measured = 1;
				current.duration_incomplete = 0;
			}
		}
		return unresolved.has(current);
	}

	private reconcile(
		row: UsageLimitSession,
		requests: Receipt[],
		changes: Changes,
		reading: Reading,
		missingCurrent: boolean,
		at: Date,
	) {
		const current = requests[0]!;
		const amount = reading.seconds;
		const expected = changes.expected;
		if (amount === undefined || expected === null) {
			// 缺基线时首次读数只用于以后请求。仍可用正式事件结算该段。
			changes.pending ||= amount === undefined;
			if (!reading.running && !current.duration_measured && !current.duration_provisional)
				current.duration_incomplete = 1;
			return;
		}
		const delta = ms(amount) - ms(expected);
		// 已有完整的运行段时，累计读数只用于核对。取整差异、负差值均不生成额外时长。
		if (reading.running || (current.duration_measured && !missingCurrent)) {
			changes.pending ||= delta !== 0;
			return;
		}
		const ambiguous =
			requests[1]?.created_at === current.created_at ||
			requests.some(
				(r) => r !== current && !!r.duration_incomplete && r.created_at >= (row.duration_base_at ?? row.duration_from!),
			);
		if (ambiguous || delta <= 0) {
			if (!current.duration_provisional) current.duration_incomplete = 1;
			changes.pending ||= delta !== 0;
			return;
		}
		add(changes.days, current.duration_day!, delta);
		current.duration_provisional = (ms(current.duration_provisional) + delta) / 1000;
		current.duration_provisional_until = at.toISOString();
		changes.expected = amount;
		current.duration_incomplete = 0;
	}

	private collectChanges(requests: Receipt[], before: Receipt[], changes: Changes) {
		for (const [i, r] of requests.entries()) {
			const old = before[i]!;
			if (r.duration_incomplete || r.duration_provisional) changes.pending = true;
			if (
				old.duration_provisional !== r.duration_provisional ||
				old.duration_measured !== r.duration_measured ||
				old.duration_incomplete !== r.duration_incomplete ||
				old.duration_provisional_until !== r.duration_provisional_until
			)
				changes.receipts.push(r);
		}
	}

	async prepare(row: UsageLimitSession, calendar: UsageCalendar, reading: Reading): Promise<Changes | undefined> {
		if (!row.duration_from || reading.deleted) return;
		if (!reading.event && !reading.force && !row.duration_pending && reading.seconds === row.active_seconds) return;
		const requests = await this.receipts(row.session_id);
		const current = requests[0];
		if (!current) return;
		const before = requests.map((r) => ({ ...r }));
		const until = new Date(calendar.at.getTime() + 1).toISOString();
		const history = await this.read(row, requests, until, reading);
		const changes: Changes = {
			days: new Map(),
			segments: [],
			receipts: [],
			expected: row.duration_expected,
			pending: !history.complete || !!reading.running,
			until: history.complete ? until : row.duration_synced_until,
		};
		const segments = history.segments.filter(
			(s) => s.startMs >= Date.parse(row.duration_from!) && s.endMs <= calendar.at.getTime(),
		);
		if (await this.applySegments(row, requests, changes, segments)) {
			current.duration_incomplete = 1;
			changes.until = row.duration_synced_until;
		} else if (!reading.event) {
			const missing = this.resolveHistory(requests, changes, { ...history, segments }, reading);
			this.reconcile(row, requests, changes, reading, missing, calendar.at);
		}
		this.collectChanges(requests, before, changes);
		return changes;
	}

	/** 与成员及共享模板分日账共用调用方的事务。 */
	async persist(row: UsageLimitSession, changes: Changes | undefined) {
		if (!changes) return;
		const changed = changes.receipts.length > 0 || changes.segments.length > 0;
		const result = await this.db.write((manager) =>
			manager.update(
				KitUsageLimitSessionsEntity,
				{ session_id: row.session_id, duration_revision: row.duration_revision },
				{
					duration_pending: Number(changes.pending),
					duration_synced_until: changes.until,
					duration_expected: changes.expected,
					duration_revision: row.duration_revision + Number(changed),
				},
			),
		);
		if (result.affected !== 1) throw new KitError("conflict", "执行时长已更新，请重试", { retryable: true });
		for (const r of changes.receipts) {
			await this.db.write((manager) =>
				manager.update(
					KitUsageLimitRequestsEntity,
					{ session_id: row.session_id, request_key: r.request_key },
					{
						duration_provisional: r.duration_provisional,
						duration_provisional_until: r.duration_provisional_until,
						duration_measured: r.duration_measured,
						duration_incomplete: r.duration_incomplete,
					},
				),
			);
		}
		for (const segment of changes.segments)
			await this.db.write((manager) => manager.insert(KitUsageSegmentsEntity, segment));
		if (changes.days.size) {
			const entry = await this.accounting.catalogEntryOf(row.session_id);
			for (const [day, value] of changes.days) await this.accounting.postUsage(row, entry, day, 0, value / 1000);
		}
	}
}
