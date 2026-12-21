import { ExportOutlined } from "@ant-design/icons";
import { useIsMobile } from "@openagentkit/sdk/hooks";
import type { AdminMemberView, KitRuntimeConfig, MemberView, OidcClientConfig } from "@openagentkit/sdk/protocol";
import type { TableColumnsType } from "antd";
import { Button, Empty, Flex, Input, Result, Spin, Table, Tag, Typography } from "antd";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { createAdminClient } from "../../lib/admin/index.ts";
import { useAdminQuery } from "../../lib/admin/use-admin-query.ts";
import { adminRequest } from "../../lib/kit.ts";
import { useConsoleRoute } from "../navigation/console-router.tsx";
import { CreateMemberPage } from "./create-member-page.tsx";
import { LegacyAdminOwnershipAction } from "./legacy-admin-ownership-action.tsx";
import { MemberGroupsPage } from "./member-groups-page.tsx";
import { MemberUnbindDialog } from "./member-unbind-dialog.tsx";
import { MemberUsageRoute } from "./member-usage-route.tsx";
import styles from "./members.module.less";
import { UsageCollectionStatus } from "./usage-collection-status.tsx";
import { usageValue } from "./usage-metrics.tsx";
import { useMembers } from "./use-members.ts";

interface MembersListProps {
	onCreate: () => void;
	onUsage: (member: MemberView) => void;
	oidc?: OidcClientConfig;
	canWrite: boolean;
}

