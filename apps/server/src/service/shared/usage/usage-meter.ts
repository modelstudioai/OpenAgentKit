import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import { In } from "typeorm";
import { KitUsageChargesEntity } from "../../../entity/tables/kit-usage-charges.entity.ts";
import { KitUsageLimitSessionsEntity } from "../../../entity/tables/kit-usage-limit-sessions.entity.ts";
import type { ProviderGateway } from "../../../gateway/types.ts";
import type { StoreDatabase } from "../../../store/database.ts";
import { beijingDay, type UsageCalendar } from "../../../utils/usage-calendar.ts";
import type { UsageAccountingService, UsageLimitSession, UsageObservation } from "./usage-accounting.ts";
import { UsageDurationService } from "./usage-duration.ts";
import { type UsageCharge, UsageEventsService } from "./usage-events.ts";

const overlapMs = 5 * 60 * 1000;

interface SyncWindow {
	from: string;
	until: string | null;
	verifiedTotal: boolean;
	charges: UsageCharge[];
	failed: boolean;
}

type Projection = {
	available: { tokens: boolean; active_seconds: boolean };
	tokenDelta: number;
	secondsDelta: number;
	dayTokens: number;
	daySeconds: number;
};

function assertSame(previous: KitUsageChargesEntity, charge: UsageCharge) {
	if (previous.day !== charge.day || previous.input_tokens !== charge.input || previous.output_tokens !== charge.output)
		throw new KitError("conflict", "模型调用的用量记录冲突", { retryable: true });
}

function expected(row: UsageLimitSession, added: UsageCharge[]) {
	// 旧会话首次切换时，实时事件和历史补采都从最后的旧累计值起算。已入账的事件已包含在预期值中。
	let input = row.expected_input ?? (row.events_from ? null : row.input_tokens);
	let output = row.expected_output ?? (row.events_from ? null : row.output_tokens);
	for (const charge of added) {
		if (input !== null) input += charge.input;
		if (output !== null) output += charge.output;
	}
	return { input, output };
}

function matches(values: UsageObservation, totals: ReturnType<typeof expected>) {
	return values.input_tokens === totals.input && values.output_tokens === totals.output;
}

function hasUnexplainedIncrease(values: UsageObservation, totals: ReturnType<typeof expected>) {
	return (
		totals.input !== null &&
		totals.output !== null &&
		values.input_tokens !== undefined &&
		values.output_tokens !== undefined &&
		values.input_tokens >= totals.input &&
		values.output_tokens >= totals.output &&
		!matches(values, totals)
	);
}

function lastKnown(row: UsageLimitSession, values: UsageObservation) {
	const valid = (previous: number | null, value?: number) =>
		previous !== null && (value === undefined || value < previous) ? previous : value;
	return {
		input_tokens: valid(row.input_tokens, values.input_tokens),
		output_tokens: valid(row.output_tokens, values.output_tokens),
		active_seconds: valid(row.active_seconds, values.active_seconds),
	};
}

function countersChanged(row: UsageLimitSession, values: UsageObservation) {
	return (
		(values.input_tokens !== undefined && values.input_tokens !== row.input_tokens) ||
		(values.output_tokens !== undefined && values.output_tokens !== row.output_tokens)
	);
}

function completeTotal(values: UsageObservation, charges: UsageCharge[]) {
	// 首轮缺少发送前累计读数时，只有完整历史能独立证明累计值。已通过实时流入账的事件也须参与核对。
	const total = { input: 0, output: 0 };
	for (const item of charges) {
		total.input += item.input;
		total.output += item.output;
	}
	return matches(values, total);
}

function snapshotFields(
	values: UsageObservation,
	available: Projection["available"],
	at: Date | undefined,
): Partial<KitUsageLimitSessionsEntity> {
	const fields: Partial<KitUsageLimitSessionsEntity> = {};
	const measured = available.tokens && values.input_tokens !== undefined && values.output_tokens !== undefined;
	if (measured) {
		fields.input_tokens = values.input_tokens;
		fields.output_tokens = values.output_tokens;
	}
	if (available.active_seconds && values.active_seconds !== undefined) {
		fields.active_seconds = values.active_seconds;
		if (measured && at) fields.captured_at = at.toISOString();
	}
	return fields;
}

