import { createHash } from "node:crypto";
import { toUSVString } from "node:util";
import { Inject, Injectable } from "@nestjs/common";
import {
	KitError,
	type MemberAuthView,
	type MemberOidcBinding,
	type MemberOidcOnboardingRequest,
	MemberOidcOnboardingRequestSchema,
	type MemberView,
	OidcSubjectSchema,
} from "@openagentkit/sdk/protocol";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { In, IsNull, LessThanOrEqual } from "typeorm";
import { z } from "zod";
import type { OidcConfig, ServerConfig } from "../../config.ts";
import { KitMemberSessionsEntity } from "../../entity/tables/kit-member-sessions.entity.ts";
import type { KitAccountType } from "../../entity/tables/kit-members.entity.ts";
import { KitOidcMemberBindingsEntity } from "../../entity/tables/kit-oidc-member-bindings.entity.ts";
import { KitOidcTokenRevocationsEntity } from "../../entity/tables/kit-oidc-token-revocations.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { identityForMember, oidcAdminSubject, oidcSubjectKey } from "../../utils/identity-types.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { accountVersion, adminPrincipal } from "./account-policy.ts";
import { AuditService } from "./audit.ts";
import { type AuthenticatedMemberSession, MemberAuthService, type SessionTransport } from "./member-auth.ts";
import { MemberDirectoryService } from "./member-directory.ts";

export interface VerifiedToken {
	sessionId?: string;
	subject: string;
	subjectKey: string;
	tokenKey: string;
	issuedAt: number;
	expiresAt: string;
	profile: { preferredUsername?: string; displayName?: string; email?: string };
	groups?: string[];
	ungrouped?: true;
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const unauthorized = () => new KitError("unauthorized", "企业登录已失效，请重新登录");
const invalidIdToken = () =>
	new KitError("unauthorized", "Keycloak 身份令牌校验失败，请重新登录", {
		details: { reason: "oidc_id_token_invalid" },
	});
const verificationUnavailable = () =>
	new KitError("provider_error", "暂时无法验证企业登录，请稍后重试", { retryable: true });
const bindingConflict = () =>
	new KitError("conflict", "Kit 账号或企业身份已有绑定，无法关联。请使用原账号登录或联系管理员。", {
		messageKey: "serverErrors.enterpriseAlreadyLinked",
	});
const onboardingRequired = () =>
	new KitError("forbidden", "请先完成企业账号首次登录", {
		details: { reason: "oidc_onboarding_required" },
	});
const emailClaim = z.email().max(254);
const userInfoClaims = z.record(z.string(), z.unknown());
const unbound = () =>
	new KitError("forbidden", "企业账号尚未绑定 Kit 成员，请联系管理员", {
		details: { reason: "member_not_bound" },
		messageKey: "serverErrors.memberNotBound",
	});

function profileFromClaims(claims: Record<string, unknown>, fallbackToUsername = false): VerifiedToken["profile"] {
	const preferredUsername =
		typeof claims.preferred_username === "string" ? claims.preferred_username.trim() || undefined : undefined;
	const name = typeof claims.name === "string" ? claims.name.trim() : undefined;
	const email = claims.email_verified === true ? emailClaim.safeParse(claims.email) : undefined;
	const displayName = toUSVString(
		(name || (fallbackToUsername ? preferredUsername : undefined) || "").replaceAll("\u0000", "").slice(0, 32),
	);
	return { preferredUsername, displayName: displayName || undefined, ...(email?.success ? { email: email.data } : {}) };
}

function isInvalidToken(error: unknown): boolean {
	return (
		error instanceof errors.JWTExpired ||
		error instanceof errors.JWTClaimValidationFailed ||
		error instanceof errors.JWTInvalid ||
		error instanceof errors.JWSInvalid ||
		error instanceof errors.JWSSignatureVerificationFailed ||
		error instanceof errors.JOSEAlgNotAllowed ||
		error instanceof errors.JWKSNoMatchingKey ||
		error instanceof errors.JWKSMultipleMatchingKeys
	);
}

@Injectable()
export class OidcAuthService {
	private readonly provider?: { config: OidcConfig; issuerKey: string; jwks: ReturnType<typeof createRemoteJWKSet> };

	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(MemberDirectoryService) private readonly members: MemberDirectoryService,
		@Inject(AuditService) private readonly audit: AuditService,
		@Inject(MemberAuthService) private readonly memberAuth: MemberAuthService,
	) {
		if (config.oidc) {
			this.provider = {
				config: config.oidc,
				issuerKey: digest(config.oidc.issuer),
				jwks: createRemoteJWKSet(new URL(`${config.oidc.issuer}/protocol/openid-connect/certs`), {
					timeoutDuration: 3000,
				}),
			};
		}
	}

