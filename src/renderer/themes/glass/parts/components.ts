export const Badge = {
  badgeVariants: 'glass:gap-1 glass:rounded-full glass:px-1.5 glass:text-2xs glass:font-medium glass:[&_svg]:size-3',
  default: 'glass:bg-accent glass:text-white',
  secondary: 'glass:bg-chipbg glass:text-muted',
  destructive: 'glass:bg-danger glass:text-white',
  outline: 'glass:border glass:border-panel-border glass:text-muted',
  ghost: 'glass:bg-hover glass:text-text',
  link: 'glass:text-accent glass:underline',
}

export const Button = {
  base: 'glass:gap-1.5 glass:transition-all glass:outline-none glass:focus-visible:ring-2 glass:focus-visible:ring-accent-line glass:focus-visible:ring-inset glass:disabled:opacity-50',
  primary: 'glass:border-0 glass:bg-primary glass:text-primary-text glass:hover:brightness-105',
  ghost: 'glass:border-0 glass:bg-transparent glass:text-muted glass:hover:bg-hover glass:hover:text-text',
  destructive: 'glass:border-0 glass:bg-danger glass:text-white glass:hover:bg-danger-hover',
  regularSize: 'glass:rounded-(--control-radius) glass:px-3 glass:text-base glass:[&_svg]:size-4',
  sm: 'glass:rounded-(--control-radius) glass:px-2.5 glass:text-sm glass:[&_svg]:size-3.5',
  xs: 'glass:gap-1 glass:rounded-(--small-control-radius) glass:px-2 glass:text-xs glass:[&_svg]:size-3',
  lg: 'glass:rounded-(--control-radius) glass:px-4 glass:text-md glass:[&_svg]:size-4',
  icon: 'glass:rounded-(--small-control-radius) glass:[&_svg]:size-4',
  iconSm: 'glass:rounded-(--small-control-radius) glass:[&_svg]:size-3.5',
  iconXs: 'glass:rounded-(--small-control-radius) glass:[&_svg]:size-3',
  icon2xs: 'glass:rounded-(--small-control-radius) glass:[&_svg]:size-3',
}

export const Checkbox = {
  label: 'glass:size-3.5',
  input: 'glass:rounded glass:border glass:border-panel-border glass:bg-panel glass:transition-colors glass:checked:border-accent glass:checked:bg-accent glass:focus-visible:ring-2 glass:focus-visible:ring-accent-line glass:disabled:opacity-50',
  Check: 'glass:text-white glass:opacity-0 glass:peer-checked:opacity-100',
}

export const Chip = {
  default: 'glass:px-3 glass:py-1',
  xs: 'glass:gap-1 glass:px-2.5 glass:py-0.5 glass:text-xs',
  action: 'glass:truncate glass:rounded-full glass:border',
  ButtonBorderAccentLine: 'glass:border-accent-line glass:bg-selected',
  ButtonBorderChipborder: 'glass:border-chipborder glass:bg-chipbg glass:hover:bg-hover',
  action2: 'glass:opacity-60 glass:hover:opacity-80',
}

export const Divider = {
  divBgHairline: 'glass:bg-hairline',
}

export const Drawer = {
  DialogOverlay: 'glass:bg-black/30 glass:data-[state=closed]:animate-pb-drawer-overlay-exit glass:data-[state=open]:animate-pb-drawer-overlay-enter',
  bottom: 'glass:rounded-(--surface-radius) glass:border',
  left: 'glass:rounded-(--surface-radius) glass:border',
  right: 'glass:rounded-(--surface-radius) glass:border',
  top: 'glass:rounded-(--surface-radius) glass:border',
  DialogContent: 'glass:border-hairline glass:bg-panel glass:text-text glass:shadow-pb-float glass:outline-none glass:data-[state=closed]:animate-pb-drawer-content-exit glass:data-[state=open]:animate-pb-drawer-content-enter',
  divBorderB: 'glass:gap-1.5 glass:border-b glass:border-hairline glass:px-4 glass:py-3',
  divBorderT: 'glass:mt-auto glass:gap-2 glass:border-t glass:border-hairline glass:px-4 glass:py-3',
  DialogTitle: 'glass:text-lg glass:leading-none glass:font-semibold glass:tracking-tight',
  DialogDescription: 'glass:text-sm glass:text-muted',
}

