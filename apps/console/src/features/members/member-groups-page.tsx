import { ArrowLeftOutlined } from "@ant-design/icons";
import { useIsMobile } from "@openagentkit/sdk/hooks";
import type { GroupInput, GroupMemberView, GroupsQuery, GroupView } from "@openagentkit/sdk/protocol";
import type { TableColumnsType } from "antd";
import { Alert, App, Button, Drawer, Flex, Form, Input, Modal, Segmented, Table, Typography } from "antd";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AdminClient } from "../../lib/admin/index.ts";
import { useAdminMutation } from "../../lib/admin/use-admin-mutation.ts";
import { useAdminQuery } from "../../lib/admin/use-admin-query.ts";
import styles from "./members.module.less";

type PendingChange = (pending: boolean) => void;
type GroupMembership = "included" | "excluded";

function useGroupTable<T>(
	key: string,
	load: (query: GroupsQuery, signal: AbortSignal) => Promise<{ data: T[]; next_page_token?: string }>,
) {
	const [query, setQuery] = useState({ search: "", cursors: [""], revision: 0 });
	const list = useAdminQuery(`${key}:${JSON.stringify(query)}`, (signal) =>
		load({ search: query.search, page_token: query.cursors.at(-1) || undefined, limit: 20 }, signal),
	);
	const nextCursor = list.data?.next_page_token;
	const loading = list.loading || (!list.data && !list.error);
	return {
		...list,
		loading,
		rows: list.data?.data ?? [],
		search: query.search,
		searchFor: (search: string) =>
			setQuery((current) => ({ search: search.trim(), cursors: [""], revision: current.revision + 1 })),
		resetPage: () => setQuery((current) => ({ ...current, cursors: [""], revision: current.revision + 1 })),
		pager: {
			page: query.cursors.length,
			hasNext: Boolean(nextCursor),
			previous: () => setQuery((current) => ({ ...current, cursors: current.cursors.slice(0, -1) })),
			next: () => {
				if (nextCursor) setQuery((current) => ({ ...current, cursors: [...current.cursors, nextCursor] }));
			},
		},
	};
}

function GroupPager({
	label,
	page,
	hasNext,
	busy,
	previous,
	next,
}: {
	label: string;
	page: number;
	hasNext: boolean;
	busy: boolean;
	previous: () => void;
	next: () => void;
}) {
	const { t } = useTranslation("members");
	if (page === 1 && !hasNext) return null;
	return (
		<nav aria-label={label} className={styles.pager}>
			<Button size="small" disabled={busy || page === 1} onClick={previous}>
				{t("list.prev")}
			</Button>
			<span>{t("list.pageOf", { page })}</span>
			<Button size="small" disabled={busy || !hasNext} onClick={next}>
				{t("list.next")}
			</Button>
		</nav>
	);
}

function useGroupWriteLock(pending: boolean, onPendingChange: PendingChange) {
	useEffect(() => {
		if (!pending) return;
		const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
		onPendingChange(true);
		window.addEventListener("beforeunload", beforeUnload);
		return () => {
			window.removeEventListener("beforeunload", beforeUnload);
			onPendingChange(false);
		};
	}, [pending, onPendingChange]);
}

function CreateGroupDialog({
	client,
	onClose,
	onCreated,
	onPendingChange,
}: {
	client: AdminClient;
	onClose: () => void;
	onCreated: (group: GroupView) => void;
	onPendingChange: PendingChange;
}) {
	const { t } = useTranslation("members");
	const [form] = Form.useForm<GroupInput>();
	const create = useAdminMutation((input: GroupInput) => client.groups.create(input));
	useGroupWriteLock(create.pending, onPendingChange);
	return (
		<Modal
			open
			title={t("groups.create")}
			okText={t("groups.create")}
			onOk={() => form.submit()}
			onCancel={create.pending ? undefined : onClose}
			cancelButtonProps={{ disabled: create.pending }}
			confirmLoading={create.pending}
			closable={!create.pending}
			keyboard={!create.pending}
			mask={{ closable: !create.pending }}
		>
			<Form<GroupInput>
				form={form}
				layout="vertical"
				disabled={create.pending}
				onFinish={({ name, description }) => {
					void create
						.run({ name: name.trim(), description: description?.trim() || undefined })
						.then(onCreated, () => {});
				}}
			>
				<Form.Item
					name="name"
					label={t("groups.name")}
					rules={[{ required: true, whitespace: true, message: t("groups.nameRequired") }]}
				>
					<Input maxLength={64} autoComplete="off" />
				</Form.Item>
				<Form.Item name="description" label={t("groups.description")}>
					<Input.TextArea maxLength={500} rows={3} />
				</Form.Item>
			</Form>
			{create.error && <Alert type="error" showIcon title={create.error} />}
		</Modal>
	);
}

