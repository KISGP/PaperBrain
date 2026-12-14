import { type Cmd } from '@main/app/backend'
import { DEFAULT_PAGE_SIZE } from '@main/domains/search/local/query'

/**
 * @description 本地文库检索 IPC 命令表；服务实例挂在 Deps（检索 worker 的主进程 RPC 门面）。
 */
export const commands: Record<string, Cmd> = {
  search_library: (d, a) =>
    d.librarySearch.search(
      String(a.query ?? ''),
      a.cursor == null || a.cursor === ''
        ? null
        : String(a.cursor),
      Number(a.limit ?? DEFAULT_PAGE_SIZE),
    ),

  search_library_refresh: (d, a) => d.librarySearch.refresh(a.rebuild === true),
}
