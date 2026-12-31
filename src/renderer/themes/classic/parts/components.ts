export const Badge = {
  badgeVariants: 'classic:gap-1 classic:rounded-full classic:px-1.5 classic:text-2xs classic:font-medium classic:[&_svg]:size-3',
  default: 'classic:bg-accent classic:text-white',
  secondary: 'classic:bg-chipbg classic:text-muted',
  destructive: 'classic:bg-danger classic:text-white',
  outline: 'classic:border classic:border-panel-border classic:text-muted',
  ghost: 'classic:bg-hover classic:text-text',
  link: 'classic:text-accent classic:underline',
}

export const Button = {
  base: 'classic:gap-1.5 classic:transition-all classic:outline-none classic:focus-visible:ring-2 classic:focus-visible:ring-accent-line classic:focus-visible:ring-inset classic:disabled:opacity-50',
  primary: 'classic:border-0 classic:bg-primary classic:text-primary-text classic:hover:brightness-105',
  ghost: 'classic:border-0 classic:bg-transparent classic:text-muted classic:hover:bg-hover classic:hover:text-text',
  destructive: 'classic:border-0 classic:bg-danger classic:text-white classic:hover:bg-danger-hover',
  regularSize: 'classic:rounded-(--control-radius) classic:px-3 classic:text-base classic:[&_svg]:size-4',
  sm: 'classic:rounded-(--control-radius) classic:px-2.5 classic:text-sm classic:[&_svg]:size-3.5',
  xs: 'classic:gap-1 classic:rounded-(--small-control-radius) classic:px-2 classic:text-xs classic:[&_svg]:size-3',
  lg: 'classic:rounded-(--control-radius) classic:px-4 classic:text-md classic:[&_svg]:size-4',
  icon: 'classic:rounded-(--small-control-radius) classic:[&_svg]:size-4',
  iconSm: 'classic:rounded-(--small-control-radius) classic:[&_svg]:size-3.5',
  iconXs: 'classic:rounded-(--small-control-radius) classic:[&_svg]:size-3',
  icon2xs: 'classic:rounded-(--small-control-radius) classic:[&_svg]:size-3',
}

export const Checkbox = {
  label: 'classic:size-3.5',
  input: 'classic:rounded classic:border classic:border-panel-border classic:bg-panel classic:transition-colors classic:checked:border-accent classic:checked:bg-accent classic:focus-visible:ring-2 classic:focus-visible:ring-accent-line classic:disabled:opacity-50',
  Check: 'classic:text-white classic:opacity-0 classic:peer-checked:opacity-100',
}

export const Chip = {
  default: 'classic:px-3 classic:py-1',
  xs: 'classic:gap-1 classic:px-2.5 classic:py-0.5 classic:text-xs',
  action: 'classic:truncate classic:rounded-full classic:border',
  ButtonBorderAccentLine: 'classic:border-accent-line classic:bg-selected',
  ButtonBorderChipborder: 'classic:border-chipborder classic:bg-chipbg classic:hover:bg-hover',
  action2: 'classic:opacity-60 classic:hover:opacity-80',
}

export const Divider = {
  divBgHairline: 'classic:bg-hairline',
}

export const Drawer = {
  DialogOverlay: 'classic:bg-black/30 classic:data-[state=closed]:animate-pb-drawer-overlay-exit classic:data-[state=open]:animate-pb-drawer-overlay-enter',
  bottom: 'classic:rounded-(--surface-radius) classic:border',
  left: 'classic:rounded-(--surface-radius) classic:border',
  right: 'classic:rounded-(--surface-radius) classic:border',
  top: 'classic:rounded-(--surface-radius) classic:border',
  DialogContent: 'classic:border-hairline classic:bg-panel classic:text-text classic:shadow-pb-float classic:outline-none classic:data-[state=closed]:animate-pb-drawer-content-exit classic:data-[state=open]:animate-pb-drawer-content-enter',
  divBorderB: 'classic:gap-1.5 classic:border-b classic:border-hairline classic:px-4 classic:py-3',
  divBorderT: 'classic:mt-auto classic:gap-2 classic:border-t classic:border-hairline classic:px-4 classic:py-3',
  DialogTitle: 'classic:text-lg classic:leading-none classic:font-semibold classic:tracking-tight',
  DialogDescription: 'classic:text-sm classic:text-muted',
}