	private configured() {
		if (!this.provider) throw new KitError("not_found", "当前部署未配置 Keycloak");
		return this.provider;
	}

	private keyOf(value: string) {
		return oidcSubjectKey(this.configured().config.issuer, value);
	}

	private async verify(token?: string): Promise<VerifiedToken | null> {
		if (!token) return null;
		const { jwks, config } = this.configured();
		try {
			const { payload } = await jwtVerify(token, jwks, {
				algorithms: ["RS256"],
				issuer: config.issuer,
				audience: config.audience,
				requiredClaims: ["sub", "jti", "iat", "exp", "azp", "typ"],
			});
			const { sub, jti, iat, exp } = payload;
			if (
				payload.typ !== "Bearer" ||
				payload.azp !== config.clientId ||
				!OidcSubjectSchema.safeParse(sub).success ||
				typeof sub !== "string" ||
				typeof jti !== "string" ||
				!jti ||
				typeof iat !== "number" ||
				!Number.isSafeInteger(iat) ||
				iat <= 0 ||
				iat * 1000 > Date.now() ||
				typeof exp !== "number" ||
				!Number.isSafeInteger(exp) ||
				exp <= iat ||
				exp >= 8_640_000_000_000
			) {
				return null;
			}
			const groups = config.groups;
			const claims = payload.groups;
			const ungrouped = claims === undefined || (Array.isArray(claims) && claims.length === 0);
			const allowedGroups =
				groups && Array.isArray(claims) && claims.every((group) => typeof group === "string")
					? [groups.admin, groups.user].filter((group): group is string => !!group && claims.includes(group))
					: undefined;
			return {
				subject: sub,
				sessionId: typeof payload.sid === "string" ? payload.sid : undefined,
				subjectKey: this.keyOf(sub),
				tokenKey: this.keyOf(jti),
				issuedAt: iat * 1000,
				expiresAt: new Date(exp * 1000).toISOString(),
				profile: profileFromClaims(payload, true),
				...(allowedGroups ? { groups: allowedGroups } : {}),
				...(groups && ungrouped ? { ungrouped: true } : {}),
			};
		} catch (error) {
			if (isInvalidToken(error)) return null;
			throw verificationUnavailable();
		}
	}

	private async requireMember(memberId: string): Promise<MemberView> {
		const member = await this.members.findById(memberId);
		if (member?.status !== "active") throw new KitError("not_found", "成员不存在");
		return member;
	}

	private bindingView(binding: KitOidcMemberBindingsEntity): MemberOidcBinding {
		if (!binding.member_id || binding.revoked_at) throw unbound();
		return {
			issuer: this.configured().config.issuer,
			sub: binding.subject,
			member_id: binding.member_id,
			bound_at: binding.bound_at,
		};
	}

	private bySubject(subjectKey: string, type: KitAccountType, lock = false) {
		return this.db.read((manager) =>
			manager.findOne(KitOidcMemberBindingsEntity, {
				where: { subject_key: subjectKey, type },
				...(lock && this.db.dialect !== "sqlite" ? { lock: { mode: "pessimistic_write" as const } } : {}),
			}),
		);
	}

