// launch-token-test.mjs — 新版 DSH 启动令牌解析器的离线回归用例。
//
// 覆盖三条真实约束：
//   1. 新版 DSH 把带 ?token= 的入口 URL 通过 webserver/entry-url 事件发布；
//      插件没赶上事件时要能按需主动触发收集。
//   2. 事件监听器的执行顺序不固定，入口数组可能在监听之后才被其它监听器填满。
//   3. 只接受同源、同路径、恰好一个 token 的入口，不能误用其它插件贡献的 URL。

import { createLaunchTokenResolver } from '../launch-token.mjs'

const results = []
function record(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

const BASE = 'http://127.0.0.1:45871/'
const TOKEN = 'A'.repeat(43)
const TOKEN2 = 'B'.repeat(43)

// ---------- 按需触发 + 缓存 ----------
{
  let triggers = 0
  const resolver = createLaunchTokenResolver({
    requestEntryUrls(baseUrl, entries) {
      triggers += 1
      entries.push({ label: 'dsh web', url: `${baseUrl}?token=${TOKEN}`, open: true })
    },
  })
  const first = resolver.getToken(BASE)
  record('按需触发 entry-url 后取到启动令牌', first === TOKEN, `got=${first.slice(0, 6)}…`)
  const second = resolver.getToken(BASE)
  record('令牌有缓存，后续请求不重复广播事件', second === TOKEN && triggers === 1, `triggers=${triggers}`)
}

// ---------- 被动事件先触发、贡献者后补入口 ----------
{
  let triggers = 0
  const resolver = createLaunchTokenResolver({
    requestEntryUrls() { triggers += 1 },
  })
  const entries = []
  resolver.onEntryUrl(BASE, entries) // 此刻另一个监听器尚未 push
  entries.push({ label: 'dsh web', url: `${BASE}?token=${TOKEN}` })
  const token = resolver.getToken(BASE)
  record('监听时入口尚未 push 完，读取时仍能吸收到令牌', token === TOKEN && triggers === 0, `triggers=${triggers}`)
}

// ---------- 过滤非同源、错误路径、多个 token ----------
{
  const resolver = createLaunchTokenResolver({
    requestEntryUrls(_baseUrl, entries) {
      entries.push(
        { url: 'https://evil.example/?token=BAD' },
        { url: `${BASE}other?token=BAD` },
        { url: `${BASE}?token=${TOKEN}&token=SECOND` },
        { url: 'not a url' },
        { url: `${BASE}?token=${TOKEN2}` },
      )
    },
  })
  record('只接受同源同路径且唯一 token 的入口', resolver.getToken(BASE) === TOKEN2)
}

// ---------- 事件返回新令牌可覆盖旧缓存（Host 重载等场景） ----------
{
  const resolver = createLaunchTokenResolver({
    requestEntryUrls() { throw new Error('不应主动触发') },
  })
  resolver.onEntryUrl(BASE, [{ url: `${BASE}?token=${TOKEN}` }])
  const before = resolver.getToken(BASE)
  resolver.onEntryUrl(BASE, [{ url: `${BASE}?token=${TOKEN2}` }])
  const after = resolver.getToken(BASE)
  record('后续 entry-url 事件带来的新令牌覆盖旧缓存', before === TOKEN && after === TOKEN2)
}

// ---------- 取不到时返回空、冷却后才重试 ----------
{
  let clock = 1_000
  let triggers = 0
  const resolver = createLaunchTokenResolver({
    requestEntryUrls() { triggers += 1 },
    now: () => clock,
    retryMs: 5_000,
  })
  record('没有可用入口时返回空字符串', resolver.getToken(BASE) === '')
  record('同一次冷却窗口内不重复广播', resolver.getToken(BASE) === '' && triggers === 1, `triggers=${triggers}`)
  clock += 5_001
  resolver.getToken(BASE)
  record('冷却结束后允许再次探测', triggers === 2, `triggers=${triggers}`)
}

// ---------- 宿主没有事件/参数缺失时不崩 ----------
{
  const resolver = createLaunchTokenResolver()
  record('没有 requestEntryUrls 时安全返回空', resolver.getToken(BASE) === '')
  record('空 baseUrl 不触发请求', resolver.getToken('') === '')
  resolver.onEntryUrl(BASE, null)
  record('畸形的 entries 不抛异常', resolver.getToken(BASE) === '')
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length) {
  for (const f of failed) console.log(`  FAIL ${f.name}`)
  process.exitCode = 1
}
