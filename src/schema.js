/**
 * Config schema for the `NexAudit-CatPawStudio` plugin row.
 *
 * DSH derives the configuration form in 【设置】 from this schema:
 * - every field is `.extra('volatile', true)` → editable live, no plugin remount,
 *   and the Host hands each field to `apply()` as a long-lived `{ get() }` reference;
 * - `apiKey` is `.role('secret')` → kept out of the browser-facing settings
 *   payload (`secrets: [{ path: ['apiKey'], set }]`), written through a path op.
 *
 * The schema must declare *every* field the plugin reads: the Loader parses the
 * profile patch through it and `simplify()`s the parsed value back into the
 * patch, so an undeclared field would be dropped on the next save.
 *
 * Value constraints live here too, so a bad value is rejected before it is
 * persisted into the profile patch (instead of only later by `resolveConfig`,
 * which would fail the whole plugin load). Defaults come from `DEFAULTS` in
 * `config.js`, the single source of truth.
 */
import z from '@deepseek-ai/schemastery'

import { DEFAULTS } from './config.js'

/** Mark a field editable from the settings page without remounting the plugin. */
function live(schema) {
  return schema.extra('volatile', true)
}

export const Config = z.object({
  baseUrl: live(z.string()
    .pattern(/^https?:\/\/[^\s/]+/i)
    .description('1024 平台地址，默认 https://1024.sankuai.com')
    .default(DEFAULTS.baseUrl)),
  apiKey: live(z.string()
    .role('secret')
    .description('1024 API Key（rmk_ 开头），在 1024 管理台的渠道接入 / OpenApi 生成')),
  channelKey: live(z.union(['', 'openapi', 'dx'])
    .description('渠道标识：openapi 使用独立 OpenAPI 渠道；dx 或留空为默认渠道')
    .default(DEFAULTS.channelKey)),
  timeoutMs: live(z.number()
    .min(1)
    .description('单次 SSE 调用的最长等待时间（毫秒），默认 300000')
    .default(DEFAULTS.timeoutMs)),
  includeReasoning: live(z.boolean()
    .description('是否请求 1024 返回 reasoning 内容（工具/ACP 收进 thinking；侧边对话还需开启 includeThinking 才展示）')
    .default(DEFAULTS.includeReasoning)),
  includeThinking: live(z.boolean()
    .description('是否收集 1024 的 thinking / reasoning 内容（工具/ACP 收进 thinking；侧边对话中控制是否展示思考块）')
    .default(DEFAULTS.includeThinking)),
  useSsoAuthCredential: live(z.boolean()
    .description('是否用 dsh-sso-mt 换取员工 AT 并随 1024 请求发送以减少 CIBA 授权。默认关闭；仅对 BootTicket / Token Exchange 沙箱模板生效；开启后取票失败会省略票据并提示一次，退回 1024 的 CIBA 链路')
    .default(DEFAULTS.useSsoAuthCredential)),
  conversationId: live(z.string()
    .description('可选的默认会话 ID；留空时直接使用当前 DSH 会话 ID 作为 1024 会话 ID，之后同一 DSH 对话自动沿用；填写后优先于 DSH 会话 ID')
    .default(DEFAULTS.conversationId)),
})