	private byMember(memberId: string, lock = false) {
		const { issuerKey } = this.configured();
		return this.db.read((manager) =>
			manager.findOne(KitOidcMemberBindingsEntity, {
				where: { issuer_key: issuerKey, member_id: memberId, type: "member" },
				...(lock && this.db.dialect !== "sqlite" ? { lock: { mode: "pessimistic_write" as const } } : {}),
			}),
		);
	}

	async boundMemberIds(memberIds: string[]): Promise<Set<string> | undefined> {
		if (!this.provider) return undefined;
		if (!memberIds.length) return new Set();
		const { issuerKey } = this.provider;
		const rows = await this.db.read((manager) =>
			manager
				.createQueryBuilder(KitOidcMemberBindingsEntity, "binding")
				.select("binding.member_id", "member_id")
				.where({ issuer_key: issuerKey, type: "member", member_id: In(memberIds) })
				.getRawMany<{ member_id: string }>(),
		);
		return new Set(rows.map((row) => row.member_id));
	}

	private isRevoked(tokenKey: string) {
		return this.db.read((manager) => manager.existsBy(KitOidcTokenRevocationsEntity, { token_hash: tokenKey }));
	}

	private async assertCurrentProof(proof: VerifiedToken) {
		if (proof.expiresAt <= new Date().toISOString() || (await this.isRevoked(proof.tokenKey))) throw unauthorized();
	}

	async requireToken(token: string) {
		const proof = await this.verify(token);
		if (!proof) throw unauthorized();
		await this.assertCurrentProof(proof);
		return proof;
	}

	private async readUserInfo(accessToken: string, subject: string): Promise<VerifiedToken["profile"] | undefined> {
		const { config } = this.configured();
		try {
			const response = await fetch(`${config.issuer}/protocol/openid-connect/userinfo`, {
				headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
				redirect: "error",
				signal: AbortSignal.timeout(3000),
			});
			if (!response.ok) {
				await response.body?.cancel();
				return;
			}
			const claims = userInfoClaims.safeParse(await response.json());
			if (claims.success && claims.data.sub === subject) return profileFromClaims(claims.data);
		} catch {
			// 用户资料为可选项，查询失败时使用已验证令牌中可用的字段。
		}
	}

	async verifyConfidentialLogin({
		idToken,
		nonce,
		proof,
		accessToken,
		purpose,
	}: {
		idToken: unknown;
		nonce: string;
		proof: VerifiedToken;
		accessToken: string;
		purpose: KitAccountType;
	}): Promise<VerifiedToken> {
		if (typeof idToken !== "string" || !idToken) throw invalidIdToken();
		const { jwks, config } = this.configured();
		const { payload } = await jwtVerify(idToken, jwks, {
			algorithms: ["RS256"],
			issuer: config.issuer,
			audience: config.clientId,
			requiredClaims: ["sub", "iat", "exp", "nonce"],
		}).catch((error: unknown) => {
			if (isInvalidToken(error)) throw invalidIdToken();
			throw verificationUnavailable();
		});
		if (
			payload.nonce !== nonce ||
			payload.sub !== proof.subject ||
			(payload.azp !== undefined && payload.azp !== config.clientId) ||
			(Array.isArray(payload.aud) && payload.aud.some((audience) => audience !== config.clientId)) ||
			typeof payload.iat !== "number" ||
			!Number.isSafeInteger(payload.iat) ||
			payload.iat <= 0 ||
			payload.iat * 1000 > Date.now()
		)
			throw invalidIdToken();
		const profile = profileFromClaims(payload);
		let userInfo: VerifiedToken["profile"] | undefined;
		if (purpose === "member") {
			this.requireEmployeeAccess(proof);
			if (
				(!profile.preferredUsername || !profile.displayName || !profile.email) &&
				!(await this.bySubject(proof.subjectKey, "member"))
			) {
				// 换码时仅保留建号需要的资料，待绑定交易仍只保存已验证身份。
				userInfo = await this.readUserInfo(accessToken, proof.subject);
			}
		}
		return {
			...proof,
			profile: {
				preferredUsername: profile.preferredUsername ?? userInfo?.preferredUsername ?? proof.profile.preferredUsername,
				displayName: profile.displayName ?? userInfo?.displayName ?? proof.profile.displayName,
				email: profile.email ?? userInfo?.email ?? proof.profile.email,
			},
		};
	}

