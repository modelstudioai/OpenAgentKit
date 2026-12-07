import type { AgentAccessEntry } from "@openagentkit/sdk/protocol";
import { Alert, Button, Collapse, Flex, Input, Table, type TableColumnsType, Tag } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AdminClient } from "../../lib/admin/index.ts";
import { useAdminQuery } from "../../lib/admin/use-admin-query.ts";
import type { AgentAccessTarget } from "./agent-access-dialog.tsx";

const PAGE_SIZE = 20;

interface AgentAccessHistoryProps {
	client: AdminClient;
	count?: number;
	busy: boolean;
	onSelect: (target: AgentAccessTarget) => void;
}

export function AgentAccessHistory({
	enabled,
	loadFailed,
	...props
}: AgentAccessHistoryProps & { enabled: boolean; loadFailed: boolean }) {
	const { t } = useTranslation("catalog");
	if (!enabled || (!props.count && !loadFailed)) return null;
	return (
		<Collapse
			items={[
				{
					key: "history",
					label: t("agentAccess.history"),
					children: <HistoricalEntries {...props} />,
				},
			]}
		/>
	);
}

function HistoricalEntries({ client, count, busy, onSelect }: AgentAccessHistoryProps) {
	const { t } = useTranslation(["catalog", "templates"]);
	const [search, setSearch] = useState("");
	const [page, setPage] = useState(1);
	const list = useAdminQuery(`agent-access:history:${count}:${search}:${page}`, (signal) =>
		client.agentAccess.list(
			{ search, unlinked_only: "true", limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
			signal,
		),
	);
	const statusLabels = {
		listed: t("agentAccess.listed"),
		unlisted: t("agentAccess.unlisted"),
		deleted: t("agentAccess.deleted"),
	};
	const columns: TableColumnsType<AgentAccessEntry> = [
		{ title: t("agentAccess.name"), dataIndex: "display_name" },
		{
			title: t("agentAccess.status"),
			dataIndex: "status",
			render: (status: AgentAccessEntry["status"]) => <Tag>{statusLabels[status]}</Tag>,
		},
		{
			title: t("templates:fields.actions"),
			render: (_, entry) => (
				<Button
					type="link"
					size="small"
					disabled={busy || list.loading}
					aria-label={t("agentAccess.editAria", { name: entry.display_name })}
					onClick={() => onSelect(entry)}
				>
					{t("agentAccess.edit")}
				</Button>
			),
		},
	];
	return (
		<section aria-label={t("agentAccess.history")}>
			<Flex vertical gap="middle">
				<Input.Search
					aria-label={t("agentAccess.search")}
					placeholder={t("agentAccess.search")}
					allowClear
					maxLength={100}
					onSearch={(value) => {
						setSearch(value.trim());
						setPage(1);
					}}
				/>
				{list.error ? (
					<Alert
						type="error"
						title={list.error}
						action={<Button onClick={() => void list.refresh()}>{t("retry")}</Button>}
					/>
				) : (
					<Table
						rowKey="catalog_entry_id"
						size="small"
						columns={columns}
						dataSource={list.data?.data}
						loading={list.loading}
						pagination={{
							current: page,
							pageSize: PAGE_SIZE,
							total: list.data?.total,
							showSizeChanger: false,
							onChange: setPage,
						}}
					/>
				)}
			</Flex>
		</section>
	);
}
