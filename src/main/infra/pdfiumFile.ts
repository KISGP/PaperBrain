import type { PdfiumRawModule } from '@main/infra/pdfiumText'
import { closeSync, fstatSync, fsyncSync, openSync, readSync, writeSync } from 'node:fs'
import { getLib } from '@main/infra/pdfiumText'

/**
 * @description 文件回调依赖的 PDFium WASM 接口。
 */
export type PdfiumFileModule = PdfiumRawModule & {
  addFunction: (callback: (...args: number[]) => number, signature: string) => number
  removeFunction: (index: number) => void
}

/**
 * @description 由文件句柄支撑的 PDFium 文档。
 */
export interface PdfiumFileDocument {
  doc: number
  /**
   * @description 抛出 PDFium 文件读取回调记录的 I/O 错误。
   */
  checkRead: () => void
  /**
   * @description 依次关闭 PDFium 文档、读取回调与文件句柄。
   */
  close: () => void
}

/**
 * @description 取得当前进程的 PDFium 模块和回调表。
 */
export async function getPdfiumFileModule(): Promise<PdfiumFileModule> {
  const lib = await getLib()
  return (lib as unknown as { module: PdfiumFileModule }).module
}

/**
 * @description 打开 PDF 并按偏移将所需字节直接读入 WASM。
 * @remarks 文档可能延迟读取，关闭文档后才能释放回调和文件句柄。
 */
export function openPdfiumFile(P: PdfiumFileModule, path: string): PdfiumFileDocument {
  const fd = openSync(path, 'r')
  let callback = 0
  let access = 0
  let doc = 0
  let readError: Error | undefined

  const close = () => {
    try {
      if (doc)
        P._FPDF_CloseDocument(doc)
      if (callback)
        P.removeFunction(callback)
    }
    finally {
      closeSync(fd)
    }
  }
  const checkRead = () => {
    if (readError)
      throw readError
  }

  try {
    const { size } = fstatSync(fd)
    if (size > 0xFFFFFFFF)
      throw new Error('PDF 大小超出 PDFium 的文件读取范围')

    callback = P.addFunction((_param, position, ptr, size) => {
      if (readError)
        return 0
      try {
        const start = position >>> 0
        const target = Buffer.from(P.HEAPU8.buffer, ptr >>> 0, size >>> 0)
        for (let offset = 0; offset < target.length;) {
          const count = readSync(fd, target, offset, target.length - offset, start + offset)
          if (!count)
            throw new Error('读取 PDF 时文件提前结束')
          offset += count
        }
        return 1
      }
      catch (error) {
        readError = new Error(`读取 PDF 文件失败：${String(error)}`, { cause: error })
        return 0
      }
    }, 'iiiii')

    // WASM32 FPDF_FILEACCESS：文件长度、读取回调、调用方上下文。
    access = P._malloc(12)
    if (!access)
      throw new Error('无法分配 PDF 文件读取结构')
    new DataView(P.HEAPU8.buffer, access, 12).setUint32(0, size, true)
    P.HEAP32[(access >>> 2) + 1] = callback
    P.HEAP32[(access >>> 2) + 2] = 0
    doc = P._FPDF_LoadCustomDocument(access, 0)
    checkRead()
    if (!doc)
      throw new Error(`PDF 打开失败 err=${P._FPDF_GetLastError()}`)
    return { doc, checkRead, close }
  }
  catch (error) {
    close()
    throw error
  }
  finally {
    if (access)
      P._free(access)
  }
}

/**
 * @description 将 PDFium 增量副本分块写入暂存文件。
 * @remarks 保存回调同步消费 WASM 视图，暂存文件必须尚未创建。
 */
export function savePdfiumFile(P: PdfiumFileModule, source: PdfiumFileDocument, path: string): void {
  const fd = openSync(path, 'wx')
  let callback = 0
  let writer = 0
  let writeError: Error | undefined
  try {
    callback = P.addFunction((_self, ptr, size) => {
      if (writeError)
        return 0
      try {
        const chunk = Buffer.from(P.HEAPU8.buffer, ptr >>> 0, size >>> 0)
        for (let offset = 0; offset < chunk.length;) {
          const count = writeSync(fd, chunk, offset, chunk.length - offset)
          if (!count)
            throw new Error('写入 PDF 时未写入任何字节')
          offset += count
        }
        return 1
      }
      catch (error) {
        writeError = new Error(`写入标注 PDF 失败：${String(error)}`, { cause: error })
        return 0
      }
    }, 'iiii')

    // WASM32 FPDF_FILEWRITE：接口版本和写入回调。
    writer = P._malloc(8)
    if (!writer)
      throw new Error('无法分配 PDF 文件写入结构')
    P.HEAP32[writer >>> 2] = 1
    P.HEAP32[(writer >>> 2) + 1] = callback
    const saved = P._FPDF_SaveAsCopy(source.doc, writer, 1)
    source.checkRead()
    if (writeError)
      throw writeError
    if (!saved)
      throw new Error('PDFium 无法保存标注 PDF')
    fsyncSync(fd)
  }
  finally {
    try {
      if (writer)
        P._free(writer)
      if (callback)
        P.removeFunction(callback)
    }
    finally {
      closeSync(fd)
    }
  }
}
