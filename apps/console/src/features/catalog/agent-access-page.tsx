import {
	type AgentAccessChange,
	type AgentAccessDetails,
	type AgentAccessEntry,
	type AgentPermission,
	KitError,
} from "@openagentkit/sdk/protocol";
import { Alert, Button, Flex, Input, Modal, Select, Spin, Table, type TableColumnsType, Tag, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AdminClient } from "../../lib/admin/client.ts";
import { useAdminMutation } from "../../lib/admin/use-admin-mutation.ts";
import { useAdminQuery } from "../../lib/admin/use-admin-query.ts";
import { getAdminClient } from "../../lib/api.ts";

interface GrantRow extends AgentAccessChange {
	label: string;
	permission: AgentPermission;
}

const PAGE_SIZE = 30;
const rowKey = (row: AgentAccessChange) => `${row.principal_type}:${row.principal_id}`;

function initialRows(details: AgentAccessDetails): GrantRow[] {
	return [
		...details.member_grants.map(({ member_id, display_name, username, permission }) => ({
			principal_type: "member" as const,
			principal_id: member_id,
			label: `${display_name} (${username})`,
			permission,
		})),
		...details.group_grants.map(({ group_id, name, permission }) => ({
			principal_type: "group" as const,
			principal_id: group_id,
			label: name,
			permission,
		})),
	];
}

function GrantCandidates({
	client,
	type,
	rows,
	onAdd,
	disabled,
}: {
	client: AdminClient;
	type: GrantRow["principal_type"];
	rows: GrantRow[];
	onAdd: (row: GrantRow) => void;
	disabled: boolean;
}) {
	const { t } = useTranslation("catalog");
	const [search, setSearch] = useState("");
	const [query, setQuery] = useState("");
	useEffect(() => {
		const timer = setTimeout(() => setQuery(search.trim()), 250);
		return () => clearTimeout(timer);
	}, [search]);
	const candidates = useAdminQuery(`agent-access:${type}:${query}`, async (signal) => {
		const filters = { search: query, limit: 30 };
		if (type === "group") {
			const { data } = await client.groups.list(filters, signal);
			return data.map(({ group_id, name }) => ({ value: group_id, label: name }));
		}
		const { data } = await client.members.list(filters, signal);
		return data.map(({ member_id, display_name, username }) => ({
			value: member_id,
			label: `${display_name} (${username})`,
		}));
	});
	const label = t(type === "member" ? "agentAccess.searchMember" : "agentAccess.searchGroup");
	const loading = candidates.loading || search.trim() !== query;
	return (
		<>
			<Select<string | null, { value: string; label: string }>
				aria-label={label}
				placeholder={label}
				showSearch={{ filterOption: false, onSearch: setSearch }}
				value={null}
				disabled={disabled}
				loading={loading}
				options={loading ? [] : candidates.data?.filter(({ value }) => !rows.some((row) => row.principal_id === value))}
				onSelect={(value, option) => {
					if (value === null) return;
					onAdd({ principal_type: type, principal_id: value, label: option.label, permission: "read" });
					setSearch("");
				}}
			/>
			{candidates.error && (
				<Alert
					type="error"
					title={candidates.error}
					action={<Button onClick={() => void candidates.refresh()}>{t("retry")}</Button>}
				/>
			)}
		</>
	);
}

