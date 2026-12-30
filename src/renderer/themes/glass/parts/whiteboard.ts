export const FloatingSelectionToolbar = {
  container: 'glass:gap-1 glass:p-1',
  container2: 'glass:mt-1',
}

export const Whiteboard = {
  container: 'glass:gap-2 glass:px-10',
  container2: 'glass:text-base glass:text-text',
  hint: 'glass:text-sm glass:text-faint',
}

export const WhiteboardCanvas = {
  DropdownMenuContent: 'glass:rounded-xl glass:border glass:border-panel-border glass:bg-panel glass:p-2 glass:shadow-pb-float',
  container: 'glass:gap-1',
  DropdownMenuItem: 'glass:size-8 glass:rounded-md glass:outline-none glass:data-highlighted:bg-hover',
  spanBgHairline: 'glass:mx-0.5 glass:bg-hairline',
  input: 'glass:rounded-md glass:border glass:border-hairline glass:bg-panel glass:px-2 glass:text-xs glass:text-text glass:outline-none glass:focus:border-accent',
  buttonTextDangerText: 'glass:text-danger-text',
  pbWhiteboard: 'glass:bg-win glass:outline-none',
  ReactFlow: 'glass:bg-transparent',
  container2: 'glass:gap-1 glass:p-1',
  container3: 'glass:p-1',
  hint: 'glass:text-sm glass:text-faint',
  container4: 'glass:rounded-lg glass:border glass:border-hairline glass:bg-panel glass:p-1 glass:shadow-pb-float',
}

export const WhiteboardCard = {
  container: 'glass:gap-[0.7rem] glass:p-4 glass:[&>span]:rounded-full glass:[&>span]:bg-[color-mix(in_srgb,var(--color-muted)_16%,transparent)]',
  panel: 'glass:bg-panel glass:text-xs glass:text-muted',
  cardShadowClass: 'glass:shadow-[0_0_0_2px_var(--pb-whiteboard-card-highlight-color),var(--shadow-pb-float)]',
  cardShadowClass2: 'glass:shadow-[0_0_0_1px_var(--pb-whiteboard-card-highlight-color),var(--shadow-pb-float)]',
  cardShadowClass3: 'glass:shadow-[0_0_0_2px_var(--color-accent),var(--shadow-pb-float)]',
  cardShadowClass4: 'glass:shadow-pb-float',
  pbWhiteboardCard: 'glass:rounded-xl glass:border glass:border-hairline glass:bg-panel glass:text-text',
  container2: 'glass:data-[border-style=dashed]:border-dashed glass:data-[border-style=none]:border-solid glass:data-[border-style=solid]:border-solid',
  MarkdownCardInput: 'glass:px-4 glass:py-3 glass:text-sm glass:leading-6',
}

export const WhiteboardEdge = {
  input: 'glass:rounded-[0.4rem] glass:border glass:border-accent-line glass:bg-panel glass:px-[0.45rem] glass:py-[0.2rem] glass:text-xs glass:leading-5 glass:text-text glass:outline-none glass:focus:border-accent',
}

export const WhiteboardGroup = {
  pbWhiteboardGroup: 'glass:rounded-2xl glass:border glass:border-[color-mix(in_srgb,var(--color-accent)_60%,var(--color-hairline))] glass:bg-[color-mix(in_srgb,var(--color-accent)_4%,transparent)] glass:transition-[border-shape] glass:duration-220 glass:ease-in-out glass:data-[border-style=dashed]:border-dashed glass:data-[border-style=none]:border-solid glass:data-[border-style=solid]:border-solid glass:app-motion-reduce:transition-none',
  heading: 'glass:truncate glass:text-xs glass:font-semibold glass:text-muted',
  container: 'glass:text-2xl',
  input: 'glass:bg-transparent glass:text-xs glass:font-semibold glass:text-muted glass:outline-none',
  button: 'glass:size-(--pb-whiteboard-group-delete-size) glass:scale-[0.86] glass:rounded-full glass:border-2 glass:border-panel glass:bg-[color-mix(in_srgb,var(--color-danger-text)_12%,var(--color-panel))] glass:p-0 glass:text-danger-text glass:opacity-0 glass:shadow-pb-float glass:transition-[opacity,scale,visibility] glass:delay-220 glass:duration-220 glass:ease-in-out glass:hover:bg-danger-text glass:hover:text-panel glass:focus-visible:outline-2 glass:focus-visible:outline-offset-2 glass:focus-visible:outline-accent-line glass:data-[visible=true]:scale-100 glass:data-[visible=true]:opacity-100 glass:data-[visible=true]:delay-0 glass:app-motion-reduce:transition-none',
}

