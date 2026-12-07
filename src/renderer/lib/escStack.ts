/**
 * @description 浮层 Esc 仲裁单点:多个浮层并存时仅最后压入(视觉最上层)响应 Esc,一次按键不再多路消费。
 */

interface EscEntry {
  id: number
  onEsc: () => void
}

const stack: EscEntry[] = []
let nextId = 1
let listening = false

function handleKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229)
    return
  const top = stack[stack.length - 1]
  if (!top)
    return
  top.onEsc()
}

/**
 * @description 把浮层的 Esc 处理压入仲裁栈,Esc 仅触发最后压入者的回调。
 * @param onEsc 栈顶响应回调。
 * @returns 退栈函数,卸载时调用。
 * @remarks 栈序按压入先后(≈浮层挂载序);回调内是否 preventDefault/stopPropagation 由消费方决定。
 */
export function pushEscHandler(onEsc: () => void): () => void {
  const entry = { id: nextId++, onEsc }
  stack.push(entry)
  if (!listening) {
    listening = true
    window.addEventListener('keydown', handleKeyDown)
  }
  return () => {
    const index = stack.indexOf(entry)
    if (index >= 0)
      stack.splice(index, 1)
    if (stack.length === 0 && listening) {
      listening = false
      window.removeEventListener('keydown', handleKeyDown)
    }
  }
}