export const EmptyHint = {
  container: 'classic:rounded-md classic:border classic:border-panel-border classic:bg-panel classic:px-3 classic:py-4 classic:text-sm classic:text-faint',
  buttonBorder0: 'classic:ml-2 classic:rounded classic:border-0 classic:bg-transparent classic:px-1 classic:text-xs classic:text-accent classic:hover:underline',
}

export const InfoTip = {
  hint: 'classic:text-faint classic:transition-colors classic:outline-none classic:hover:text-muted classic:focus-visible:text-accent',
  container: 'classic:rounded-md classic:bg-text classic:px-2.5 classic:py-2 classic:text-sm classic:leading-[1.55] classic:font-normal classic:text-panel classic:shadow-lg',
}

export const Input = {
  inputVariants: 'classic:rounded-(--field-radius) classic:text-base classic:text-text classic:transition-colors classic:outline-none classic:placeholder:text-faint classic:disabled:opacity-50',
  field: 'classic:border classic:border-chipborder classic:bg-panel classic:px-2.5 classic:hover:border-accent-line classic:focus:border-accent',
  lg: 'classic:border classic:border-panel-border classic:bg-panel classic:px-3 classic:hover:border-accent-line classic:focus:border-accent',
  inline: 'classic:rounded classic:border classic:border-accent classic:bg-panel classic:px-1 classic:py-0.5',
  prop: 'classic:rounded classic:bg-transparent classic:px-2 classic:py-1.5 classic:hover:bg-hover classic:focus:bg-chipbg',
  bare: 'classic:border-0 classic:bg-transparent classic:px-2 classic:py-1.5',
  underline: 'classic:rounded-none classic:border-0 classic:border-b classic:border-hairline classic:bg-transparent classic:px-0 classic:py-1.25 classic:text-sm classic:focus:border-accent',
  input: 'classic:leading-none',
}

export const Kbd = {
  kbd: 'classic:rounded classic:border classic:border-chipborder classic:bg-chipbg classic:px-1 classic:font-sans classic:text-xs classic:leading-none classic:font-medium classic:text-muted',
  label: 'classic:gap-0.5',
}

export const marker = {
  container: 'classic:gap-2',
  pb2: 'classic:border-b classic:border-hairline classic:pb-2',
  container2: 'classic:before:bg-hairline classic:after:bg-hairline',
}

export const ModalShell = {
  ModalShell: 'classic:bg-black/30',
  container: 'classic:p-6',
  container2: 'classic:rounded-(--surface-radius) classic:border classic:border-panel-border classic:bg-panel classic:shadow-pb-float',
}

export const NumberInput = {
  Input: 'classic:pr-14 classic:tabular-nums classic:[&::-webkit-inner-spin-button]:m-0 classic:[&::-webkit-outer-spin-button]:m-0',
  container: 'classic:gap-0.5',
  action: 'classic:size-5 classic:p-0',
}

export const PartialDateInput = {
  INPUTCLS: 'classic:pr-9 classic:pl-2.5 classic:tabular-nums',
  root: 'classic:text-sm classic:text-text',
  monthGrid: 'classic:border-collapse',
  weekday: 'classic:text-xs classic:font-normal classic:text-faint',
  day: 'classic:p-0',
  selected: 'classic:[&>button]:bg-primary classic:[&>button]:font-medium classic:[&>button]:text-primary-text',
  today: 'classic:[&>button]:ring-1 classic:[&>button]:ring-inset classic:[&>button]:ring-accent/60',
  outside: 'classic:opacity-40',
  disabled: 'classic:opacity-35',
  focused: 'classic:[&>button]:outline-none',
  dayButton: 'classic:rounded-md classic:border-0 classic:bg-transparent classic:text-sm classic:text-text classic:hover:bg-hover',
  HEADERBTN: 'classic:rounded-md classic:border-0 classic:bg-transparent classic:px-1.5 classic:text-sm classic:text-text classic:hover:bg-hover classic:disabled:text-faint classic:disabled:hover:bg-transparent',
  NAVBTN: 'classic:rounded-md classic:border-0 classic:bg-transparent classic:text-muted classic:hover:bg-hover classic:hover:text-text classic:disabled:text-faint/60 classic:disabled:hover:bg-transparent',
  button: 'classic:size-7 classic:rounded-md classic:border-0 classic:bg-transparent',
  button2: 'classic:bg-hover classic:text-text',
  secondary: 'classic:text-muted classic:hover:bg-hover classic:hover:text-text',
  container: 'classic:mt-1 classic:rounded-lg classic:border classic:border-panel-border classic:bg-panel classic:p-2 classic:shadow-pb-float',
  container2: 'classic:mb-1',
  container3: 'classic:gap-0.5',
  secondary2: 'classic:px-1.5 classic:text-sm classic:text-muted classic:tabular-nums',
  container4: 'classic:gap-1',
  button3: 'classic:rounded-md classic:border-0 classic:text-sm',
  buttonBgPrimary: 'classic:bg-primary classic:font-medium classic:text-primary-text',
  buttonBgTransparent: 'classic:bg-transparent classic:text-text classic:hover:bg-hover',
  button4: 'classic:rounded-md classic:border-0 classic:text-sm classic:tabular-nums',
}