type UnbindTarget = { member: AdminMemberView; source?: { id: string; label: string } };
function MembersContent({
	members,
	onCreate,
	onUsage,
	onUnbind,
	oidc,
	canWrite,
}: MembersListProps & { members: ReturnType<typeof useMembers>; onUnbind?: (target: UnbindTarget) => void }) {
	const { t } = useTranslation("members");
	const { t: tc } = useTranslation();
	const narrow = useIsMobile();
	const columns: TableColumnsType<AdminMemberView> = [
		{
			title: t("columns.displayName"),
			dataIndex: "display_name",
			width: 140,
			fixed: narrow ? undefined : "left",
			render: (value: string) => <span className={styles.nameText}>{value}</span>,
		},
		{
			title: t("columns.username"),
			dataIndex: "username",
			width: 130,
			render: (value: string) => <span className={styles.monoText}>{value}</span>,
		},
		{
			title: t("columns.email"),
			dataIndex: "email",
			width: 170,
			render: (value: string | undefined) => <span className={styles.mutedText}>{value ?? "—"}</span>,
		},
		{
			title: t("columns.authMethod"),
			width: 90,
			render: (_, member) => {
				const password = member.has_password;
				const enterprise = member.oidc_bound;
				if (password && enterprise) return t("columns.authBoth");
				if (password) return t("columns.authLocal");
				return enterprise ? t("columns.authOidc") : "—";
			},
		},
		{
			title: t("columns.accountStatus"),
			width: 90,
			render: (_, member) =>
				member.status === "active" ? (
					<Tag color="success">{t("columns.enabled")}</Tag>
				) : (
					<Tag>{t("columns.disabled")}</Tag>
				),
		},
		{
			title: t("binding.status"),
			dataIndex: "oidc_bound",
			hidden: !oidc,
			width: 90,
			render: (bound: boolean | undefined, member) =>
				member.oidc_sources?.map((s) => s.label).join(", ") ||
				t(bound === undefined ? "binding.unknown" : bound ? "binding.bound" : "binding.unbound"),
		},
		{
			title: t("columns.sessionCount"),
			width: 90,
			render: (_, member) => (
				<span className={styles.tabularNum}>{member.usage_summary?.session_count ?? tc("collection.pending")}</span>
			),
		},
		{
			title: t("columns.inputTokens"),
			width: 110,
			render: (_, member) => (
				<span className={styles.tabularNum}>{usageValue(member.usage_summary, "input_tokens", tc)}</span>
			),
		},
		{
			title: t("columns.outputTokens"),
			width: 110,
			render: (_, member) => (
				<span className={styles.tabularNum}>{usageValue(member.usage_summary, "output_tokens", tc)}</span>
			),
		},
		{
			title: t("columns.collection"),
			width: 200,
			render: (_, member) => <UsageCollectionStatus summary={member.usage_summary} />,
		},
		{
			title: t("columns.createdAt"),
			width: 170,
			render: (_, member) => (
				<span className={styles.nowrapMuted}>
					<time dateTime={member.created_at}>
						{new Date(member.created_at).toLocaleString("zh-CN", { hour12: false })}
					</time>
				</span>
			),
		},
		{
			title: t("columns.memberId"),
			width: 230,
			render: (_, member) => (
				<Typography.Text copyable={{ text: member.member_id }} className={styles.monoSmall}>
					{member.member_id}
				</Typography.Text>
			),
		},
		{
			title: t("columns.actions"),
			width: oidc ? 235 : 100,
			fixed: narrow ? undefined : "right",
			render: (_, member) => (
				<Flex wrap>
					<Button type="link" size="small" onClick={() => onUsage(member)}>
						{t("columns.viewUsage")}
					</Button>
					{oidc?.adminUsersUrl && (
						<Button
							type="link"
							size="small"
							href={oidc.adminUsersUrl}
							target="_blank"
							rel="noopener noreferrer"
							title={t("binding.openConsole")}
						>
							{t("columns.oidcBinding")} <ExportOutlined aria-hidden="true" />
						</Button>
					)}
					{onUnbind &&
						member.oidc_bound === true &&
						(member.oidc_sources ?? [undefined]).map((source) => (
							<Button
								type="link"
								size="small"
								danger
								key={source?.id ?? "legacy"}
								onClick={() => onUnbind({ member, source })}
							>
								{t("binding.unbind")} {source?.label}
							</Button>
						))}
				</Flex>
			),
		},
	];
	if (members.error)
		return (
			<Result
				status="error"
				title={t("list.loadFailed")}
				subTitle={members.error}
				extra={<Button onClick={members.refresh}>{t("list.retry")}</Button>}
			/>
		);
	return (
		<Table
			rowKey="member_id"
			columns={columns}
			dataSource={members.rows}
			loading={members.loading}
			pagination={false}
			scroll={{ x: "max-content" }}
			sticky
			size="middle"
			locale={{
				emptyText: (
					<div className={styles.emptyWrap}>
						<Empty
							image={Empty.PRESENTED_IMAGE_SIMPLE}
							description={
								<div>
									<p>{members.search ? t("list.emptySearch") : t("list.emptyDefault")}</p>
									<p className={styles.emptyHint}>{members.search ? t("list.searchHint") : t("list.createHint")}</p>
								</div>
							}
						/>
						{!members.search && canWrite && (
							<Button type="primary" onClick={onCreate}>
								{t("list.createUser")}
							</Button>
						)}
					</div>
				),
			}}
		/>
	);
}

function MembersList({
	unbind,
	onPendingChange,
	...props
}: MembersListProps & {
	unbind?: (id: string, sourceId?: string) => Promise<void>;
	onPendingChange: (pending: boolean) => void;
}) {
	const { t } = useTranslation("members");
	const members = useMembers();
	const [search, setSearch] = useState("");
	const [unbindTarget, setUnbindTarget] = useState<UnbindTarget | null>(null);
	return (
		<div className={styles.stack}>
			<div className={styles.controlsRow}>
				<form
					className={styles.searchForm}
					onSubmit={(event) => {
						event.preventDefault();
						members.searchFor(search);
					}}
				>
					<Input
						aria-label={t("list.searchAria")}
						placeholder={t("list.searchAria")}
						maxLength={254}
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						className={styles.searchInput}
					/>
					<Button htmlType="submit" className={styles.searchSubmit}>
						{t("list.search")}
					</Button>
				</form>
				<Button disabled={members.loading} onClick={members.refresh}>
					{t("list.refresh")}
				</Button>
			</div>
			<MembersContent members={members} onUnbind={unbind ? setUnbindTarget : undefined} {...props} />
			{!members.error && (members.page > 1 || members.hasNext) && (
				<nav aria-label={t("list.pagerAria")} className={styles.pager}>
					<Button size="small" disabled={members.loading || members.page === 1} onClick={members.previous}>
						{t("list.prev")}
					</Button>
					<span>{t("list.pageOf", { page: members.page })}</span>
					<Button size="small" disabled={members.loading || !members.hasNext} onClick={members.next}>
						{t("list.next")}
					</Button>
				</nav>
			)}
			{unbindTarget && unbind && (
				<MemberUnbindDialog
					member={unbindTarget.member}
					sourceLabel={unbindTarget.source?.label}
					unbind={(id) => unbind(id, unbindTarget.source?.id)}
					onPendingChange={onPendingChange}
					onCancel={() => setUnbindTarget(null)}
					onUnbound={() => {
						setUnbindTarget(null);
						members.reload();
					}}
				/>
			)}
		</div>
	);
}

