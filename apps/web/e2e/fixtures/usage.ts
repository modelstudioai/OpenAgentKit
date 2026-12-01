import type { UsageSummary, UsageTrend } from "@openagentkit/sdk/protocol";

/** 用量汇总空快照：无统计记录时 total 各项为 0（已知零值）、明细为空、data_updated_at 为 null。 */
export function summaryFixture(): UsageSummary {
	const metric = (value: number, unit: string) => ({ value, unit });
	const zero = (unit: string) => metric(0, unit);
	return {
		query_range: { start_time: "2026-10-23T00:00:00+08:00", end_time: "2026-10-23T01:00:00+08:00" },
		data_updated_at: null,
		usage: {
			total: {
				input_tokens: zero("tokens"),
				output_tokens: zero("tokens"),
				total_tokens: zero("tokens"),
				cache_read_tokens: zero("tokens"),
				cache_creation_tokens: zero("tokens"),
				cache_hit_ratio: zero("ratio"),
				model_call_count: zero("count"),
				tool_call_count: zero("count"),
				builtin_tool_call_count: zero("count"),
				mcp_tool_call_count: zero("count"),
				custom_tool_call_count: zero("count"),
				turns: zero("count"),
				steps: zero("count"),
				interrupt_error_count: zero("count"),
				model_failed_count: zero("count"),
				tool_failed_count: zero("count"),
				runtime_ms: zero("ms"),
			},
			models: [],
			tools: [],
		},
	};
}

export function emptyUsageTrend(): UsageTrend {
	return {
		query_range: { start_time: "2026-10-23T00:00:00+08:00", end_time: "2026-10-23T01:00:00+08:00" },
		data_updated_at: null,
		granularity: "day",
		points: [],
		has_more: false,
		next_page_token: null,
	};
}