function progressFields(
	row: UsageLimitSession,
	window: SyncWindow,
	totals: ReturnType<typeof expected>,
	known: boolean,
	running: boolean,
	legacyGap: boolean,
): Partial<KitUsageLimitSessionsEntity> {
	if (!row.admission_month) return {};
	const fields: Partial<KitUsageLimitSessionsEntity> = {
		expected_input: totals.input,
		expected_output: totals.output,
		legacy_gap: row.legacy_gap || Number(legacyGap),
	};
	if (known) {
		fields.events_from = window.from;
		fields.synced_until = window.until;
		fields.sync_pending = Number(running);
		fields.gap_from = null;
		fields.gap_until = null;
	}
	return fields;
}

/** 新口径唯一的 Token 写入路径。网络补采在事务外，同一成员的提交由上层串行化。 */
export class UsageMeterService {
	private readonly events: UsageEventsService;
	private readonly duration: UsageDurationService;
	constructor(
		private readonly db: StoreDatabase,
		private readonly accounting: UsageAccountingService,
		gateway: ProviderGateway,
		timeoutMs: number,
	) {
		this.events = new UsageEventsService(gateway, timeoutMs);
		this.duration = new UsageDurationService(db, accounting, gateway, timeoutMs);
	}

	private async unseen(charges: UsageCharge[]) {
		const added: UsageCharge[] = [];
		for (let start = 0; start < charges.length; start += 300) {
			const page = charges.slice(start, start + 300);
			const seen = await this.db.read((manager) =>
				manager.findBy(KitUsageChargesEntity, { hash: In(page.map((c) => c.key)) }),
			);
			const known = new Map(seen.map((c) => [c.hash, c]));
			for (const item of page) {
				const old = known.get(item.key);
				if (old) assertSame(old, item);
				else added.push(item);
			}
		}
		return added;
	}

	private async persist(row: UsageLimitSession, charges: UsageCharge[], seconds: number, calendar: UsageCalendar) {
		const entry = await this.accounting.catalogEntryOf(row.session_id);
		const days = new Map<string, number>();
		const added: UsageCharge[] = [];
		for (const item of charges) {
			const inserted = await this.db.insertEntityIfAbsent(
				KitUsageChargesEntity,
				{
					hash: item.key,
					session_id: row.session_id,
					member_id: row.member_id,
					catalog_entry_id: entry,
					day: item.day,
					input_tokens: item.input,
					output_tokens: item.output,
				},
				["hash"],
			);
			if (!inserted) {
				assertSame(
					await this.db.read((manager) => manager.findOneByOrFail(KitUsageChargesEntity, { hash: item.key })),
					item,
				);
				continue;
			}
			added.push(item);
			days.set(item.day, (days.get(item.day) ?? 0) + item.input + item.output);
		}
		// 切换前受理的时长没有可靠的日归属，不能补进切换日。
		const day = row.admission_day;
		if (seconds && day && day >= calendar.cutoverDay && !days.has(day)) days.set(day, 0);
		for (const [key, tokens] of days) {
			await this.accounting.postUsage(row, entry, key, tokens, key === day ? seconds : 0);
		}
		return expected(row, added);
	}

	private update(row: UsageLimitSession, values: Partial<KitUsageLimitSessionsEntity>) {
		return this.db.write((manager) =>
			manager.update(KitUsageLimitSessionsEntity, { session_id: row.session_id }, values),
		);
	}

	/** 时长流和详情失败后的历史补采均不推进 Token 游标。 */
	async durationOnly(row: UsageLimitSession, calendar: UsageCalendar, event?: SessionEvent) {
		if (!row.duration_from) return;
		const changes = await this.duration.prepare(row, calendar, { force: true, event });
		await this.db.transaction(() => this.duration.persist(row, changes));
	}