function IdentityPending({ error, onRetry }: { error: string | null; onRetry: () => void }) {
	const { t } = useTranslation("members");
	if (error)
		return (
			<Result
				status="error"
				title={t("identity.failed")}
				subTitle={error}
				extra={<Button onClick={onRetry}>{t("list.retry")}</Button>}
			/>
		);
	return (
		<div className={styles.pendingRow}>
			<Spin size="small" />
			{t("identity.pending")}
		</div>
	);
}

export function MembersPage({
	onPendingChange,
	auth,
	canMigrateLegacyOwnership,
}: {
	onPendingChange: (pending: boolean) => void;
	auth?: KitRuntimeConfig["auth"];
	canMigrateLegacyOwnership: boolean;
}) {
	const ssoEnabled = auth?.mode === "oidc";
	const { t } = useTranslation("members");
	const { route, navigate } = useConsoleRoute();
	const client = useMemo(() => createAdminClient({ request: adminRequest() }), []);
	const identity = useAdminQuery("members:identity", (signal) => client.identity(signal));
	const canWrite = Boolean(identity.data);
	if (route.page === "member-usage" && route.id) return <MemberUsageRoute key={route.id} id={route.id} />;
	if (route.page === "member-create" || route.page === "member-groups") {
		const onBack = () => navigate({ page: "members" });
		if (!canWrite)
			return (
				<section className={styles.stack}>
					<Button onClick={onBack}>{t("identity.backToMembers")}</Button>
					<IdentityPending error={identity.error} onRetry={() => void identity.refresh()} />
				</section>
			);
		return route.page === "member-groups" ? (
			<MemberGroupsPage client={client} onBack={onBack} onPendingChange={onPendingChange} />
		) : (
			<CreateMemberPage
				passwordLogin={auth?.passwordLogin ?? true}
				ssoEnabled={ssoEnabled}
				adminUsersUrl={auth?.oidc?.adminUsersUrl}
				onBack={onBack}
				onPendingChange={onPendingChange}
			/>
		);
	}
	return (
		<section aria-labelledby="members-heading" className={styles.stack}>
			<header className={styles.pageHeader}>
				<div>
					<h2 id="members-heading" className={styles.pageTitle}>
						{t("page.title")}
					</h2>
					<p className={styles.pageSub}>{t(ssoEnabled ? "binding.firstSignIn" : "page.sub")}</p>
				</div>
				{canWrite && (
					<Flex gap="small" wrap>
						{canMigrateLegacyOwnership && <LegacyAdminOwnershipAction onPendingChange={onPendingChange} />}
						<Button onClick={() => navigate({ page: "member-groups" })}>{t("groups.title")}</Button>
						<Button type="primary" onClick={() => navigate({ page: "member-create" })}>
							{t("list.createUser")}
						</Button>
					</Flex>
				)}
			</header>
			{identity.error && (
				<Result
					status="error"
					title={t("identity.failed")}
					subTitle={identity.error}
					extra={<Button onClick={() => void identity.refresh()}>{t("list.retry")}</Button>}
				/>
			)}
			<MembersList
				onCreate={() => navigate({ page: "member-create" })}
				onUsage={(member) => navigate({ page: "member-usage", id: member.member_id })}
				oidc={auth?.oidc}
				unbind={auth?.oidc && canWrite ? client.members.unbindOidc : undefined}
				onPendingChange={onPendingChange}
				canWrite={canWrite}
			/>
		</section>
	);
}