export const EmptyHint = {
  container: 'glass:rounded-md glass:border glass:border-panel-border glass:bg-panel glass:px-3 glass:py-4 glass:text-sm glass:text-faint',
  buttonBorder0: 'glass:ml-2 glass:rounded glass:border-0 glass:bg-transparent glass:px-1 glass:text-xs glass:text-accent glass:hover:underline',
}

export const InfoTip = {
  hint: 'glass:text-faint glass:transition-colors glass:outline-none glass:hover:text-muted glass:focus-visible:text-accent',
  container: 'glass:rounded-md glass:bg-text glass:px-2.5 glass:py-2 glass:text-sm glass:leading-[1.55] glass:font-normal glass:text-panel glass:shadow-lg',
}

export const Input = {
  inputVariants: 'glass:rounded-(--field-radius) glass:text-base glass:text-text glass:transition-colors glass:outline-none glass:placeholder:text-faint glass:disabled:opacity-50',
  field: 'glass:border glass:border-chipborder glass:bg-panel glass:px-2.5 glass:hover:border-accent-line glass:focus:border-accent',
  lg: 'glass:border glass:border-panel-border glass:bg-panel glass:px-3 glass:hover:border-accent-line glass:focus:border-accent',
  inline: 'glass:rounded glass:border glass:border-accent glass:bg-panel glass:px-1 glass:py-0.5',
  prop: 'glass:rounded glass:bg-transparent glass:px-2 glass:py-1.5 glass:hover:bg-hover glass:focus:bg-chipbg',
  bare: 'glass:border-0 glass:bg-transparent glass:px-2 glass:py-1.5',
  underline: 'glass:rounded-none glass:border-0 glass:border-b glass:border-hairline glass:bg-transparent glass:px-0 glass:py-1.25 glass:text-sm glass:focus:border-accent',
  input: 'glass:leading-none',
}

export const Kbd = {
  kbd: 'glass:rounded glass:border glass:border-chipborder glass:bg-chipbg glass:px-1 glass:font-sans glass:text-xs glass:leading-none glass:font-medium glass:text-muted',
  label: 'glass:gap-0.5',
}

export const marker = {
  container: 'glass:gap-2',
  pb2: 'glass:border-b glass:border-hairline glass:pb-2',
  container2: 'glass:before:bg-hairline glass:after:bg-hairline',
}

export const ModalShell = {
  ModalShell: 'glass:bg-black/30',
  container: 'glass:p-6',
  container2: 'glass:rounded-(--surface-radius) glass:border glass:border-panel-border glass:bg-panel glass:shadow-pb-float',
}

export const NumberInput = {
  Input: 'glass:pr-14 glass:tabular-nums glass:[&::-webkit-inner-spin-button]:m-0 glass:[&::-webkit-outer-spin-button]:m-0',
  container: 'glass:gap-0.5',
  action: 'glass:size-5 glass:p-0',
}

export const PartialDateInput = {
  INPUTCLS: 'glass:pr-9 glass:pl-2.5 glass:tabular-nums',
  root: 'glass:text-sm glass:text-text',
  monthGrid: 'glass:border-collapse',
  weekday: 'glass:text-xs glass:font-normal glass:text-faint',
  day: 'glass:p-0',
  selected: 'glass:[&>button]:bg-primary glass:[&>button]:font-medium glass:[&>button]:text-primary-text',
  today: 'glass:[&>button]:ring-1 glass:[&>button]:ring-inset glass:[&>button]:ring-accent/60',
  outside: 'glass:opacity-40',
  disabled: 'glass:opacity-35',
  focused: 'glass:[&>button]:outline-none',
  dayButton: 'glass:rounded-md glass:border-0 glass:bg-transparent glass:text-sm glass:text-text glass:hover:bg-hover',
  HEADERBTN: 'glass:rounded-md glass:border-0 glass:bg-transparent glass:px-1.5 glass:text-sm glass:text-text glass:hover:bg-hover glass:disabled:text-faint glass:disabled:hover:bg-transparent',
  NAVBTN: 'glass:rounded-md glass:border-0 glass:bg-transparent glass:text-muted glass:hover:bg-hover glass:hover:text-text glass:disabled:text-faint/60 glass:disabled:hover:bg-transparent',
  button: 'glass:size-7 glass:rounded-md glass:border-0 glass:bg-transparent',
  button2: 'glass:bg-hover glass:text-text',
  secondary: 'glass:text-muted glass:hover:bg-hover glass:hover:text-text',
  container: 'glass:mt-1 glass:rounded-lg glass:border glass:border-panel-border glass:bg-panel glass:p-2 glass:shadow-pb-float',
  container2: 'glass:mb-1',
  container3: 'glass:gap-0.5',
  secondary2: 'glass:px-1.5 glass:text-sm glass:text-muted glass:tabular-nums',
  container4: 'glass:gap-1',
  button3: 'glass:rounded-md glass:border-0 glass:text-sm',
  buttonBgPrimary: 'glass:bg-primary glass:font-medium glass:text-primary-text',
  buttonBgTransparent: 'glass:bg-transparent glass:text-text glass:hover:bg-hover',
  button4: 'glass:rounded-md glass:border-0 glass:text-sm glass:tabular-nums',
}