function GrantEditor({
	client,
	details,
	onClose,
	onSaved,
	onReload,
	onPendingChange,
}: {
	client: AdminClient;
	details: AgentAccessDetails;
	onClose: () => void;
	onSaved: () => void;
	onReload: () => void;
	onPendingChange: (pending: boolean) => void;
}) {
	const { t } = useTranslation("catalog");
	const original = useMemo(() => initialRows(details), [details]);
	const [rows, setRows] = useState(original);
	const [conflict, setConflict] = useState(false);
	const save = useAdminMutation((changes: AgentAccessChange[]) =>
		client.agentAccess.save(details.entry.catalog_entry_id, { base_revision: details.access_revision, changes }),
	);
	const deleted = details.entry.status === "deleted";
	const originalPermissions = new Map(original.map((row) => [rowKey(row), row.permission]));
	const changes = new Map<string, AgentAccessChange>(
		original.map(({ principal_type, principal_id }) => [
			rowKey({ principal_type, principal_id, permission: null }),
			{ principal_type, principal_id, permission: null },
		]),
	);
	for (const row of rows) {
		const key = rowKey(row);
		if (originalPermissions.get(key) === row.permission) changes.delete(key);
		else
			changes.set(key, {
				principal_type: row.principal_type,
				principal_id: row.principal_id,
				permission: row.permission,
			});
	}
	async function submit() {
		onPendingChange(true);
		try {
			await save.run(
				[...changes.values()].map(({ principal_type, principal_id, permission }) => ({
					principal_type,
					principal_id,
					permission,
				})),
			);
			onSaved();
		} catch (error) {
			setConflict(error instanceof KitError && error.code === "conflict");
		} finally {
			onPendingChange(false);
		}
	}
	const columns: TableColumnsType<GrantRow> = [
		{ dataIndex: "label" },
		{
			key: "permission",
			width: 132,
			render: (_, row) => (
				<Select
					aria-label={`${t("agentAccess.permission")} · ${row.label}`}
					value={row.permission}
					disabled={deleted || save.pending}
					options={[
						{ value: "read", label: t("agentAccess.read") },
						{ value: "use", label: t("agentAccess.use") },
					]}
					onChange={(permission: AgentPermission) =>
						setRows((current) => current.map((item) => (rowKey(item) === rowKey(row) ? { ...item, permission } : item)))
					}
				/>
			),
		},
		{
			key: "revoke",
			width: 82,
			render: (_, row) => (
				<Button
					type="link"
					danger
					disabled={save.pending}
					onClick={() => setRows((current) => current.filter((item) => rowKey(item) !== rowKey(row)))}
				>
					{t("agentAccess.revoke")}
				</Button>
			),
		},
	];
	return (
		<Modal
			open
			title={t("agentAccess.configure", { name: details.entry.display_name })}
			onCancel={onClose}
			onOk={() => void submit()}
			okText={t("agentAccess.save")}
			cancelText={t("agentAccess.cancel")}
			okButtonProps={{ disabled: !changes.size || conflict }}
			cancelButtonProps={{ disabled: save.pending }}
			closable={!save.pending}
			keyboard={!save.pending}
			mask={{ closable: false }}
			confirmLoading={save.pending}
			width={660}
		>
			<Flex vertical gap="middle">
				{deleted && <Alert type="info" title={t("agentAccess.deletedHint")} />}
				{conflict ? (
					<Alert
						type="warning"
						title={t("agentAccess.conflict")}
						action={<Button onClick={onReload}>{t("agentAccess.reload")}</Button>}
					/>
				) : save.error ? (
					<Alert type="error" title={save.error} />
				) : null}
				{(["member", "group"] as const).map((type) => {
					const selected = rows.filter((row) => row.principal_type === type);
					return (
						<Flex key={type} vertical gap="small">
							<Typography.Text strong>
								{t(type === "member" ? "agentAccess.member" : "agentAccess.group")}
							</Typography.Text>
							{!deleted && (
								<GrantCandidates
									client={client}
									type={type}
									rows={selected}
									onAdd={(row) => setRows((current) => [...current, row])}
									disabled={save.pending}
								/>
							)}
							<Table
								size="small"
								columns={columns}
								dataSource={selected}
								rowKey={rowKey}
								pagination={false}
								showHeader={false}
								scroll={{ y: 220 }}
							/>
						</Flex>
					);
				})}
			</Flex>
		</Modal>
	);
}

export function AgentAccessPage({ onPendingChange }: { onPendingChange: (pending: boolean) => void }) {
	const { t } = useTranslation("catalog");
	const client = useMemo(getAdminClient, []);
	const [search, setSearch] = useState("");
	const [page, setPage] = useState(1);
	const [selection, setSelection] = useState<AgentAccessEntry | null>(null);
	const [refresh, setRefresh] = useState(0);
	const list = useAdminQuery(`agent-access:list:${search}:${page}`, (signal) =>
		client.agentAccess.list({ search, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }, signal),
	);
	const detail = useAdminQuery(
		`agent-access:detail:${selection?.catalog_entry_id}:${refresh}`,
		(signal) => client.agentAccess.get(selection!.catalog_entry_id, signal),
		{ enabled: Boolean(selection) },
	);
	const columns: TableColumnsType<AgentAccessEntry> = [
		{ title: t("agentAccess.name"), dataIndex: "display_name" },
		{
			title: t("agentAccess.status"),
			dataIndex: "status",
			render: (status: AgentAccessEntry["status"]) => (
				<Tag>
					{t(
						status === "listed"
							? "agentAccess.listed"
							: status === "deleted"
								? "agentAccess.deleted"
								: "agentAccess.unlisted",
					)}
				</Tag>
			),
		},
		{ key: "edit", render: (_, row) => <Button onClick={() => setSelection(row)}>{t("agentAccess.edit")}</Button> },
	];
	return (
		<Flex vertical gap="middle">
			<Typography.Title level={3}>{t("agentAccess.title")}</Typography.Title>
			{list.data?.mode === "prepare" && <Alert type="info" title={t("agentAccess.prepare")} />}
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
			{selection &&
				(detail.data ? (
					<GrantEditor
						key={`${selection.catalog_entry_id}:${refresh}`}
						client={client}
						details={detail.data}
						onClose={() => setSelection(null)}
						onSaved={() => {
							setSelection(null);
							void list.refresh();
						}}
						onReload={() => setRefresh((value) => value + 1)}
						onPendingChange={onPendingChange}
					/>
				) : (
					<Modal
						open
						title={t("agentAccess.configure", { name: selection.display_name })}
						footer={null}
						onCancel={() => setSelection(null)}
					>
						{detail.error ? (
							<Alert
								type="error"
								title={detail.error}
								action={<Button onClick={() => void detail.refresh()}>{t("retry")}</Button>}
							/>
						) : (
							<Spin description={t("agentAccess.loading")} />
						)}
					</Modal>
				))}
		</Flex>
	);
}