	async live(row: UsageLimitSession, event: SessionEvent, calendar: UsageCalendar) {
		if (event.type === "session_status") return this.durationOnly(row, calendar, event);
		if (!calendar.active || !row.admission_month) return;
		const charge = this.events.parse(row.session_id, event);
		if (charge.occurredAt < (row.events_from ?? calendar.cutover)) return;
		await this.db.transaction(async () => {
			const current = await this.accounting.session(row.session_id);
			if (!current?.admission_month) return;
			const totals = await this.persist(current, [charge], 0, calendar);
			await this.update(current, { expected_input: totals.input, expected_output: totals.output, sync_pending: 1 });
		});
	}

	/** 持久缺口按受影响日期隔离，重试同一缺口不将截止日无限推向今天。 */
	async failure(
		row: UsageLimitSession,
		calendar: UsageCalendar,
		{ changed, reviewDay }: { changed?: boolean; reviewDay?: string } = {},
	) {
		if (!row.admission_month) return;
		// 已结清会话的例行复查失败只涉及被核对的日期，不能据此推断今天有新消耗。
		if (reviewDay) {
			await this.update(row, { sync_pending: 1, gap_from: reviewDay, gap_until: reviewDay });
			return;
		}
		const first = row.synced_until ?? row.events_from ?? calendar.cutover;
		const from = beijingDay(new Date(first));
		const lower = row.admission_day && row.admission_day > from ? row.admission_day : from;
		await this.update(row, {
			sync_pending: 1,
			gap_from: row.gap_from ?? (lower > calendar.day ? calendar.day : lower),
			gap_until:
				changed || (row.gap_until && row.admission_day && row.admission_day > row.gap_until)
					? calendar.day
					: (row.gap_until ?? calendar.day),
		});
	}

	private async verifyFirstTotal(
		row: UsageLimitSession,
		values: UsageObservation,
		charges: UsageCharge[],
		added: UsageCharge[],
		cutover: string,
	) {
		if (row.events_from && row.expected_input !== null) return false;
		const predicted = expected(row, added);
		if (predicted.input !== null || predicted.output !== null) {
			if (!row.captured_at || row.captured_at >= cutover || !hasUnexplainedIncrease(values, predicted)) return false;
			// 旧快照后、切换前结束的调用只用于解释累计差额，不写入新账，未核平时也不推进基线。
			const after = new Date(Date.parse(row.captured_at) + 1).toISOString();
			const legacy = await this.events.read(row.session_id, after, cutover);
			return matches(values, expected(row, [...added, ...legacy]));
		}
		if (!completeTotal(values, charges)) return false;
		// 已入账的实时事件也必须出现在本次历史中，避免用滞后的空历史、零累计值提前结束核对。
		const saved = await this.db.read((manager) =>
			manager.countBy(KitUsageChargesEntity, { session_id: row.session_id }),
		);
		return charges.length === saved + added.length;
	}

	private async window(
		row: UsageLimitSession,
		values: UsageObservation,
		calendar: UsageCalendar,
		force: boolean,
		deleted: boolean,
	): Promise<SyncWindow> {
		const from = row.events_from ?? calendar.cutover;
		const until = new Date(calendar.at.getTime() + 1).toISOString();
		const result: SyncWindow = { from, until: row.synced_until, charges: [], failed: false, verifiedTotal: false };
		const consistent = matches(values, expected(row, []));
		if (!row.admission_month || (!force && !row.sync_pending && consistent && !row.gap_from)) return result;
		if (deleted) return { ...result, failed: !!row.gap_from || (!!row.events_from && !consistent) };
		const overlap = new Date(Date.parse(row.synced_until ?? from) - overlapMs).toISOString();
		const start = overlap > from && !row.gap_from ? overlap : from;
		try {
			let charges = await this.events.read(row.session_id, start, until);
			let added = await this.unseen(charges);
			if (start > from && !matches(values, expected(row, added))) {
				// 迟到事件可能比重叠区间更早。只在对账不符时扩大到本会话的新口径起点。
				charges = await this.events.read(row.session_id, from, until);
				added = await this.unseen(charges);
			}
			return {
				...result,
				until,
				charges: added,
				verifiedTotal: await this.verifyFirstTotal(row, values, charges, added, calendar.cutover),
			};
		} catch {
			return { ...result, failed: true };
		}
	}

