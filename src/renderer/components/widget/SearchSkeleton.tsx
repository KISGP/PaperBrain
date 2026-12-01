const SKEL_LINE = 'block h-[0.625rem] rounded bg-hover'
const SKELETON_ROW_KEYS = [
  'row-1',
  'row-2',
  'row-3',
  'row-4',
  'row-5',
  'row-6',
]

export default function SearchSkeleton() {
  return (
    <ul
      className="m-0 mt-1.5 list-none p-0 [animation:skel-pulse_1.2s_ease-in-out_infinite]"
      aria-hidden="true"
    >
      {SKELETON_ROW_KEYS.map(key => (
        <li
          className="flex flex-col gap-2.25 border-b border-hairline px-2.5 py-[0.8125rem]"
          key={key}
        >
          <span className={SKEL_LINE} />
          <span className={`${SKEL_LINE} h-2 w-[36%] bg-active`} />
        </li>
      ))}
    </ul>
  )
}