export const Radio = {
  label: 'glass:size-3.5',
  input: 'glass:rounded-full glass:border glass:border-panel-border glass:bg-panel glass:transition-colors glass:checked:border-accent glass:checked:bg-accent glass:focus-visible:ring-2 glass:focus-visible:ring-accent-line glass:disabled:opacity-50',
  label2: 'glass:size-1.5 glass:rounded-full glass:bg-white glass:opacity-0 glass:peer-checked:opacity-100',
}

export const ScrollPane = {
  ScrollAreaThumb: 'glass:rounded-full glass:border-2 glass:border-transparent glass:bg-scrollbar glass:bg-clip-content glass:hover:bg-scrollbar-hover',
}

export const SearchField = {
  action: 'glass:gap-2 glass:pr-2 glass:pl-3 glass:transition glass:focus-within:border-accent-line glass:hover:border-panel-border',
  container: 'glass:gap-2 glass:focus-within:border-accent',
  Search: 'glass:text-muted',
  Search2: 'glass:text-faint',
  Input: 'glass:p-0',
  Input2: 'glass:font-pb glass:text-lg',
}

export const SectionCard = {
  container: 'glass:mb-2',
}

export const Segmented = {
  pbSegments: 'glass:gap-0.5 glass:rounded-(--control-radius) glass:border glass:border-chipborder glass:bg-panel glass:p-0.5',
  container: 'glass:opacity-50',
  container2: 'glass:rounded-(--segment-radius) glass:bg-primary glass:data-[initialized=true]:transition-[transform,width,height] glass:data-[initialized=true]:duration-200 glass:data-[initialized=true]:ease-out',
  button: 'glass:rounded-(--segment-radius) glass:border-0 glass:text-base glass:transition-colors',
  label: 'glass:font-medium glass:text-primary-text',
  buttonBgTransparent: 'glass:bg-transparent glass:text-muted glass:hover:bg-hover glass:hover:text-text',
}

export const Select = {
  ITEM: 'glass:gap-2 glass:rounded glass:px-2 glass:py-1.5 glass:text-sm glass:text-text glass:outline-none glass:data-[highlighted]:bg-hover',
  TRIGGER: 'glass:gap-2',
  label: 'glass:truncate',
  ChevronDown: 'glass:text-muted',
  DropdownMenuContent: 'glass:rounded-(--menu-radius) glass:p-1 glass:text-sm glass:text-text',
  Check: 'glass:text-accent',
}

export const Slider = {
  SliderPrimitiveTrack: 'glass:rounded-full glass:bg-chipborder',
  SliderPrimitiveRange: 'glass:rounded-full glass:bg-primary',
  SliderPrimitiveThumb: 'glass:size-4 glass:rounded-full glass:border glass:border-chipborder glass:bg-panel glass:shadow-pb',
  SliderPrimitiveThumb2: 'glass:transition-colors glass:outline-none glass:hover:border-primary glass:focus-visible:ring-2 glass:focus-visible:ring-primary/40',
}

export const Spinner = {
  Loader: 'glass:size-4 glass:animate-spin',
}

