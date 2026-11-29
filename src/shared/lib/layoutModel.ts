// 版面检测模型契约单点：类别编号（= PP-DocLayoutV3 原始类别 id，恒等）、输入构造与输出解析。
// 下游（extract 管线分组/摘要/公式、translate 管线块组装、Markdown 导出）直接消费 V3 原始类别 id，无转换层。
// 几何契约：x1/y1/x2/y2 为 PDF 页面坐标（pt，y 向下）。

/**
 * @description 类别编号（= PP-DocLayoutV3 原始类别 id，PaddleX label 字母序；与推理输出
 *  实测交叉验证：image=14/abstract=0/doc_title=6/paragraph_title=17/text=22）。
 */
export const LAYOUT_CLS = {
  abstract: 0,
  algorithm: 1,
  asideText: 2,
  chart: 3,
  content: 4,
  displayFormula: 5,
  docTitle: 6,
  figureTitle: 7,
  footer: 8,
  footerImage: 9,
  footnote: 10,
  formulaNumber: 11,
  header: 12,
  headerImage: 13,
  image: 14,
  inlineFormula: 15,
  number: 16,
  paragraphTitle: 17,
  referenceTitle: 18,
  referenceContent: 19,
  seal: 20,
  table: 21,
  text: 22,
  verticalText: 23,
  visionFootnote: 24,
} as const

/**
 * @description 类别编号到显示名（排查与标注 PDF 标签用）。
 */
export const LAYOUT_CLS_NAMES: Record<number, string> = {
  0: 'abstract',
  1: 'algorithm',
  2: 'aside_text',
  3: 'chart',
  4: 'content',
  5: 'display_formula',
  6: 'doc_title',
  7: 'figure_title',
  8: 'footer',
  9: 'footer_image',
  10: 'footnote',
  11: 'formula_number',
  12: 'header',
  13: 'header_image',
  14: 'image',
  15: 'inline_formula',
  16: 'number',
  17: 'paragraph_title',
  18: 'reference',
  19: 'reference_content',
  20: 'seal',
  21: 'table',
  22: 'text',
  23: 'vertical_text',
  24: 'vision_footnote',
}

/**
 * @description 类别编号到标注色（RGB 0–255；相邻类别取高区分度色，标注 PDF 框与
 *  标签块用）。
 */
export const LAYOUT_CLS_COLORS: Record<number, [number, number, number]> = {
  0: [255, 127, 14], // abstract 橙
  1: [0, 128, 128], // algorithm 鸭绿
  2: [85, 107, 47], // aside_text 暗橄榄
  3: [255, 99, 71], // chart 番茄
  4: [91, 192, 222], // content 青
  5: [144, 238, 144], // display_formula 浅绿
  6: [0, 0, 128], // doc_title 藏青
  7: [227, 119, 194], // figure_title 粉
  8: [192, 192, 192], // footer 银灰
  9: [218, 165, 32], // footer_image 金菊
  10: [128, 128, 0], // footnote 橄榄
  11: [70, 130, 180], // formula_number 钢蓝
  12: [169, 169, 169], // header 灰
  13: [176, 196, 222], // header_image 淡钢蓝
  14: [31, 119, 180], // image 蓝
  15: [138, 43, 226], // inline_formula 蓝紫
  16: [148, 103, 189], // number 紫
  17: [214, 39, 40], // paragraph_title 红
  18: [112, 128, 105], // reference 灰绿
  19: [255, 215, 0], // reference_content 金
  20: [255, 0, 255], // seal 品红
  21: [140, 86, 75], // table 棕
  22: [44, 160, 44], // text 绿
  23: [72, 61, 139], // vertical_text 暗蓝紫
  24: [199, 21, 133], // vision_footnote 玫红
}

/**
 * @description 单页版面检测框（类别编号 = V3 原始 id + 置信度 + 页面坐标 + 模型掩码
 *  外接框）。
 */
export interface LayoutBox {
  cls: number
  score: number
  x1: number
  y1: number
  x2: number
  y2: number
  /** 检测掩码的外接框（页面坐标，紧于矩形框；收紧图表裁剪用），缺失 = 模型未提供 */
  maskBBox?: { x1: number, y1: number, x2: number, y2: number }
}

/**
 * @description 当前版面检测模型定义（PP-DocLayoutV3；缓存 model 维度用 id。id 含语义
 *  版本——类别编号方案变更时须换 id 使旧缓存失配重检）。
 */
