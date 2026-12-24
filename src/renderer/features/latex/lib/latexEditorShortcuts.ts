import { latexMonacoKey, latexNativeKeys, latexShortcutPlatform } from '@renderer/features/latex/lib/latexShortcutKeys'
import { logger } from '@renderer/lib/logger'
import { defaultLatexShortcut, effectiveLatexShortcut, LATEX_SHORTCUT_ACTIONS, type LatexShortcutDiff, type LatexShortcutId } from '@shared/lib/latexShortcuts'
import * as monaco from 'monaco-editor'
import toast from 'react-hot-toast'

interface SnippetController extends monaco.editor.IEditorContribution {
  insert: (template: string) => void
}

const LATEX_CONTEXT_MENU_ORDER: Partial<Record<LatexShortcutId, number>> = {
  bold: 1,
  italic: 2,
  inlineMath: 3,
  equation: 4,
  cite: 5,
  ref: 6,
}

function snippetText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\$/g, '\\$').replace(/\}/g, '\\}')
}

function insertion(id: LatexShortcutId): string | null {
  const selected = `\${1:$TM_SELECTED_TEXT}`
  const wrap = (before: string, after: string) => snippetText(before) + selected + snippetText(after)
  switch (id) {
    case 'bold': return wrap('\\textbf{', '}')
    case 'italic': return wrap('\\textit{', '}')
    case 'inlineMath': return wrap('$', '$')
    case 'equation': return wrap('\\begin{equation}\n', '\n\\end{equation}')
    case 'section': return wrap('\\section{', '}')
    case 'subsection': return wrap('\\subsection{', '}')
    case 'cite': return wrap('\\cite{', '}')
    case 'ref': return wrap('\\ref{', '}')
    case 'environment':
      return [
        snippetText('\\begin{'),
        `\${1:environment}`,
        snippetText('}\n'),
        `\${2:$TM_SELECTED_TEXT}`,
        snippetText('\n\\end{'),
        '$1',
        snippetText('}'),
      ].join('')
    default: return null
  }
}

/**
 * @description 在当前编辑器中注册 LaTeX 快捷键和菜单命令，释放时恢复 Monaco 默认绑定。
 * @param editor 当前源码编辑器。
 * @param diff 用户配置的键位差异。
 * @returns 释放本次注册的规则和动作。
 */
export function registerLatexEditorShortcuts(editor: monaco.editor.IStandaloneCodeEditor, diff: LatexShortcutDiff): () => void {
  const platform = latexShortcutPlatform()
  const disposables: monaco.IDisposable[] = []
  const native = latexNativeKeys(platform)
  const when = `editorId == '${editor.getId()}' && editorTextFocus`
  const disabledKeys = new Set<string>()
  for (const action of LATEX_SHORTCUT_ACTIONS) {
    if (!('command' in action) || !Object.hasOwn(diff, action.id))
      continue
    disabledKeys.add(defaultLatexShortcut(action.id, platform))
    for (const rule of native) {
      if (rule.command === action.command)
        disabledKeys.add(rule.key)
    }
  }
  if (disabledKeys.size) {
    disposables.push(monaco.editor.addKeybindingRules([...disabledKeys].map(key => ({
      keybinding: latexMonacoKey(key, platform),
      command: null,
      when,
    }))))
  }
  for (const action of LATEX_SHORTCUT_ACTIONS) {
    if ('command' in action && !Object.hasOwn(diff, action.id))
      continue
    const key = effectiveLatexShortcut(diff, action.id, platform)
    const menuOrder = LATEX_CONTEXT_MENU_ORDER[action.id]
    if (!key && menuOrder === undefined)
      continue
    const keybindings: number[] = []
    if (key)
      keybindings.push(latexMonacoKey(key, platform))
    disposables.push(editor.addAction({
      id: `latex-shortcut-${action.id}`,
      label: action.label,
      keybindings,
      ...(menuOrder !== undefined && {
        contextMenuGroupId: '2_latex',
        contextMenuOrder: menuOrder,
        precondition: '!editorReadonly',
      }),
      run: () => {
        if ('command' in action) {
          editor.trigger('latex-shortcuts', action.command, null)
          return
        }
        const snippet = insertion(action.id)
        const controller = editor.getContribution<SnippetController>('snippetController2')
        if (!snippet || !controller) {
          logger().error('[latex-shortcuts] 无法插入 LaTeX 模板。', action.id)
          toast.error('无法插入 LaTeX 模板')
          return
        }
        controller.insert(snippet)
      },
    }))
  }
  return () => {
    for (const disposable of disposables.reverse())
      disposable.dispose()
  }
}
