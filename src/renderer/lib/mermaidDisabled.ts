/**
 * @description Mermaid 转换入口在此应用中不可用。
 * @returns 拒绝 Mermaid 图表转换请求。
 */
export function parseMermaidToExcalidraw(): Promise<never> {
  return Promise.reject(new Error('Mermaid 图表转换未包含在此版本中。'))
}