export const WhiteboardGuides = {
  divBg: 'glass:bg-[repeating-linear-gradient(to_bottom,var(--color-accent)_0_5px,transparent_5px_9px)]',
  divBgAccent: 'glass:bg-accent',
  divBg2: 'glass:bg-[repeating-linear-gradient(to_right,var(--color-accent)_0_5px,transparent_5px_9px)]',
  divBgAccent2: 'glass:bg-accent glass:[&>span]:rounded-full glass:[&>span]:border glass:[&>span]:border-accent glass:[&>span]:bg-panel glass:[&>span]:leading-none glass:[&>span]:font-semibold glass:[&>span]:text-accent',
}

export const WhiteboardSearch = {
  container: 'glass:p-2',
  container2: 'glass:gap-1.5',
  Search: 'glass:ml-2 glass:text-muted',
  input: 'glass:bg-transparent glass:px-1 glass:text-sm glass:text-text glass:outline-none glass:placeholder:text-faint',
  divBorderT: 'glass:border-t glass:border-hairline glass:px-2 glass:py-1.5 glass:text-xs glass:text-muted',
  FolderPlus: 'glass:text-muted',
  FilePlus2: 'glass:text-muted',
  label: 'glass:truncate',
}

export const WhiteboardZoomControls = {
  container: 'glass:gap-0.5 glass:px-0.5',
  output: 'glass:px-2 glass:text-xs glass:font-medium glass:text-muted glass:tabular-nums',
  spanBgHairline: 'glass:mx-0.5 glass:bg-hairline',
}