export const Switch = {
  button: 'glass:rounded-full glass:border-0 glass:p-0 glass:transition-colors',
  button2: 'glass:opacity-60',
  buttonBgPrimary: 'glass:bg-primary',
  chip: 'glass:bg-chipbg',
  label: 'glass:size-4.5 glass:rounded-full glass:bg-white glass:shadow glass:transition-[transform] glass:duration-200 glass:ease-out',
}

export const Tabs = {
  CURSORBASE: 'glass:rounded-(--segment-radius) glass:bg-panel glass:shadow-pb glass:data-[initialized=true]:transition-[transform,width,height] glass:data-[initialized=true]:duration-200 glass:data-[initialized=true]:ease-out',
  pbSegments: 'glass:gap-0.5 glass:rounded-(--control-radius) glass:border glass:border-chipborder glass:bg-chipbg glass:p-0.5',
  button: 'glass:rounded-(--segment-radius) glass:border-0 glass:bg-transparent glass:px-3.5 glass:py-1.25 glass:text-base glass:font-medium glass:transition-colors',
  button2: 'glass:text-text',
  secondary: 'glass:text-muted glass:hover:text-text',
}

export const TagChip = {
  label: 'glass:gap-1.25 glass:rounded-full glass:px-2.5 glass:py-1.25 glass:text-xs',
  label2: 'glass:pr-1.25',
  secondary: 'glass:truncate glass:text-muted',
  hint: 'glass:text-faint',
  label3: 'glass:truncate',
  action: 'glass:rounded-full glass:text-faint glass:hover:bg-danger-soft glass:hover:text-danger-text glass:[&_svg]:size-2.5',
}

export const Textarea = {
  textarea: 'glass:py-2',
}

export const Tooltip = {
  TooltipPrimitiveContent: 'glass:shadow-pb-float glass:rounded-md glass:border glass:border-panel-border glass:bg-panel glass:px-2 glass:py-1 glass:text-xs glass:leading-snug glass:text-muted',
  TooltipPrimitiveArrow: 'glass:fill-panel',
}

export const BoardConflict = {
  panel: 'glass:rounded glass:border glass:bg-panel glass:p-3 glass:shadow-lg',
  container: 'glass:gap-3',
  label: 'glass:mr-auto',
}

export const ConfirmDialog = {
  ModalShell: 'glass:p-5',
  heading: 'glass:text-md glass:font-semibold glass:text-text',
  label: 'glass:mt-4 glass:gap-2 glass:text-sm glass:text-text',
  DialogFooter: 'glass:mt-4',
}

export const DialogFooter = {
  container: 'glass:gap-2',
}

export const DocumentRecovery = {
  divider: 'glass:border glass:border-hairline glass:bg-panel glass:shadow-sm',
  container: 'glass:rounded-lg glass:border glass:border-hairline glass:bg-panel glass:text-text glass:shadow-lg',
  container2: 'glass:gap-2 glass:p-3',
  FileWarning: 'glass:mt-0.5 glass:size-4 glass:text-muted',
  label: 'glass:truncate glass:text-sm glass:font-medium',
  secondary: 'glass:mt-1 glass:text-xs glass:text-muted',
  action: 'glass:-mt-1 glass:-mr-1',
  pb2: 'glass:gap-1 glass:px-2 glass:pb-2',
}

export const ErrorBoundary = {
  container: 'glass:gap-3 glass:px-6',
  description: 'glass:text-base glass:text-text',
  secondary: 'glass:text-sm glass:text-muted',
}

export const ReaderLoading = {
  secondary: 'glass:gap-2.5 glass:px-3 glass:text-sm glass:text-muted',
  Spinner: 'glass:size-6 glass:text-accent',
}

export const Menu = {
  panel: 'glass:rounded-(--menu-radius) glass:p-1 glass:text-sm glass:text-text',
  item: 'glass:gap-2 glass:rounded glass:px-2 glass:py-1.5 glass:text-xs glass:outline-none glass:border-0 glass:bg-transparent glass:text-muted glass:data-[highlighted]:bg-hover glass:data-[highlighted]:text-text',
  active: 'glass:bg-active glass:text-text',
  idle: 'glass:hover:bg-hover glass:hover:text-text',
  separator: 'glass:my-1 glass:bg-hairline',
}