export const LAYOUT_MODEL = {
  id: 'pp_doclayout_v3_raw',
  file: 'PP-DocLayoutV3.onnx',
  /** 模型输入边长（导出固定 800×800，动态尺寸输入会被 ONNX 拒绝） */
  inputSize: 800,
} as const

/**
 * @description 解析层噪声下限：低于它的 proposal 行不进缓存（业务最低阈值 0.25，此值
 *  只挡纯噪声底，不替代业务侧阈值过滤）。
 */
const NOISE_MIN = 0.1

/**
 * @description V3 推理输入构造：RGB 页面图（0–1 归一，模型内嵌 mean/std）、im_shape=原始
 *  页面 [H,W]、scale_factor=[pageH/800, pageW/800]（原始尺寸/模型输入）。
 */
export function buildFeeds(
  rgb: Uint8Array,
  pageW: number,
  pageH: number,
): Record<string, { data: Float32Array, dims: number[] }> {
  const S = LAYOUT_MODEL.inputSize
  const px = S * S
  const image = new Float32Array(3 * px)
  for (let i = 0, j = 0; j < px; i += 3, j++) {
    image[j] = rgb[i] / 255
    image[px + j] = rgb[i + 1] / 255
    image[2 * px + j] = rgb[i + 2] / 255
  }
  return {
    image: {
      data: image,
      dims: [1, 3, S, S],
    },
    im_shape: {
      data: Float32Array.from([pageH, pageW]),
      dims: [1, 2],
    },
    scale_factor: {
      data: Float32Array.from([pageH / S, pageW / S]),
      dims: [1, 2],
    },
  }
}

/**
 * @description 掩码阈值：单元格概率 ≥ 此值视为目标像素（外接框计算用）。
 */
const MASK_CELL_MIN = 0.5

/**
 * @description V3 输出解析：det 为 [N,7] 检测行（类别 id、score、x1、y1、x2、y2、掩码
 *  proposal 索引），按 score 降序；mask 为 [N,200,200] 掩码栈（800² 输入空间、每格
 *  4px，单元格概率）。页面坐标 = 输出坐标 × scale_factor；每框取掩码 ≥ 阈值区域的
 *  外接框（页面坐标，紧于矩形框）。类别 id 直接作为框的 cls（恒等，无映射）。
 * @param det 检测行张量数据。
 * @param mask 掩码栈张量数据（缺失时框不带 maskBBox）。
 * @param sfY 纵向 scale_factor（pageH/800）。
 * @param sfX 横向 scale_factor（pageW/800）。
 * @returns 类别检测框（score ≥ NOISE_MIN）。
 */
export function parseDetections(
  det: Float32Array,
  mask: Float32Array | null,
  sfY: number,
  sfX: number,
): LayoutBox[] {
  const stride = 7
  const rows = det.length / stride
  const out: LayoutBox[] = []
  for (let r = 0; r < rows; r++) {
    const score = det[r * stride + 1]
    if (score < NOISE_MIN)
      break // score 降序，后续必更低
    const cls = det[r * stride]
    if (LAYOUT_CLS_NAMES[cls] === undefined)
      continue
    const box: LayoutBox = {
      cls,
      score,
      x1: det[r * stride + 2] * sfX,
      y1: det[r * stride + 3] * sfY,
      x2: det[r * stride + 4] * sfX,
      y2: det[r * stride + 5] * sfY,
    }
    if (mask) {
      // 掩码栈第 r 个 200×200 平面（行列主序）；单元格 → 页面 pt = 4 格边 × scale_factor
      const M = 200
      const base = r * M * M
      const cellPtX = (LAYOUT_MODEL.inputSize / M) * sfX
      const cellPtY = (LAYOUT_MODEL.inputSize / M) * sfY
      let mx0 = -1
      let my0 = -1
      let mx1 = -1
      let my1 = -1
      for (let my = 0; my < M; my++) {
        for (let mx = 0; mx < M; mx++) {
          if (mask[base + my * M + mx] < MASK_CELL_MIN)
            continue
          if (mx0 < 0 || mx < mx0)
            mx0 = mx
          if (mx > mx1)
            mx1 = mx
          if (my0 < 0 || my < my0)
            my0 = my
          if (my > my1)
            my1 = my
        }
      }
      if (mx0 >= 0) {
        // 掩码坐标即输入像素空间：直接按单元格换算成页面绝对坐标
        box.maskBBox = {
          x1: mx0 * cellPtX,
          y1: my0 * cellPtY,
          x2: (mx1 + 1) * cellPtX,
          y2: (my1 + 1) * cellPtY,
        }
      }
    }
    out.push(box)
  }
  return out
}