	private async grant(proof: VerifiedToken, binding: KitOidcMemberBindingsEntity) {
		if (!binding.member_id || binding.revoked_at) throw unbound();
		if (proof.issuedAt <= Date.parse(binding.bound_at) && binding.onboarding_token_hash !== proof.tokenKey)
			throw new KitError("unauthorized", "企业令牌签发时间早于绑定，请重新登录", {
				details: { reason: "oidc_token_predates_binding" },
			});
		const member = await this.members.findById(binding.member_id);
		if (member?.status !== "active") throw unbound();
		return member;
	}

	private async requireSelfServiceOnboarding() {
		if (!this.configured().config.legacyUnbindsReviewed && (await this.audit.hasLegacyOidcUnbinds())) throw unbound();
	}

	async pruneSessions() {
		await this.memberAuth.pruneExpired();
		await this.db.write((manager) =>
			manager.delete(KitOidcTokenRevocationsEntity, { expires_at: LessThanOrEqual(new Date().toISOString()) }),
		);
	}

	/** 调用方必须持有该绑定行的锁，消费 jti、审计和签发共用同一事务。 */
	private async issue(
		proof: VerifiedToken,
		binding: KitOidcMemberBindingsEntity,
		member: MemberView,
		transport: SessionTransport,
	) {
		await this.consume(proof);
		return this.memberAuth.issue(member, transport, { subjectKey: proof.subjectKey, boundAt: binding.bound_at });
	}

	private async consume(proof: VerifiedToken) {
		if (proof.expiresAt <= new Date().toISOString()) throw unauthorized();
		const consumed = await this.db.insertEntityIfAbsent(
			KitOidcTokenRevocationsEntity,
			{ token_hash: proof.tokenKey, expires_at: proof.expiresAt },
			["token_hash"],
		);
		if (!consumed) throw unauthorized();
	}

	private async linkMember(
		proof: VerifiedToken,
		transport: SessionTransport,
		link: AuthenticatedMemberSession,
		binding: KitOidcMemberBindingsEntity | null,
	) {
		if (transport !== "cookie" || !this.config.passwordLogin)
			throw new KitError("forbidden", "当前部署不允许关联企业账号");
		if (binding || (await this.byMember(link.member_id, true))) throw bindingConflict();
		await this.requireSelfServiceOnboarding();
		const { member } = await this.memberAuth.lockCookie(link);
		if (!member.has_password || link.login_method !== "password") throw bindingConflict();
		const linked = await this.insertOnboardingBinding(proof, member);
		await this.db.write((m) => m.delete(KitMemberSessionsEntity, { token_hash: link.token_hash }));
		return this.issue(proof, linked, member, transport);
	}

	async exchangeVerified(proof: VerifiedToken, transport: SessionTransport, link?: AuthenticatedMemberSession) {
		this.requireEmployeeAccess(proof);
		return this.db.transaction(async () => {
			const binding = await this.bySubject(proof.subjectKey, "member", true);
			if (link) return this.linkMember(proof, transport, link, binding);
			if (!binding) {
				await this.requireSelfServiceOnboarding();
				if (this.config.passwordLogin) return null;
				const member = await this.members.createOidc(proof.profile, "member");
				const created = await this.insertOnboardingBinding(proof, member, true);
				return this.issue(proof, created, member, transport);
			}
			return this.issue(proof, binding, await this.grant(proof, binding), transport);
		});
	}