	private projection(
		row: UsageLimitSession,
		calendar: UsageCalendar,
		day: string,
		legacySeconds: number,
		available: Projection["available"],
		charges: UsageCharge[],
		days?: Map<string, number>,
	): Projection {
		const month = day.slice(0, 7);
		const result = {
			available,
			tokenDelta: 0,
			secondsDelta: row.admission_month === month ? legacySeconds : 0,
			dayTokens: 0,
			daySeconds: row.admission_day === day ? legacySeconds : 0,
		};
		for (const item of charges) {
			if (item.day.startsWith(calendar.month)) result.tokenDelta += item.input + item.output;
			if (item.day === calendar.day) result.dayTokens += item.input + item.output;
		}
		if (days) {
			let monthMs = 0;
			for (const [key, amount] of days) if (key.startsWith(month)) monthMs += amount;
			result.secondsDelta = monthMs / 1000;
			result.daySeconds = (days.get(day) ?? 0) / 1000;
		}
		return result;
	}

	/** 共享模版中其他成员的详情暂不可用时，仍独立试算时长事件，不能代写对方账本。 */
	async previewDuration(row: UsageLimitSession, calendar: UsageCalendar, day = calendar.day) {
		const duration = await this.duration.prepare(row, calendar, { force: true });
		return this.projection(row, calendar, day, 0, { tokens: false, active_seconds: false }, [], duration?.days);
	}

	/** 模版准入可只读预览同一组未入账事件，无需在条目锁内取得其他成员锁。 */
	async observe(
		row: UsageLimitSession,
		observed: UsageObservation,
		calendar: UsageCalendar,
		options: {
			preview?: boolean;
			force?: boolean;
			reviewDay?: string;
			deleted?: boolean;
			useLastKnown?: boolean;
			running?: boolean;
			waiting?: boolean;
			durationDay?: string;
		} = {},
	): Promise<Projection> {
		const values = options.useLastKnown ? lastKnown(row, observed) : observed;
		const snapshot = this.accounting.previewDelta(row, values);
		const window = await this.window(row, values, calendar, !!options.force, !!options.deleted);
		const predicted = expected(row, window.charges);
		const initial = !row.events_from;
		const consistent =
			!row.admission_month || (initial && options.deleted) || window.verifiedTotal || matches(values, predicted);
		const known = !window.failed && !!consistent && snapshot.available.tokens;
		const seconds =
			!row.duration_from && row.admission_day && row.admission_day >= calendar.cutoverDay ? snapshot.secondsDelta : 0;
		const duration = await this.duration.prepare(row, calendar, {
			seconds: snapshot.available.active_seconds ? values.active_seconds : undefined,
			running: options.running,
			waiting: options.waiting,
			deleted: options.deleted,
			force: options.force || !!options.reviewDay,
		});
		const projection = this.projection(
			row,
			calendar,
			options.durationDay ?? calendar.day,
			seconds,
			{ tokens: known, active_seconds: snapshot.available.active_seconds },
			window.charges,
			duration?.days,
		);
		if (options.preview) return projection;
		// 核平前固定旧采集时间。有基线时仍记录最新读数以识别新的变化，避免同一缺口跨日扩大。
		const pendingCutover = initial && !known;
		const readings = snapshotFields(
			values,
			pendingCutover && predicted.input === null ? projection.available : snapshot.available,
			pendingCutover ? undefined : calendar.at,
		);
		await this.db.transaction(async () => {
			const reviewDay = options.running ? undefined : options.reviewDay;
			const totals = await this.persist(row, window.charges, seconds, calendar);
			await this.duration.persist(row, duration);
			const changed = countersChanged(row, values);
			const baseline =
				(initial || window.verifiedTotal) && known
					? { input: values.input_tokens ?? row.input_tokens, output: values.output_tokens ?? row.output_tokens }
					: totals;
			const fields = {
				...readings,
				...progressFields(
					row,
					window,
					baseline,
					known,
					!!options.running,
					initial && (window.verifiedTotal || snapshot.secondsDelta > 0),
				),
			};
			if (Object.keys(fields).length) await this.update(row, fields);
			if (!known) await this.failure(row, calendar, { changed, reviewDay });
		});
		return projection;
	}
}
