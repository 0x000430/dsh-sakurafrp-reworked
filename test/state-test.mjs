// state-test.mjs — 数据目录迁移、真实启动时的旧目录自动迁移、dismiss 持久化。
//
// 当前数据目录是 $DSH_HOME/dsh-sakurafrp-reworked；旧的 dsh-sakurafrp
// 和更早的 dsh-natfrp 如存在，启动时会复制到新目录（不删旧目录/不覆盖新配置）。
const results = []
const rec = (n, p, d = '') => { results.push(p); console.log(`${p ? 'PASS' : 'FAIL'}  ${n}${d ? ' — ' + d : ''}`) }

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { migrateLegacyDataDir, PLUGIN_DATA_DIR_NAME, LEGACY_DATA_DIR_NAMES } from '../data-dir.mjs'

rec('当前数据目录名是 dsh-sakurafrp-reworked', PLUGIN_DATA_DIR_NAME === 'dsh-sakurafrp-reworked')
rec('旧目录按 dsh-sakurafrp → dsh-natfrp 的顺序兼容',
  LEGACY_DATA_DIR_NAMES[0] === 'dsh-sakurafrp' && LEGACY_DATA_DIR_NAMES[1] === 'dsh-natfrp')

const tempDirs = []
const makeTemp = (prefix) => { const d = mkdtempSync(join(tmpdir(), prefix)); tempDirs.push(d); return d }

// ── 全新安装：没有旧目录，不创建任何新数据目录/文件 ──
{
  const empty = makeTemp('state-fresh-')
  const r = migrateLegacyDataDir(empty)
  rec('没有旧目录时不复制任何文件', r.copied.length === 0, `copied=${r.copied.length}`)
  rec('没有旧目录时不创建 dsh-sakurafrp-reworked 目录',
    !existsSync(join(empty, 'dsh-sakurafrp-reworked')))
}

// ── 更早的 dsh-natfrp → 新目录：状态、密码、令牌、frpc 一起复制 ──
const sandbox = makeTemp('state-test-')
const oldDir = join(sandbox, 'dsh-natfrp')
const newDir = join(sandbox, 'dsh-sakurafrp-reworked')
mkdirSync(oldDir, { recursive: true })
writeFileSync(join(oldDir, 'state.json'), JSON.stringify({
  enabled: true,
  tunnelId: '12345',
  gatePort: 3083,
  gatePassword: 'secret-pass',
  dismissedFrpcPrompts: [],
}, null, 2))
writeFileSync(join(oldDir, 'gate-password.txt'), 'secret-pass')
writeFileSync(join(oldDir, 'token.txt'), 'old-token')
writeFileSync(join(oldDir, 'frpc-standalone.exe'), 'fake-frpc-binary')

const migrated = migrateLegacyDataDir(sandbox)
rec('新目录已创建', existsSync(newDir))
rec('state.json 已迁移', existsSync(join(newDir, 'state.json')))
rec('gate-password.txt 已迁移', readFileSync(join(newDir, 'gate-password.txt'), 'utf8') === 'secret-pass')
rec('token.txt 已迁移', readFileSync(join(newDir, 'token.txt'), 'utf8') === 'old-token')
rec('frpc 等其它普通文件也迁移', readFileSync(join(newDir, 'frpc-standalone.exe'), 'utf8') === 'fake-frpc-binary')
rec('复制结果有来源记录', migrated.copied.some((x) => x.name === 'state.json' && x.from === oldDir))

{
  const st = JSON.parse(readFileSync(join(newDir, 'state.json'), 'utf8'))
  rec('enabled 保留', st.enabled === true)
  rec('tunnelId 保留', st.tunnelId === '12345')
  rec('gatePort 保留', st.gatePort === 3083)
  rec('gatePassword 保留（关键：不能丢）', st.gatePassword === 'secret-pass')
}
rec('旧目录未被破坏（关键：不影响旧包/可回退）', existsSync(join(oldDir, 'state.json')))

// ── 已有新版目录状态：不覆盖新配置，也不重新复制旧状态 ──
writeFileSync(join(newDir, 'state.json'), JSON.stringify({ enabled: false, marker: 'newer' }))
const rerun = migrateLegacyDataDir(sandbox)
{
  const st = JSON.parse(readFileSync(join(newDir, 'state.json'), 'utf8'))
  rec('二次迁移不覆盖已存在的新状态', st.marker === 'newer')
  rec('新目录已有 state.json 时直接跳过迁移', rerun.copied.length === 0, `copied=${rerun.copied.length}`)
}