	private requireEmployeeAccess(proof: VerifiedToken) {
		const { config } = this.configured();
		const group = config.groups?.user;
		if (group && !(config.legacyDualGroup && proof.ungrouped) && !proof.groups?.includes(group))
			throw new KitError("forbidden", "企业账号没有员工端访问权限", {
				details: { reason: "oidc_user_group_required" },
			});
	}

	async exchange(token: string, transport: SessionTransport = "bearer") {
		const proof = await this.requireToken(token);
		await this.pruneSessions();
		const session = await this.exchangeVerified(proof, transport);
		if (!session) throw onboardingRequired();
		return session;
	}

	private insertBinding(proof: VerifiedToken, memberId: string, type: KitAccountType) {
		return this.db.insertEntityIfAbsent(KitOidcMemberBindingsEntity, {
			subject_key: proof.subjectKey,
			type,
			issuer_key: this.configured().issuerKey,
			member_id: memberId,
			subject: proof.subject,
			bound_at: new Date().toISOString(),
			onboarding_token_hash: type === "member" ? proof.tokenKey : null,
		});
	}

	/** 调用方已核准管理员资格，建档与完成登录共用事务。 */
	async withAdminBinding<T>(proof: VerifiedToken, finish: (binding: KitOidcMemberBindingsEntity) => Promise<T>) {
		const raced = new Error("管理员绑定并发写入");
		const attempt = (create: boolean) =>
			this.db.transaction(async () => {
				let binding = await this.bySubject(proof.subjectKey, "admin");
				if (!binding && create) {
					const account = await this.members.createOidc(proof.profile, "admin");
					if (!(await this.insertBinding(proof, account.member_id, "admin"))) throw raced;
					await adminPrincipal(this.db, account.member_id, oidcAdminSubject(proof.subjectKey));
					binding = await this.bySubject(proof.subjectKey, "admin");
				}
				if (!binding?.member_id || binding.revoked_at) throw bindingConflict();
				if (this.configured().config.clientType === "public") await this.consume(proof);
				return finish(binding);
			});
		try {
			return await attempt(true);
		} catch (error) {
			// 在新事务读取获胜绑定，避免并发建档留下没有绑定的账号。
			if (error !== raced) throw error;
			return attempt(false);
		}
	}

	private async insertOnboardingBinding(proof: VerifiedToken, member: MemberView, created = false) {
		if (!(await this.insertBinding(proof, member.member_id, "member"))) throw bindingConflict();
		await this.audit.append({
			subject: member.member_id,
			action: created ? "members.oidc.provision" : "members.oidc.bind",
			target: member.member_id,
		});
		const binding = await this.bySubject(proof.subjectKey, "member", true);
		if (binding?.member_id !== member.member_id) throw bindingConflict();
		return binding;
	}

	private async finishOnboarding<T>(
		proof: VerifiedToken,
		input: MemberOidcOnboardingRequest,
		finish: (member: MemberView, binding: KitOidcMemberBindingsEntity) => Promise<T>,
	) {
		this.requireEmployeeAccess(proof);
		if (!this.config.passwordLogin) throw new KitError("forbidden", "当前部署已关闭员工密码登录");
		const parsed = MemberOidcOnboardingRequestSchema.safeParse(input);
		if (!parsed.success) throw new KitError("invalid_request", "首次登录参数无效");
		const value = parsed.data;
		const existing = await this.bySubject(proof.subjectKey, "member");
		if (existing) {
			await this.grant(proof, existing);
			throw bindingConflict();
		}
		await this.requireSelfServiceOnboarding();
		const credential = value.action === "bind" ? await this.memberAuth.verifyCredentials(value) : undefined;
		const local =
			value.action === "create"
				? {
						username: value.username,
						passwordHash: await this.memberAuth.newPassword(value.username, value.password, proof.subjectKey),
					}
				: undefined;
		return this.db.transaction(async () => {
			await this.assertCurrentProof(proof);
			const member = credential?.member ?? (await this.members.createOidc(proof.profile, "member", local));
			const binding = await this.insertOnboardingBinding(proof, member, !credential);
			if (credential) await accountVersion(this.db, member.member_id, "member", credential.version, true);
			return finish({ ...member, oidc_bound: true }, binding);
		});
	}

