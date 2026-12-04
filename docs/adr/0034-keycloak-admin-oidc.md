# ADR-0034 共用 Keycloak Client 的管理员登录

状态为已接受。

## 决策

现有机密 Keycloak Client 可登记员工端和 Console 各自的精确回调地址。部署通过
`KIT_OIDC_ADMIN_GROUP`、`KIT_OIDC_USER_GROUP` 与 `KIT_OIDC_ADMIN_REDIRECT_URI` 同时启用该合同。
Keycloak 使用 Group Membership mapper 在 access token 返回 `groups` 完整路径。无组账号和
用户组账号可走员工企业登录，沿用 ADR-0032 的成员绑定、解绑和建号规则。只有管理员组账号
可签发角色为 `admin` 的管理会话。同时属于两组的账号可登录两端。既有 Kit 成员密码登录保持启用。

员工端和管理端共用 PKCE、授权码交换及令牌验证服务，各自保存登录交易、Cookie 与会话标识。
管理会话使用 access token 到期时间，数据库保存 Cookie 凭据的摘要。主动发起企业登录时通过
`prompt=login` 要求 Keycloak 重新验证，再按当前管理员组资格授权。启用后 Console 使用企业登录，
现有管理 Bearer 与只读 auditor 继续用于 API。

## 状态更新：管理员会话期限

本节替代管理会话跟随 Keycloak access token 到期的约定。新管理会话使用与员工端一致的 Kit
期限，空闲 12 小时到期，从登录起最长 7 天。前台操作通过活动接口续期。刷新页面、后台请求和流
读取只检查当前会话。管理员组资格在签发 Kit 会话时校验，已签发会话按 Kit 期限管理。
升级前签发的管理员会话按原到期时间结束，下次企业登录起使用新的期限。

## 主体归属

企业管理主体由已验签的 issuer 和 sub 派生。大版本升级只增加表结构。Console 迁移到当前已认证的企业管理员，
API 可显式指定目标 Keycloak sub。归属转移经预览及一次性确认后执行。本次迁移范围包括可编辑草稿、清理完成的
成功草稿、终态 Operation 和当时已存在的旧主体审计。保留草稿 ID、Operation 内容与原始审计主体。
可编辑批次由新浏览器登记自己的清理凭证。并发变化、运行中的操作和未清理的发布结果须处理后重新规划。

回退服务版本时按[服务端兼容备份恢复流程](../../apps/server/README.md#快速开始)操作。
迁移和部署步骤见[服务端 README](../../apps/server/README.md#console-企业登录)。