export const Radio = {
  label: 'classic:size-3.5',
  input: 'classic:rounded-full classic:border classic:border-panel-border classic:bg-panel classic:transition-colors classic:checked:border-accent classic:checked:bg-accent classic:focus-visible:ring-2 classic:focus-visible:ring-accent-line classic:disabled:opacity-50',
  label2: 'classic:size-1.5 classic:rounded-full classic:bg-white classic:opacity-0 classic:peer-checked:opacity-100',
}

export const ScrollPane = {
  ScrollAreaThumb: 'classic:rounded-full classic:border-2 classic:border-transparent classic:bg-scrollbar classic:bg-clip-content classic:hover:bg-scrollbar-hover',
}

export const SearchField = {
  action: 'classic:gap-2 classic:pr-2 classic:pl-3 classic:transition classic:focus-within:border-accent-line classic:hover:border-panel-border',
  container: 'classic:gap-2 classic:focus-within:border-accent',
  Search: 'classic:text-muted',
  Search2: 'classic:text-faint',
  Input: 'classic:p-0',
  Input2: 'classic:font-pb classic:text-lg',
}

export const SectionCard = {
  container: 'classic:mb-2',
}

export const Segmented = {
  pbSegments: 'classic:gap-0.5 classic:rounded-(--control-radius) classic:border classic:border-chipborder classic:bg-panel classic:p-0.5',
  container: 'classic:opacity-50',
  container2: 'classic:rounded-(--segment-radius) classic:bg-primary classic:data-[initialized=true]:transition-[transform,width,height] classic:data-[initialized=true]:duration-200 classic:data-[initialized=true]:ease-out',
  button: 'classic:rounded-(--segment-radius) classic:border-0 classic:text-base classic:transition-colors',
  label: 'classic:font-medium classic:text-primary-text',
  buttonBgTransparent: 'classic:bg-transparent classic:text-muted classic:hover:bg-hover classic:hover:text-text',
}

export const Select = {
  ITEM: 'classic:gap-2 classic:rounded classic:px-2 classic:py-1.5 classic:text-sm classic:text-text classic:outline-none classic:data-[highlighted]:bg-hover',
  TRIGGER: 'classic:gap-2',
  label: 'classic:truncate',
  ChevronDown: 'classic:text-muted',
  DropdownMenuContent: 'classic:rounded-(--menu-radius) classic:p-1 classic:text-sm classic:text-text',
  Check: 'classic:text-accent',
}

export const Slider = {
  SliderPrimitiveTrack: 'classic:rounded-full classic:bg-chipborder',
  SliderPrimitiveRange: 'classic:rounded-full classic:bg-primary',
  SliderPrimitiveThumb: 'classic:size-4 classic:rounded-full classic:border classic:border-chipborder classic:bg-panel classic:shadow-pb',
  SliderPrimitiveThumb2: 'classic:transition-colors classic:outline-none classic:hover:border-primary classic:focus-visible:ring-2 classic:focus-visible:ring-primary/40',
}

export const Spinner = {
  Loader: 'classic:size-4 classic:animate-spin',
}

