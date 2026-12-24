// launch-token.mjs — 从新版 DSH 取得浏览器启动令牌（launch token）。
//
// 旧版 DSH 用 ctx.connection.authenticatedUrl() 直接签发带令牌的入口 URL；
// 新版把认证移到了 @deepseek-ai/dsh-host-authentication-token，改为在
// `webserver/entry-url` 事件里贡献入口 URL。入口 URL 里的 ?token= 仍然是
// Host 进程级启动令牌，可以用来换取当前浏览器的 dsh-auth-* Cookie。
//
// WebApp 只会在就绪时发一次 entry-url，而且插件可能加载得比它晚；因此除了
// 监听事件，还要在缓存为空时主动触发一次事件去收集入口 URL。

/** 取一次失败后，多久内不再主动触发 entry-url 事件（避免每个请求都广播）。 */
const DEFAULT_RETRY_MS = 5000

/**
 * 从一次 entry-url 事件的结果里找出属于 baseUrl 的启动令牌。
 *
 * 只接受「同源、同路径、恰好一个非空 token」的入口，与
 * dsh-client-remote-connection 的 tokenLoginUrl() 保持同一套判据，避免误把
 * 其它插件贡献的 URL 参数当作 DSH 启动令牌。
 */
function tokenFromEntries(baseUrl, entries) {
  let base
  try {
    base = new URL(baseUrl)
  } catch {
    return ''
  }
  for (const entry of entries ?? []) {
    try {
      const url = new URL(entry?.url)
      if (url.origin !== base.origin || url.pathname !== base.pathname) continue
      const values = url.searchParams.getAll('token')
      if (values.length !== 1 || !values[0]) continue
      return values[0]
    } catch {
      // 单个 entry.url 不合法不能影响其余入口。
    }
  }
  return ''
}

/**
 * @param {object} options
 * @param {(baseUrl: string, entries: object[]) => void} [options.requestEntryUrls]
 *   主动触发 webserver/entry-url，并让宿主把入口 push 进 entries。
 * @param {() => number} [options.now] 测试用的时钟。
 * @param {number} [options.retryMs] 取不到时不再主动触发的冷却时间。
 */
export function createLaunchTokenResolver({
  requestEntryUrls,
  now = () => Date.now(),
  retryMs = DEFAULT_RETRY_MS,
} = {}) {
  let cached = ''
  let nextAttemptAt = 0
  let requesting = false
  let lastBaseUrl = ''
  // 事件可能按任意监听器顺序分发；保留数组引用，等所有监听器 push 完后再读一次。
  let lastEntries = null

  function absorb(baseUrl, entries) {
    const token = tokenFromEntries(baseUrl, entries)
    if (token) cached = token
  }

  return {
    /** webserver/entry-url 的监听器。 */
    onEntryUrl(baseUrl, entries) {
      lastBaseUrl = baseUrl
      lastEntries = Array.isArray(entries) ? entries : null
      absorb(baseUrl, lastEntries)
    },

    /**
     * 当前可用的启动令牌；尚未拿到时返回空字符串。
     * 缓存为空就按需主动触发一次 entry-url，冷却期内不重复触发。
     */
    getToken(baseUrl) {
      // 先前被动收到、但当时其它监听器还没 push 完的入口，现在再吸收一次。
      if (lastEntries) absorb(lastBaseUrl || baseUrl, lastEntries)

      if (!cached && !requesting && typeof requestEntryUrls === 'function' && baseUrl
        && now() >= nextAttemptAt) {
        requesting = true
        try {
          const entries = []
          requestEntryUrls(baseUrl, entries)
          lastBaseUrl = baseUrl
          lastEntries = entries
          absorb(baseUrl, entries)
        } catch {
          // 宿主不提供 entry-url 时保持空缓存，由调用方回退旧 API 或停在新版登录页。
        } finally {
          requesting = false
        }
        if (!cached) nextAttemptAt = now() + retryMs
      }

      if (cached) lastEntries = null
      return cached
    },

    /** 仅用于测试：丢弃缓存并允许立即重新探测。 */
    clear() {
      cached = ''
      nextAttemptAt = 0
      lastEntries = null
      lastBaseUrl = ''
    },
  }
}
