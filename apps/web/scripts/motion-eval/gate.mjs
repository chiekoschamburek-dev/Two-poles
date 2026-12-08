/**
 * 真实视频评测的门禁判定。任何素材执行失败、缺少真值或 gate 维度不是明确的 true，
 * 都不能算通过；返回结构供脚本打印原因并设置非零退出码。
 */
export function evaluateGate(results) {
  const errored = results.filter(row => typeof row.error === 'string' && row.error)
  const invalid = results.filter(
    row =>
      typeof row.error !== 'string' &&
      (row.hasTruth !== true || !row.gate || Object.values(row.gate).some(hit => hit !== true))
  )
  return {
    passed: errored.length === 0 && invalid.length === 0,
    errored,
    invalid
  }
}

export function describeGateFailures(verdict) {
  const lines = []
  for (const row of verdict.errored) lines.push(`  ${row.clip}: 执行失败：${row.error}`)
  for (const row of verdict.invalid) {
    if (row.hasTruth !== true) {
      lines.push(`  ${row.clip}: 缺少真值标注`)
      continue
    }
    const bad = Object.entries(row.gate ?? {})
      .filter(([, hit]) => hit !== true)
      .map(([key, hit]) => `${key}=${hit === null ? '缺真值' : '未命中'}`)
    lines.push(`  ${row.clip}: ${bad.join(', ') || '缺少 gate 结果'}`)
  }
  return lines
}
