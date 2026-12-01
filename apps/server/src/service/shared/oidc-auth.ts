import { createHash } from "node:crypto";
import { toUSVString } from "node:util";
import { Inject, Injectable } from "@nestjs/common";
import {
	KitError,
	type MemberAuthView,
	type MemberOidcBinding,
	type MemberOidcOnboardingRequest,
	type MemberView,
	OidcSubjectSchema,
} from "@openagentkit/sdk/protocol";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { IsNull, LessThanOrEqual } from "typeorm";
import { z } from "zod";
import type { OidcConfig, ServerConfig } from "../../config.ts";
import { KitOidcMemberBindingsEntity } from "../../entity/tables/kit-oidc-member-bindings.entity.ts";
import { KitOidcTokenRevocationsEntity } from "../../entity/tables/kit-oidc-token-revocations.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { type AuthStreamBinding, expiringAuthStream } from "../../utils/expiring-auth-stream.ts";
import { identityForMember } from "../../utils/identity-types.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { AuditService } from "./audit.ts";
import { MemberAuthService } from "./member-auth.ts";
import { MemberDirectoryService } from "./member-directory.ts";

interface VerifiedToken {
	subject: string;
	subjectKey: string;
	tokenKey: string;
	issuedAt: number;
	expiresAt: string;
	profile: { preferredUsername?: string; displayName?: string; email?: string };
}

export interface OidcMemberGrant extends Omit<VerifiedToken, "subject" | "profile"> {
	member: MemberView;
	boundAt: string;
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const unauthorized = () => new KitError("unauthorized", "企业登录已失效，请重新登录");
const bindingConflict = () => new KitError("conflict", "成员或 Keycloak 用户已绑定，请先解除原绑定");
const onboardingRequired = () =>
	new KitError("forbidden", "请先完成企业账号首次登录", {
		details: { reason: "oidc_onboarding_required" },
	});
const emailClaim = z.email().max(254);
const unbound = () =>
	new KitError("forbidden", "企业账号尚未绑定 Kit 成员，请联系管理员", {
		details: { reason: "member_not_bound" },
		messageKey: "serverErrors.memberNotBound",
	});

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
	private readonly streams = new Map<AbortController, OidcMemberGrant>();

	constructor(
		@Inject(KIT_CONFIG) config: ServerConfig,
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
		return digest(JSON.stringify([this.configured().config.issuer, value]));
	}