export const Switch = {
  button: 'classic:rounded-full classic:border-0 classic:p-0 classic:transition-colors',
  button2: 'classic:opacity-60',
  buttonBgPrimary: 'classic:bg-primary',
  chip: 'classic:bg-chipbg',
  label: 'classic:size-4.5 classic:rounded-full classic:bg-white classic:shadow classic:transition-[transform] classic:duration-200 classic:ease-out',
}

export const Tabs = {
  CURSORBASE: 'classic:rounded-(--segment-radius) classic:bg-panel classic:shadow-pb classic:data-[initialized=true]:transition-[transform,width,height] classic:data-[initialized=true]:duration-200 classic:data-[initialized=true]:ease-out',
  pbSegments: 'classic:gap-0.5 classic:rounded-(--control-radius) classic:border classic:border-chipborder classic:bg-chipbg classic:p-0.5',
  button: 'classic:rounded-(--segment-radius) classic:border-0 classic:bg-transparent classic:px-3.5 classic:py-1.25 classic:text-base classic:font-medium classic:transition-colors',
  button2: 'classic:text-text',
  secondary: 'classic:text-muted classic:hover:text-text',
}

export const TagChip = {
  label: 'classic:gap-1.25 classic:rounded-full classic:px-2.5 classic:py-1.25 classic:text-xs',
  label2: 'classic:pr-1.25',
  secondary: 'classic:truncate classic:text-muted',
  hint: 'classic:text-faint',
  label3: 'classic:truncate',
  action: 'classic:rounded-full classic:text-faint classic:hover:bg-danger-soft classic:hover:text-danger-text classic:[&_svg]:size-2.5',
}

export const Textarea = {
  textarea: 'classic:py-2',
}

export const Tooltip = {
  TooltipPrimitiveContent: 'classic:shadow-pb-float classic:rounded-md classic:border classic:border-panel-border classic:bg-panel classic:px-2 classic:py-1 classic:text-xs classic:leading-snug classic:text-muted',
  TooltipPrimitiveArrow: 'classic:fill-panel',
}

export const BoardConflict = {
  panel: 'classic:rounded classic:border classic:bg-panel classic:p-3 classic:shadow-lg',
  container: 'classic:gap-3',
  label: 'classic:mr-auto',
}

export const ConfirmDialog = {
  ModalShell: 'classic:p-5',
  heading: 'classic:text-md classic:font-semibold classic:text-text',
  label: 'classic:mt-4 classic:gap-2 classic:text-sm classic:text-text',
  DialogFooter: 'classic:mt-4',
}

export const DialogFooter = {
  container: 'classic:gap-2',
}

export const DocumentRecovery = {
  divider: 'classic:border classic:border-hairline classic:bg-panel classic:shadow-sm',
  container: 'classic:rounded-lg classic:border classic:border-hairline classic:bg-panel classic:text-text classic:shadow-lg',
  container2: 'classic:gap-2 classic:p-3',
  FileWarning: 'classic:mt-0.5 classic:size-4 classic:text-muted',
  label: 'classic:truncate classic:text-sm classic:font-medium',
  secondary: 'classic:mt-1 classic:text-xs classic:text-muted',
  action: 'classic:-mt-1 classic:-mr-1',
  pb2: 'classic:gap-1 classic:px-2 classic:pb-2',
}

export const ErrorBoundary = {
  container: 'classic:gap-3 classic:px-6',
  description: 'classic:text-base classic:text-text',
  secondary: 'classic:text-sm classic:text-muted',
}

export const ReaderLoading = {
  secondary: 'classic:gap-2.5 classic:px-3 classic:text-sm classic:text-muted',
  Spinner: 'classic:size-6 classic:text-accent',
}

export const Menu = {
  subTrigger: 'classic:data-[state=open]:bg-hover',
  panel: 'classic:rounded-(--menu-radius) classic:p-1 classic:text-sm classic:text-text',
  item: 'classic:gap-2 classic:rounded classic:px-2 classic:py-1.5 classic:text-xs classic:outline-none classic:border-0 classic:bg-transparent classic:text-muted classic:data-[highlighted]:bg-hover classic:data-[highlighted]:text-text',
  active: 'classic:bg-active classic:text-text',
  idle: 'classic:hover:bg-hover classic:hover:text-text',
  separator: 'classic:my-1 classic:bg-hairline',
}