	async onboard(token: string, input: MemberOidcOnboardingRequest): Promise<MemberAuthView> {
		const proof = await this.requireToken(token);
		return this.finishOnboarding(proof, input, async (member) => ({
			identity: identityForMember(member),
			member,
			expires_at: proof.expiresAt,
		}));
	}

	async onboardWithCookie(proof: VerifiedToken, input: MemberOidcOnboardingRequest, consumeFlow: () => Promise<void>) {
		return this.finishOnboarding(proof, input, async (member, binding) => {
			await consumeFlow();
			return this.issue(proof, binding, member, "cookie");
		});
	}

	async getBinding(memberId: string) {
		this.configured();
		await this.requireMember(memberId);
		const binding = await this.byMember(memberId);
		return binding ? this.bindingView(binding) : null;
	}

	async bind(memberId: string, sub: string, actor: string): Promise<MemberOidcBinding> {
		const { issuerKey } = this.configured();
		await this.requireMember(memberId);
		const subjectKey = this.keyOf(sub);
		return await this.db.transaction(async () => {
			const current = await this.byMember(memberId);
			if (current?.subject_key === subjectKey) return this.bindingView(current);
			if (current) throw bindingConflict();
			// 仅管理员的成功绑定可移除撤权记录，后续写入冲突会连同删除一并回滚。
			await this.db.write((manager) =>
				manager.delete(KitOidcMemberBindingsEntity, { subject_key: subjectKey, type: "member", member_id: IsNull() }),
			);
			const binding = {
				issuer_key: issuerKey,
				subject_key: subjectKey,
				type: "member" as const,
				subject: sub,
				member_id: memberId,
				bound_at: new Date().toISOString(),
				onboarding_token_hash: null,
				revoked_at: null,
			};
			if (!(await this.db.insertEntityIfAbsent(KitOidcMemberBindingsEntity, binding))) throw bindingConflict();
			await this.audit.append({ subject: actor, action: "members.oidc.bind", target: memberId });
			return this.bindingView(binding);
		});
	}

	async unbind(memberId: string, actor: string) {
		this.configured();
		await this.requireMember(memberId);
		const revoked = await this.db.transaction(async () => {
			// 与换票、绑定一致，先锁绑定再锁账号，避免 MySQL 并发签发与解绑互相等待。
			const current = await this.byMember(memberId, true);
			if (!current) return null;
			await accountVersion(this.db, memberId, "member", undefined, true);
			if (!this.config.passwordLogin || !(await this.members.hasPassword(memberId)))
				throw new KitError("conflict", "不能解除最后一种可用的登录方式，请先开通本地密码或停用账号");
			const result = await this.db.write((manager) =>
				manager.update(
					KitOidcMemberBindingsEntity,
					{ subject_key: current.subject_key, type: "member", member_id: memberId, bound_at: current.bound_at },
					{ member_id: null, onboarding_token_hash: null, revoked_at: new Date().toISOString() },
				),
			);
			if (!result.affected) return null;
			await this.audit.append({
				subject: actor,
				action: "members.oidc.unbind",
				target: memberId,
				detail: { revocation_retained: true },
			});
			return this.memberAuth.revokeBinding(memberId, { subjectKey: current.subject_key, boundAt: current.bound_at });
		});
		if (revoked) this.memberAuth.closeStreams(revoked);
	}
}