	private closeStreams(property: "subjectKey" | "tokenKey", key: string) {
		for (const [controller, token] of this.streams) {
			if (token[property] !== key) continue;
			this.streams.delete(controller);
			controller.abort(unauthorized());
		}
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
			const preferredUsername =
				typeof payload.preferred_username === "string" ? payload.preferred_username.trim() : undefined;
			const name = typeof payload.name === "string" ? payload.name.trim() : undefined;
			const email = payload.email_verified === true ? emailClaim.safeParse(payload.email) : undefined;
			return {
				subject: sub,
				subjectKey: this.keyOf(sub),
				tokenKey: this.keyOf(jti),
				issuedAt: iat * 1000,
				expiresAt: new Date(exp * 1000).toISOString(),
				profile: {
					preferredUsername,
					displayName: toUSVString((name || preferredUsername || "").replaceAll("\u0000", "").slice(0, 32)),
					...(email?.success ? { email: email.data } : {}),
				},
			};
		} catch (error) {
			if (isInvalidToken(error)) return null;
			throw new KitError("provider_error", "暂时无法验证企业登录，请稍后重试", { retryable: true });
		}
	}

	private async requireMember(memberId: string): Promise<MemberView> {
		const member = await this.members.findById(memberId);
		if (member?.status !== "active") throw new KitError("not_found", "成员不存在");
		return member;
	}

	private bindingView(binding: KitOidcMemberBindingsEntity): MemberOidcBinding {
		if (!binding.member_id) throw unbound();
		return {
			issuer: this.configured().config.issuer,
			sub: binding.subject,
			member_id: binding.member_id,
			bound_at: binding.bound_at,
		};
	}

	private bySubject(subjectKey: string) {
		return this.db.read((manager) => manager.findOneBy(KitOidcMemberBindingsEntity, { subject_key: subjectKey }));
	}

	private byMember(memberId: string) {
		const { issuerKey } = this.configured();
		return this.db.read((manager) =>
			manager.findOneBy(KitOidcMemberBindingsEntity, { issuer_key: issuerKey, member_id: memberId }),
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
				.where("binding.issuer_key = :issuerKey AND binding.member_id IN (:...memberIds)", { issuerKey, memberIds })
				.getRawMany<{ member_id: string }>(),
		);
		return new Set(rows.map((row) => row.member_id));
	}

	private isRevoked(tokenKey: string) {
		return this.db.read((manager) => manager.existsBy(KitOidcTokenRevocationsEntity, { token_hash: tokenKey }));
	}

	private async requireToken(token: string) {
		const proof = await this.verify(token);
		if (!proof || (await this.isRevoked(proof.tokenKey))) throw unauthorized();
		return proof;
	}

	private async grant(proof: VerifiedToken, binding: KitOidcMemberBindingsEntity): Promise<OidcMemberGrant> {
		if (!binding.member_id) throw unbound();
		if (proof.issuedAt <= Date.parse(binding.bound_at) && binding.onboarding_token_hash !== proof.tokenKey)
			throw new KitError("unauthorized", "企业令牌签发时间早于绑定，请重新登录", {
				details: { reason: "oidc_token_predates_binding" },
			});
		const member = await this.members.findById(binding.member_id);
		if (member?.status !== "active") throw unbound();
		const { subjectKey, tokenKey, issuedAt, expiresAt } = proof;
		return { subjectKey, tokenKey, issuedAt, expiresAt, member, boundAt: binding.bound_at };
	}

	async resolve(token: string): Promise<OidcMemberGrant> {
		const proof = await this.requireToken(token);
		const binding = await this.bySubject(proof.subjectKey);
		if (!binding) throw onboardingRequired();
		return this.grant(proof, binding);
	}

	async onboard(token: string, input: MemberOidcOnboardingRequest): Promise<MemberAuthView> {
		const proof = await this.requireToken(token);
		const existing = await this.bySubject(proof.subjectKey);
		if (existing) await this.grant(proof, existing);
		const local = input.action === "bind" ? await this.memberAuth.verifyCredentials(input) : undefined;
		if (!existing) {
			// 同一 subject 与同一成员的跨实例竞争都由唯一约束裁决。插入失败时回滚新成员，再读获胜者。
			const raced = new Error("OIDC 绑定并发写入");
			try {
				await this.db.transaction(async () => {
					if (Date.parse(proof.expiresAt) <= Date.now() || (await this.isRevoked(proof.tokenKey))) throw unauthorized();
					const member = local ?? (await this.members.createOidc(proof.profile));
					const inserted = await this.db.insertEntityIfAbsent(KitOidcMemberBindingsEntity, {
						subject_key: proof.subjectKey,
						issuer_key: this.configured().issuerKey,
						member_id: member.member_id,
						subject: proof.subject,
						bound_at: new Date().toISOString(),
						onboarding_token_hash: proof.tokenKey,
					});
					if (!inserted) throw raced;
					await this.audit.append({
						subject: member.member_id,
						action: local ? "members.oidc.bind" : "members.oidc.provision",
						target: member.member_id,
					});
				});
			} catch (error) {
				if (error !== raced) throw error;
			}
		}
		const binding = await this.bySubject(proof.subjectKey);
		if (!binding) throw bindingConflict();
		const { member, expiresAt } = await this.grant(proof, binding);
		if ((local && local.member_id !== member.member_id) || (!local && member.auth_type !== "oidc"))
			throw bindingConflict();
		if (Date.parse(expiresAt) <= Date.now() || (await this.isRevoked(proof.tokenKey))) throw unauthorized();
		return { identity: identityForMember(member), member, expires_at: expiresAt };
	}

	async logout(token?: string) {
		const proof = await this.verify(token);
		if (!proof) return;
		const now = new Date().toISOString();
		await this.db.transaction(async () => {
			await this.db.write((manager) =>
				manager.delete(KitOidcTokenRevocationsEntity, { expires_at: LessThanOrEqual(now) }),
			);
			if (proof.expiresAt > now)
				await this.db.insertEntityIfAbsent(
					KitOidcTokenRevocationsEntity,
					{ token_hash: proof.tokenKey, expires_at: proof.expiresAt },
					["token_hash"],
				);
		});
		this.closeStreams("tokenKey", proof.tokenKey);
	}

	async bindStream(grant: OidcMemberGrant): Promise<AuthStreamBinding> {
		const controller = new AbortController();
		const stream = expiringAuthStream(grant.expiresAt, controller);
		// 先登记，再复核已验证身份，覆盖 HTTP 验证与订阅之间发生的撤销或解绑。
		this.streams.set(controller, grant);
		const close = () => {
			this.streams.delete(controller);
			stream.close();
		};
		try {
			const binding = await this.bySubject(grant.subjectKey);
			if (
				binding?.member_id !== grant.member.member_id ||
				binding.bound_at !== grant.boundAt ||
				(await this.isRevoked(grant.tokenKey))
			)
				throw unauthorized();
			await stream.assertActive();
			return { ...stream, close };
		} catch (error) {
			close();
			throw error;
		}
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
				manager.delete(KitOidcMemberBindingsEntity, { subject_key: subjectKey, member_id: IsNull() }),
			);
			const binding = {
				issuer_key: issuerKey,
				subject_key: subjectKey,
				subject: sub,
				member_id: memberId,
				bound_at: new Date().toISOString(),
				onboarding_token_hash: null,
			};
			if (!(await this.db.insertEntityIfAbsent(KitOidcMemberBindingsEntity, binding))) throw bindingConflict();
			await this.audit.append({ subject: actor, action: "members.oidc.bind", target: memberId });
			return this.bindingView(binding);
		});
	}

	async unbind(memberId: string, actor: string) {
		this.configured();
		await this.requireMember(memberId);
		const binding = await this.db.transaction(async () => {
			const current = await this.byMember(memberId);
			if (!current) return null;
			const result = await this.db.write((manager) =>
				manager.update(
					KitOidcMemberBindingsEntity,
					{ subject_key: current.subject_key, member_id: memberId, bound_at: current.bound_at },
					{ member_id: null, onboarding_token_hash: null },
				),
			);
			if (!result.affected) return null;
			await this.audit.append({ subject: actor, action: "members.oidc.unbind", target: memberId });
			return current;
		});
		if (binding) this.closeStreams("subjectKey", binding.subject_key);
	}
}
