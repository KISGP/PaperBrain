/**
 * @description Excalidraw 画布编辑器（懒加载 chunk）：官方组件包装——中文界面、主题跟随、scene 序列化回调。
 * 重依赖（含字体/多语言）只在本文件 import，配合 ReaderExcalidraw 的 lazy() 实现按标签加载。
 */

import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import { Excalidraw } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'

/**
 * @description initialData prop 的类型（深层类型导出；根入口不 re-export）。
 */
type InitialData = ExcalidrawInitialDataState

interface Props {
  /** 初始 scene 文本（.excalidraw 文件内容；解析失败按空画布处理） */
  sceneText: string
  /** 界面主题（跟随应用深浅） */
  theme: 'light' | 'dark'
  /** scene 变化回调：参数为序列化后的完整 .excalidraw 文本（自动保存链路唯一数据源） */
  onChange: (sceneText: string) => void
}

/**
 * @description excalidraw 画布编辑器：整页填充。
 * @param props.sceneText 初始 scene；解析失败回退空 elements。
 * @param props.theme 应用主题（excalidraw 内建深浅 UI）。
 * @param props.onChange 画布任意变更后触发（含绘制中高频调用，节流在调用方）。
 */
export default function ExcalidrawEditor({ sceneText, theme, onChange }: Props) {
  let initialData: InitialData = { elements: [], appState: {} }
  try {
    const parsed = JSON.parse(sceneText) as Partial<InitialData> | null
    const { collaborators: _collaborators, ...appState } = parsed?.appState ?? {}
    // 粘贴图片的字节存在 scene.files（dataURL），打开必须一并递回组件，否则图片元素找不到内容渲染成空白
    initialData = { elements: parsed?.elements ?? [], appState, files: parsed?.files ?? {} }
  }
  catch {
    /* 场景损坏按空画布打开（文件落盘侧由自动保存覆盖修复） */
  }
  return (
    <div className="h-full">
      <Excalidraw
        langCode="zh-CN"
        theme={theme}
        initialData={initialData}
        onChange={(elements, appState, files) => {
          // collaborators 是运行时 Map，JSON.stringify 会写成普通对象，回灌组件炸内部遍历——落盘前剔除
          const { collaborators: _collaborators, ...persistedAppState } = appState
          onChange(
            JSON.stringify({
              type: 'excalidraw',
              version: 2,
              source: 'PaperBrain',
              elements,
              appState: persistedAppState,
              files,
            }),
          )
        }}
      />
    </div>
  )
}
