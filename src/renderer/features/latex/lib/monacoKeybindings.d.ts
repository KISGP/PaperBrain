declare module 'monaco-editor/platform/keybinding/common/keybindingsRegistry.js' {
  /**
   * @description Monaco 内置键位注册表，仅用于读取默认键位。
   */
  export const KeybindingsRegistry: {
    getDefaultKeybindings: () => unknown[]
  }
}
