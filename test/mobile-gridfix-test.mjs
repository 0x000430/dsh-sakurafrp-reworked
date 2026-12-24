// mobile-gridfix-test.mjs — 2026-12-24 回归：gridfix 不能误删 dsh-pocket 的移动端布局。
//
// dsh-pocket 的 mobile.css 故意把 frame 的列改为 `1fr 0 0`，并在同一张表里
// 用 `_centerCol { grid-column: 1 }` 把主内容放到第 1 列。旧 gridfix 只删前者，
// 留下后者，主内容宽 0 —— 会话列表可见，点进会话后空白。这里用最小 CSSOM
// 假对象直接执行网关注入的那段脚本，验证「有用的配套规则整张跳过，旧 bug 仍修」。

import vm from 'node:vm'
import { POLYFILL_HTML } from '../gate.mjs'

const results = []
function record(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

const match = POLYFILL_HTML.match(/<script data-natfrp-gridfix="1">([\s\S]*?)<\/script>/)
const script = match?.[1] ?? ''
record('网关注入的 gridfix 脚本存在', Boolean(script))

const style = (props) => ({ getPropertyValue: (name) => props[name] ?? '' })
const rule = (selectorText, props = {}) => ({ selectorText, style: style(props) })
const list = (items) => {
  items.deleteRule = function deleteRule(i) { return this.splice(i, 1)[0] }
  return items
}
const gridRule = () => rule('[data-mobile-nav="frame"]', {
  'grid-template-columns': 'minmax(0, 1fr) 0px 0px',
})
const centerGuard = () => rule('[data-mobile-nav="frame"] [class*="_centerCol"]', {
  'grid-column': '1',
})
const sheet = (plugin, rules) => ({
  ownerNode: { dataset: plugin ? { plugin } : {} },
  cssRules: list(rules),
})

// 旧 bug：没有配套的 centerCol 规则，仍应摘除错误声明。
const legacy = sheet('dsh-web-mobile', [gridRule()])
// dsh-pocket：同一张表里既有 1fr 轨道，又有把 centerCol 拉回第 1 列的规则。
const pocket = sheet('@dsh-external/dsh-mobile-nav', [{
  cssRules: list([gridRule(), centerGuard()]),
}])
// 即使别的插件没有设置 dsh-pocket 的 data-plugin，只要自带配套规则也不该删。
const otherWithGuard = sheet('other-mobile-plugin', [gridRule(), centerGuard()])
// 普通样式表不动。
const normal = sheet('other', [rule('.unrelated', { 'grid-template-columns': '1fr' })])

if (script) {
  try {
    vm.runInNewContext(script, {
      document: {
        styleSheets: [legacy, pocket, otherWithGuard, normal],
        readyState: 'complete',
        documentElement: {},
        addEventListener() {},
      },
      MutationObserver: class { observe() {} disconnect() {} },
    })
    record('旧 dsh-web-mobile 的错误 grid 声明仍被摘除', legacy.cssRules.length === 0,
      `left=${legacy.cssRules.length}`)
    record('dsh-pocket 的 grid 与配套 centerCol 规则都完整保留',
      pocket.cssRules[0].cssRules.length === 2,
      `left=${pocket.cssRules[0].cssRules.length}`)
    record('dsh-pocket 的 grid 轨道未被改动',
      pocket.cssRules[0].cssRules[0]?.style.getPropertyValue('grid-template-columns') === 'minmax(0, 1fr) 0px 0px')
    record('其它样式表若自带 centerCol 配套规则也整张跳过',
      otherWithGuard.cssRules.length === 2,
      `left=${otherWithGuard.cssRules.length}`)
    record('普通样式表不受影响', normal.cssRules.length === 1)
  } catch (error) {
    record('gridfix 脚本可在最小 CSSOM 环境执行', false, String(error?.stack ?? error).slice(0, 500))
  }
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length) {
  for (const f of failed) console.log(`  FAIL ${f.name}`)
  process.exitCode = 1
}
