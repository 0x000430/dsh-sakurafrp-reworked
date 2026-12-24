// dsh-auto-login-test.mjs — 把新版 DSH 的 entry-url 启动令牌接到密码门网关后，
// 验证「只输插件密码就能自动拿到 DSH 会话」的整条链路（离线假上游）。
//
// 假上游模拟新版 host-authentication-token 的根路径语义：
//   无 token 无 Cookie → 401 登录页；正确 token → 303 + dsh-auth Cookie；Cookie → 200。

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, request as httpRequest } from 'node:http'

const home = mkdtempSync(join(tmpdir(), 'dsh-auto-login-test-'))
process.env.DSH_HOME = home

const results = []
function record(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

const PASSWORD = 'dsh-auto-login-pass'
const TOKEN = 'N'.repeat(43)
const AUTH_COOKIE = `dsh-auth-${'Q'.repeat(43)}`

let loginPageHits = 0
let tokenHits = 0
const upstream = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const cookie = String(req.headers.cookie ?? '')
  const token = url.searchParams.get('token')
  if (token) {
    if (url.pathname === '/' && token === TOKEN) {
      tokenHits += 1
      res.writeHead(303, {
        location: './',
        'set-cookie': `${AUTH_COOKIE}=GOOD; Path=/; HttpOnly; SameSite=Strict`,
      })
      res.end()
      return
    }
    res.writeHead(401, { 'content-type': 'text/plain' })
    res.end('dsh web authentication required')
    return
  }
  if (cookie.includes(`${AUTH_COOKIE}=GOOD`)) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><head><title>FAKE-DSH</title></head><body>app</body></html>')
    return
  }
  // 新版 DSH 的普通未登录根请求：401 + 自带「登录令牌 / 配对码」的登录页。
  loginPageHits += 1
  res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' })
  res.end('<!doctype html><html><body>连接到此 Host：登录令牌 / 申请配对</body></html>')
})
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
const dshPort = upstream.address().port

const gatePort = await new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => {
    const port = probe.address().port
    probe.close(() => resolve(port))
  })
})

const mod = await import('../index.js')
const disposers = []
const eventHandlers = new Map()
let entryEvents = 0
const logger = () => ({ info: () => {}, warn: () => {}, error: () => {}, log: () => {} })

const ctx = {
  logger,
  webServer: {
    port: dshPort,
    register: () => () => {},
  },
  credentials: { resolve: async () => '', set: async () => {} },
  // 模拟新版 DSH：Connection 上不再有 authenticatedUrl。
  connection: {},
  timer: {},
  effect: (fn) => {
    const d = fn?.()
    if (typeof d === 'function') disposers.push(d)
    return () => {}
  },
  inject: () => {},
  get: () => undefined,
  on: (event, handler, options) => {
    if (event === 'webserver/entry-url' && options?.global === true) ctx.sawGlobalOption = true
    if (!eventHandlers.has(event)) eventHandlers.set(event, [])
    eventHandlers.get(event).push(handler)
    return () => {
      const list = eventHandlers.get(event) ?? []
      const i = list.indexOf(handler)
      if (i >= 0) list.splice(i, 1)
    }
  },
  emit: (subject, event, baseUrl, entries) => {
    if (event !== 'webserver/entry-url') return
    entryEvents += 1
    // 故意先调用已注册监听器，再模拟 host-authentication-token 把入口 push 进去：
    // 即使监听器先执行，解析器也应该在 emit 返回后重新吸收同一个数组。
    for (const handler of [...(eventHandlers.get(event) ?? [])]) handler(baseUrl, entries)
    entries.push({ label: 'dsh web', url: `${baseUrl}?token=${TOKEN}`, open: true })
  },
  sawGlobalOption: false,
}

try {
  mod.apply(ctx, { enabled: false, gatePort, gatePassword: PASSWORD })
} catch (error) {
  record('apply() 使用新版入口事件不抛异常', false, String(error?.stack ?? error))
}

async function waitForGate() {
  for (let i = 0; i < 100; i += 1) {
    try {
      await http(gatePort, { path: '/', method: 'GET', headers: { accept: 'text/html', host: 'www.tunnel.nyat.app:12345' } })
      return true
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  return false
}

function http(port, opts, body) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, ...opts }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

const pick = (r, name) => {
  const hit = (r.headers['set-cookie'] ?? []).find((c) => c.startsWith(name + '='))
  return hit ? hit.split(';')[0] : ''
}
const FAKE_HOST = 'www.tunnel.nyat.app:12345'

if (!(await waitForGate())) {
  record('密码门网关启动', false)
} else {
  record('密码门网关启动', true)
  record('注册 webserver/entry-url 时带 global:true', ctx.sawGlobalOption === true)

  const loginBody = `password=${encodeURIComponent(PASSWORD)}`
  const login = await http(gatePort, {
    path: '/__gate/login', method: 'POST',
    headers: {
      host: FAKE_HOST, accept: 'text/html',
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': Buffer.byteLength(loginBody),
    },
  }, loginBody)
  const gateCookie = pick(login, 'natfrp_gate')
  record('只输入 SakuraFrp 密码即可拿到密码门 Cookie', login.status === 302 && Boolean(gateCookie))

  record('此前的请求没有触发 DSH 自带登录页', loginPageHits === 0, `loginPageHits=${loginPageHits}`)

  // 密码门之后第一次打开根页面：网关应主动取新版入口启动令牌，
  // 拼到上游根路径换取 dsh-auth-* Cookie，而不是把 401 登录页交给用户。
  const first = await http(gatePort, {
    path: '/', method: 'GET',
    headers: { host: FAKE_HOST, accept: 'text/html', cookie: gateCookie },
  })
  const dshCookie = pick(first, AUTH_COOKIE)
  record('密码门后首跳自动换取 DSH 会话（303 + dsh-auth）', first.status === 303 && Boolean(dshCookie),
    `status=${first.status} cookie=${Boolean(dshCookie)}`)
  record('自动登录过程中没有出现新版 DSH 登录页', loginPageHits === 0, `loginPageHits=${loginPageHits}`)
  record('网关向新版 DSH 的根地址送出了正确启动令牌', tokenHits === 1, `tokenHits=${tokenHits}`)
  record('按需触发 webserver/entry-url 一次', entryEvents === 1, `entryEvents=${entryEvents}`)

  const second = await http(gatePort, {
    path: '/', method: 'GET',
    headers: {
      host: FAKE_HOST, accept: 'text/html',
      cookie: `${gateCookie}; ${dshCookie}; ${pick(first, 'natfrp_tok')}`,
    },
  })
  record('下一跳带 DSH Cookie 直接进入应用，不再补令牌', second.status === 200 && tokenHits === 1,
    `status=${second.status} tokenHits=${tokenHits}`)
  record('进入应用后仍注入原网关 polyfill', /data-natfrp-polyfill/.test(second.body))
}

for (const d of disposers.reverse()) {
  try { await d() } catch { /* noop */ }
}
upstream.close()

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length) {
  for (const f of failed) console.log(`  FAIL ${f.name}`)
  process.exitCode = 1
}
setTimeout(() => process.exit(failed.length ? 1 : 0), 200)