// ── 多个旧目录：dsh-sakurafrp 优先，较旧目录可补缺（但不覆盖已有） ──
{
  const home = makeTemp('state-multi-')
  const previous = join(home, 'dsh-sakurafrp')
  const older = join(home, 'dsh-natfrp')
  mkdirSync(previous, { recursive: true })
  mkdirSync(older, { recursive: true })
  writeFileSync(join(previous, 'state.json'), JSON.stringify({ tunnelId: 'preferred' }))
  writeFileSync(join(older, 'state.json'), JSON.stringify({ tunnelId: 'older' }))
  writeFileSync(join(older, 'token.txt'), 'token-from-older')
  migrateLegacyDataDir(home)
  const target = join(home, 'dsh-sakurafrp-reworked')
  rec('存在多个旧目录时 dsh-sakurafrp 的状态优先',
    JSON.parse(readFileSync(join(target, 'state.json'), 'utf8')).tunnelId === 'preferred')
  rec('较旧目录里缺失的 token 文件可以补齐',
    readFileSync(join(target, 'token.txt'), 'utf8') === 'token-from-older')
  rec('两个旧目录都保留', existsSync(join(previous, 'state.json')) && existsSync(join(older, 'state.json')))
}

// ── 目标缺 state 但已有某文件：不覆盖该文件，仍补齐其余文件 ──
{
  const home = makeTemp('state-existing-file-')
  const previous = join(home, 'dsh-sakurafrp')
  const target = join(home, 'dsh-sakurafrp-reworked')
  mkdirSync(previous, { recursive: true })
  mkdirSync(target, { recursive: true })
  writeFileSync(join(previous, 'state.json'), JSON.stringify({ tunnelId: 'from-old' }))
  writeFileSync(join(previous, 'token.txt'), 'old-token')
  writeFileSync(join(target, 'token.txt'), 'new-token')
  migrateLegacyDataDir(home)
  rec('新目录中已存在的文件不被覆盖', readFileSync(join(target, 'token.txt'), 'utf8') === 'new-token')
  rec('新目录缺失的 state.json 仍会被补齐', JSON.parse(readFileSync(join(target, 'state.json'), 'utf8')).tunnelId === 'from-old')
}

// ── 真实插件启动：旧的 dsh-sakurafrp 数据会被自动发现并使用 ──
{
  const home = makeTemp('state-plugin-start-')
  const previous = join(home, 'dsh-sakurafrp')
  mkdirSync(previous, { recursive: true })
  writeFileSync(join(previous, 'state.json'), JSON.stringify({
    enabled: false, tunnelId: '77777', gatePort: null, dismissedFrpcPrompts: [],
  }))
  writeFileSync(join(previous, 'gate-password.txt'), 'legacy-password')
  process.env.DSH_HOME = home

  const mod = await import('../index.js')
  let handler = null
  const disposers = []
  const ctx = {
    logger: () => ({ info: () => {}, warn: () => {}, error: () => {}, log: () => {} }),
    webServer: { port: 65000, register: ({ handler: h }) => { handler = h; return () => { handler = null } } },
    credentials: { resolve: async () => '', set: async () => {} },
    connection: {},
    timer: {},
    effect: (fn) => { const d = fn?.(); if (typeof d === 'function') disposers.push(d); return () => {} },
    inject: () => {},
    get: () => undefined,
  }
  mod.apply(ctx, {})
  const srv = createServer((req, res) => handler(req, res))
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const body = await (await fetch(`http://127.0.0.1:${srv.address().port}/natfrp/api/state`)).json()
  rec('启动时自动迁移并读取旧 dsh-sakurafrp 的隧道', body?.tunnelId === '77777', `tunnelId=${body?.tunnelId}`)
  rec('迁移后密码仍被识别', body?.gatePasswordConfigured === true)
  rec('旧 dsh-sakurafrp 的 state.json 已复制到新目录',
    existsSync(join(home, 'dsh-sakurafrp-reworked', 'state.json')))
  await new Promise((resolve) => srv.close(resolve))
  for (const d of disposers.reverse()) { try { await d() } catch {} }
}

// ── writeState 合并语义（保持原行为） ──
function makeWriteState(statePath) {
  return (patch) => {
    const read = () => { try { return JSON.parse(readFileSync(statePath, 'utf8')) ?? {} } catch { return {} } }
    const merged = { ...read(), ...patch }
    // 与 index.js 的 writeState 保持一致：访问密码永不落 state.json
    delete merged.gatePassword
    writeFileSync(statePath, JSON.stringify(merged, null, 2))
    return merged
  }
}
{
  const p = join(newDir, 'merge.json')
  writeFileSync(p, JSON.stringify({ enabled: true, tunnelId: '999', gatePassword: 'keep-me' }))
  const write = makeWriteState(p)
  write({ dismissedFrpcPrompts: ['missing::C:\\x\\frpc.exe'] })
  const st = JSON.parse(readFileSync(p, 'utf8'))
  rec('合并写入保留 enabled', st.enabled === true)
  rec('合并写入保留 tunnelId', st.tunnelId === '999')
  rec('合并写入剥掉 gatePassword（密码不落 state.json）', !('gatePassword' in st))
  rec('合并写入添加 dismiss 记录', Array.isArray(st.dismissedFrpcPrompts) && st.dismissedFrpcPrompts.length === 1)
}

for (const d of tempDirs) { try { rmSync(d, { recursive: true, force: true }) } catch {} }

const ok = results.every(Boolean)
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`)
setTimeout(() => process.exit(ok ? 0 : 1), 200)