export const constants = {
  WHITEBOARDTOOLCLASS: 'glass:size-8 glass:rounded-[0.45rem] glass:border-0 glass:bg-transparent glass:text-muted glass:hover:bg-hover glass:hover:text-text glass:aria-pressed:bg-[color-mix(in_srgb,var(--color-accent)_14%,var(--color-panel))] glass:aria-pressed:text-accent glass:focus-visible:outline-2 glass:focus-visible:outline-accent-line glass:focus-visible:outline-offset-1 glass:disabled:opacity-40',
  WHITEBOARDMENUITEMCLASS: 'glass:gap-[0.55rem] glass:rounded-[0.4rem] glass:border-0 glass:bg-transparent glass:px-[0.55rem] glass:text-[0.8rem] glass:text-text glass:hover:bg-hover glass:focus-visible:outline-2 glass:focus-visible:outline-accent-line glass:focus-visible:outline-offset-1',
  WHITEBOARDCOLORCLASS: 'glass:size-[1.05rem] glass:rounded-full glass:border glass:border-[color-mix(in_srgb,var(--color-text)_18%,transparent)] glass:hover:outline-2 glass:hover:outline-accent-line glass:hover:outline-offset-2',
  WHITEBOARDCOLORCLEARCLASS: 'glass:size-[0.85rem] glass:rounded-full glass:border glass:border-muted glass:bg-[linear-gradient(135deg,transparent_45%,var(--color-danger-text)_46%,var(--color-danger-text)_54%,transparent_55%)]',
  WHITEBOARDMARKDOWNCLASS: 'glass:[&>:first-child]:mt-0 glass:[&>:last-child]:mb-0 glass:[&_p]:my-[0.45rem]',
  WHITEBOARDMARKDOWNCLASS2: 'glass:[&_h1]:my-[0.7rem] glass:[&_h1]:mb-[0.4rem] glass:[&_h1]:text-[1.25rem] glass:[&_h1]:font-[650] glass:[&_h1]:leading-[1.3]',
  WHITEBOARDMARKDOWNCLASS3: 'glass:[&_h2]:my-[0.7rem] glass:[&_h2]:mb-[0.4rem] glass:[&_h2]:text-[1.1rem] glass:[&_h2]:font-[650] glass:[&_h2]:leading-[1.3]',
  WHITEBOARDMARKDOWNCLASS4: 'glass:[&_h3]:my-[0.7rem] glass:[&_h3]:mb-[0.4rem] glass:[&_h3]:text-[0.95rem] glass:[&_h3]:font-[650] glass:[&_h3]:leading-[1.3]',
  WHITEBOARDMARKDOWNCLASS5: 'glass:[&_h4]:my-[0.7rem] glass:[&_h4]:mb-[0.4rem] glass:[&_h4]:text-[0.95rem] glass:[&_h4]:font-[650] glass:[&_h4]:leading-[1.3]',
  WHITEBOARDMARKDOWNCLASS6: 'glass:[&_h5]:my-[0.7rem] glass:[&_h5]:mb-[0.4rem] glass:[&_h5]:text-[0.95rem] glass:[&_h5]:font-[650] glass:[&_h5]:leading-[1.3]',
  WHITEBOARDMARKDOWNCLASS7: 'glass:[&_h6]:my-[0.7rem] glass:[&_h6]:mb-[0.4rem] glass:[&_h6]:text-[0.95rem] glass:[&_h6]:font-[650] glass:[&_h6]:leading-[1.3]',
  WHITEBOARDMARKDOWNCLASS8: 'glass:[&_ul]:my-[0.45rem] glass:[&_ul]:pl-[1.3rem] glass:[&_ol]:my-[0.45rem] glass:[&_ol]:pl-[1.3rem]',
  WHITEBOARDMARKDOWNCLASS9: 'glass:[&_blockquote]:my-[0.6rem] glass:[&_blockquote]:border-l-2 glass:[&_blockquote]:border-accent-line glass:[&_blockquote]:pl-3 glass:[&_blockquote]:text-muted',
  WHITEBOARDMARKDOWNCLASS10: 'glass:[&_pre]:my-2 glass:[&_pre]:rounded glass:[&_pre]:bg-hover glass:[&_pre]:p-[0.6rem] glass:[&_pre]:font-pb-mono',
  WHITEBOARDMARKDOWNCLASS11: 'glass:[&_code]:rounded glass:[&_code]:bg-hover glass:[&_code]:px-[0.22rem] glass:[&_code]:py-[0.08rem] glass:[&_code]:font-pb-mono glass:[&_pre_code]:bg-transparent glass:[&_pre_code]:p-0',
  WHITEBOARDMARKDOWNCLASS12: 'glass:[&_hr]:my-[0.7rem] glass:[&_hr]:border-0 glass:[&_hr]:border-t glass:[&_hr]:border-hairline glass:[&_table]:border-collapse',
  WHITEBOARDMARKDOWNCLASS13: 'glass:[&_th]:border glass:[&_th]:border-hairline glass:[&_th]:px-2 glass:[&_th]:py-1 glass:[&_td]:border glass:[&_td]:border-hairline glass:[&_td]:px-2 glass:[&_td]:py-1',
  WHITEBOARDMARKDOWNCLASS14: 'glass:[&_th]:bg-hover glass:[&_a]:text-accent glass:[&_a]:underline glass:[&_a]:underline-offset-2',
}
