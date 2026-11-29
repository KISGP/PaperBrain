const SKEL_LINE = 'block h-[0.625rem] rounded bg-hover'

export default function SearchSkeleton() {
  return (
    <ul
      className="m-0 mt-1.5 list-none p-0 [animation:skel-pulse_1.2s_ease-in-out_infinite]"
      aria-hidden="true"
    >
      {Array.from({ length: 6 }).map((_, i) => (
        <li
          className="flex flex-col gap-2.25 border-b border-hairline px-2.5 py-[0.8125rem]"
          key={i}
        >
          <span className={SKEL_LINE} />
          <span className={`${SKEL_LINE} h-2 w-[36%] bg-active`} />
        </li>
      ))}
    </ul>
  )
}
