// data-dir.mjs — 插件自己的数据目录名，以及从旧包名目录的一次性复制迁移。
//
// 数据都在 $DSH_HOME/dsh-sakurafrp-reworked 下：
//   state.json / gate-password.txt / token.txt / frpc-standalone(.exe)
// 这些是插件私有文件，不是 DSH 的配置；DSH 不限制目录名，由插件自己负责兼容。

import {
  chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync,
} from 'node:fs'
import { join } from 'node:path'

/** 当前版本的插件数据目录名。 */
export const PLUGIN_DATA_DIR_NAME = 'dsh-sakurafrp-reworked'

/**
 * 历史数据目录名，按优先级排列：
 *   - dsh-sakurafrp：改名前的插件（上游原名）
 *   - dsh-natfrp：更早的包名
 */
export const LEGACY_DATA_DIR_NAMES = ['dsh-sakurafrp', 'dsh-natfrp']

/**
 * 把旧数据目录里的普通文件复制到新目录。
 *
 * 设计取舍：
 *   - 只复制，不移动、不删除旧目录。旧版插件可能还在用；回退时数据也还在。
 *   - 新目录已有 state.json 就整体不动，绝不用旧密码/旧隧道覆盖新配置。
 *   - 某个文件在目标已存在则跳过；单个文件失败也不影响其它文件。
 *   - 先写同目录临时文件再 rename，避免中途失败把半截文件当成迁移成功。
 *
 * @param {string} home DSH home（调用方已经用 resolveDshHome 解析）
 * @returns {{ targetDir:string, copied:Array<{name:string,from:string}>, skipped:string[], errors:Array<{name:string,error:string}> }}
 */
export function migrateLegacyDataDir(home) {
  const targetDir = join(home, PLUGIN_DATA_DIR_NAME)
  const copied = []
  const skipped = []
  const errors = []
  try {
    if (existsSync(join(targetDir, 'state.json'))) {
      return { targetDir, copied, skipped, errors }
    }
    for (const legacyName of LEGACY_DATA_DIR_NAMES) {
      const sourceDir = join(home, legacyName)
      let entries
      try { entries = readdirSync(sourceDir, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (!entry.isFile()) continue
        const from = join(sourceDir, entry.name)
        const to = join(targetDir, entry.name)
        if (existsSync(to)) {
          skipped.push(entry.name)
          continue
        }
        let st
        try { st = statSync(from) } catch { continue }
        if (!st.isFile()) continue
        const partial = `${to}.migrating-${process.pid}`
        try {
          mkdirSync(targetDir, { recursive: true })
          try { rmSync(partial, { force: true }) } catch { /* noop */ }
          copyFileSync(from, partial)
          try { chmodSync(partial, st.mode & 0o777) } catch { /* Windows 上 mode 无意义 */ }
          renameSync(partial, to)
          copied.push({ name: entry.name, from: sourceDir })
        } catch (error) {
          try { rmSync(partial, { force: true }) } catch { /* noop */ }
          errors.push({ name: entry.name, error: String(error?.message ?? error) })
        }
      }
    }
  } catch (error) {
    errors.push({ name: '*', error: String(error?.message ?? error) })
  }
  return { targetDir, copied, skipped, errors }
}