function GroupMembersDrawer({
	client,
	group,
	onClose,
	onChanged,
	onPendingChange,
}: {
	client: AdminClient;
	group: GroupView;
	onClose: () => void;
	onChanged: () => void;
	onPendingChange: PendingChange;
}) {
	const { t } = useTranslation("members");
	const { message } = App.useApp();
	const narrow = useIsMobile();
	const [membership, setMembership] = useState<GroupMembership>("included");
	const members = useGroupTable(`groups:members:${group.group_id}:${membership}`, (query, signal) =>
		client.groups.members(group.group_id, { ...query, membership }, signal),
	);
	const change = useAdminMutation((member: GroupMemberView) =>
		client.groups.updateMembers(group.group_id, {
			add_member_ids: member.is_member ? [] : [member.member_id],
			remove_member_ids: member.is_member ? [member.member_id] : [],
		}),
	);
	useGroupWriteLock(change.pending, onPendingChange);
	const busy = change.pending || members.loading;
	function changeMembership(member: GroupMemberView) {
		void change.run(member).then(
			() => {
				members.resetPage();
				onChanged();
				void message.success(t(member.is_member ? "groups.removed" : "groups.added"));
			},
			() => {
				void members.refresh();
				onChanged();
			},
		);
	}
	const columns: TableColumnsType<GroupMemberView> = [
		{ title: t("columns.displayName"), dataIndex: "display_name", ellipsis: true },
		{ title: t("columns.username"), dataIndex: "username", ellipsis: true },
		{
			title: t("columns.actions"),
			width: 88,
			render: (_, member) => (
				<Button
					type="link"
					size="small"
					danger={member.is_member}
					disabled={busy}
					onClick={() => changeMembership(member)}
				>
					{t(member.is_member ? "groups.remove" : "groups.add")}
				</Button>
			),
		},
	];
	const emptyText = members.search
		? t("groups.noMatchingMembers")
		: t(membership === "included" ? "groups.noMembers" : "groups.noAvailableMembers");
	return (
		<Drawer
			open
			size={narrow ? "100%" : "large"}
			title={t("groups.membersTitle", { name: group.name })}
			onClose={change.pending ? undefined : onClose}
			closable={!change.pending}
			keyboard={!change.pending}
			mask={{ closable: !change.pending }}
		>
			<Flex vertical gap="middle">
				{group.description && <Typography.Text type="secondary">{group.description}</Typography.Text>}
				<Segmented<GroupMembership>
					aria-label={t("groups.manageMembers")}
					value={membership}
					disabled={change.pending}
					onChange={(value) => {
						setMembership(value);
						members.resetPage();
					}}
					options={[
						{ value: "included", label: t("groups.included") },
						{ value: "excluded", label: t("groups.excluded") },
					]}
				/>
				<Input.Search
					aria-label={t("groups.searchMember")}
					placeholder={t("groups.searchMember")}
					enterButton={t("list.search")}
					maxLength={254}
					allowClear
					disabled={change.pending}
					onSearch={members.searchFor}
				/>
				{change.error && <Alert type="error" showIcon title={change.error} />}
				{members.error ? (
					<Alert
						type="error"
						showIcon
						title={members.error}
						action={<Button onClick={members.resetPage}>{t("list.retry")}</Button>}
					/>
				) : (
					<>
						<Table
							rowKey="member_id"
							columns={columns}
							dataSource={members.rows}
							loading={busy}
							pagination={false}
							size="small"
							locale={{ emptyText }}
						/>
						<GroupPager label={t("groups.memberPager")} busy={busy} {...members.pager} />
					</>
				)}
			</Flex>
		</Drawer>
	);
}

export function MemberGroupsPage({
	client,
	onBack,
	onPendingChange,
}: {
	client: AdminClient;
	onBack: () => void;
	onPendingChange: PendingChange;
}) {
	const { t } = useTranslation("members");
	const narrow = useIsMobile();
	const [creating, setCreating] = useState(false);
	const [selected, setSelected] = useState<GroupView | null>(null);
	const groups = useGroupTable("groups:list", client.groups.list);
	const columns: TableColumnsType<GroupView> = [
		{ title: t("groups.name"), dataIndex: "name", ellipsis: true },
		{
			title: t("groups.description"),
			dataIndex: "description",
			ellipsis: true,
			hidden: narrow,
			render: (value?: string) => value || "—",
		},
		{ title: t("groups.memberCount"), dataIndex: "member_count", width: narrow ? 72 : 100 },
		{
			title: t("columns.actions"),
			width: narrow ? 94 : 116,
			render: (_, group) => (
				<Button type="link" size="small" disabled={groups.loading} onClick={() => setSelected(group)}>
					{t("groups.manageMembers")}
				</Button>
			),
		},
	];
	return (
		<section aria-labelledby="member-groups-heading" className={styles.stack}>
			<header className={styles.pageHeaderCenter}>
				<div className={styles.headerLeft}>
					<Button
						icon={<ArrowLeftOutlined />}
						aria-label={t("route.backToMembers")}
						title={t("route.backToMembers")}
						onClick={onBack}
					/>
					<h2 id="member-groups-heading" className={styles.pageTitle}>
						{t("groups.title")}
					</h2>
				</div>
				<Button type="primary" onClick={() => setCreating(true)}>
					{t("groups.create")}
				</Button>
			</header>
			<Input.Search
				aria-label={t("groups.search")}
				placeholder={t("groups.search")}
				enterButton={t("list.search")}
				maxLength={254}
				allowClear
				onSearch={groups.searchFor}
			/>
			{groups.error ? (
				<Alert
					type="error"
					showIcon
					title={groups.error}
					action={<Button onClick={groups.resetPage}>{t("list.retry")}</Button>}
				/>
			) : (
				<>
					<Table
						rowKey="group_id"
						columns={columns}
						dataSource={groups.rows}
						loading={groups.loading}
						pagination={false}
						scroll={narrow ? undefined : { x: "max-content" }}
						locale={{ emptyText: t(groups.search ? "groups.noMatchingGroups" : "groups.noGroups") }}
					/>
					<GroupPager label={t("groups.pager")} busy={groups.loading} {...groups.pager} />
				</>
			)}
			{creating && (
				<CreateGroupDialog
					client={client}
					onClose={() => setCreating(false)}
					onCreated={(group) => {
						setCreating(false);
						groups.resetPage();
						setSelected(group);
					}}
					onPendingChange={onPendingChange}
				/>
			)}
			{selected && (
				<GroupMembersDrawer
					key={selected.group_id}
					client={client}
					group={selected}
					onClose={() => setSelected(null)}
					onChanged={() => void groups.refresh()}
					onPendingChange={onPendingChange}
				/>
			)}
		</section>
	);
}
