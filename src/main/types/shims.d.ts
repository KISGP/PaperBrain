/**
 * @description subset-font（harfbuzzjs wasm 封装）环境类型：包体无自带声明。
 * 语义：按 text 中出现的字符把字体子集化，targetFormat 指定输出容器格式。
 */

declare module 'subset-font' {
  export default function subsetFont(
    fontData: Uint8Array | Buffer,
    text: string,
    options?: {
      targetFormat?: 'sfnt' | 'truetype' | 'woff' | 'woff2' | 'otf'
      preserveNameIds?: number[]
      variationAxes?: Record<string, number | boolean>
      noLayoutClosure?: boolean
    },
  ): Promise<Buffer>
}
