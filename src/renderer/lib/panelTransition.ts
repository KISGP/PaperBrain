/**
 * @description 等待面板本次 CSS 尺寸过渡结束。没有过渡或已取消时也释放等待。
 * @param element 发生尺寸变化的面板。
 * @param property 要跟踪的 CSS 属性。
 * @param complete 完成后的操作。
 * @returns 撤销本次监听，防止快速反向切换时旧回调覆盖新状态。
 */
export function onPanelSettled(element: HTMLElement, property: string, complete: () => void): () => void {
  let active = true
  const frame = requestAnimationFrame(() => {
    const transition = element.getAnimations().find(
      animation => animation instanceof CSSTransition && animation.transitionProperty === property,
    )
    if (!transition) {
      complete()
      return
    }
    const finish = () => {
      if (active)
        complete()
    }
    void transition.finished.then(finish, finish)
  })
  return () => {
    active = false
    cancelAnimationFrame(frame)
  }
}
