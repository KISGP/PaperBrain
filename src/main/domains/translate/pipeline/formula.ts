// 公式字符判定（BabelDOC formular_helper 三层规则移植）：字体名三层 + Unicode 类别。
// 仅用于检测段把公式字符聚成占位段；broad 层含 Times/Arial 等正文字体名是 BabelDOC 原表
// 语义（其排除层先于 broad 生效），移植时保持判定顺序不可调换。

/**
 * @description 精确层：数学伴生字体 → 公式。
 */
const FORMULA_PRECISE_RE
  = /^(?:.*Asana.*|.*MiriamMonoCLM.*|.*Miriam Mono CLM.*|.*Logix.*|.*AeBonum.*|.*AeMRoman.*|.*AePagella.*|.*AeSchola.*|.*Concrete.*|.*LatinModernMath.*|.*Latin Modern Math.*|.*RalphSmithsFormalScript.*|.*Ralph Smiths Formal Script.*|.*TeXGyreBonumMath.*|.*TeX Gyre Bonum.*|.*TeXGyrePagellaMath.*|.*TeX Gyre Pagella Math.*|.*TeXGyreTermesMath.*|.*TeX Gyre Termes Math.*|.*XITSMath.*|.*XITS Math.*|.*Erewhon.*|.*Euler-Math.*|.*Euler Math.*|.*FiraMath.*|.*Fira Math.*|.*Garamond-Math.*|.*GFSNeohellenicMath.*|.*KpMath.*|.*LeteSansMath.*|.*Lete Sans Math.*|.*Linux Libertine O.*|.*LibertinusMath.*|.*Libertinus Math.*|.*Luciole.*|.*NewCM.*|.*NewComputerModern.*|.*OldStandard-Math.*|.*STIXTwoMath.*|.*STIX Two Math.*|.*IBMPlexMath.*|.*IBM Plex Math.*)$/

/**
 * @description 排除层：常规正文字体 → 非公式（先于 broad 层判定）。
 */
const FORMULA_EXCLUDE_RE
  = /^(?:|BLKFort.*|Cambria.*|EUAlbertina.*|NimbusRomNo9L.*|GlosaMath.*|URWPalladioL.*|CMSS.+|Arial.*|TimesNewRoman.*|SegoeUI.*|CMTT9.*|CMSL10.*|CMTI10.*|CMTI12.*|CMTT10.*|CMR12.*|MeridienLTStd.*|Calibri.*|STIXMathJax_Main.*|.*NewBaskerville.*|.*FranklinGothic.*|.*AGaramondPro.*|.*PalatinoItalCOR.*|.*ITCSymbolStd.*|.*PlantinStd.*|.*DJ5EscrowCond.*|.*ExchangeBook.*|.*DJ5Exchange.*|.*Times.*|.*PalatinoLTStd.*|.*Times New Roman,Italic.*|.*EhrhardtMT.*|.*GillSansMTStd.*|.*MedicineSymbols3.*|.*HardingText.*|.*GraphikNaturel.*|.*HelveticaNeue.*|.*GoudyOldStyleT.*|.*ScalaSansLF.*|.*ScalaLF.*|.*ScalaSansPro.*|.*PetersburgC.*|.*ColiseumC.*|.*Gantari.*|.*OptimaLTStd.*|.*CronosPro.*|.*ACaslon.*|.*Frutiger.*|.*BrandonGrotesque.*|.*FairfieldLH.*|.*CaeciliaLTStd.*|.*Whitney.*|.*Mercury.*|.*SabonLTStd.*|.*AnonymousPro.*|.*SabonLTPro.*|.*ArnoPro.*|.*CharisSIL.*|.*MSReference.*|.*CMUSerif-Roman.*|.*CourierNewPS.*|.*XCharter.*|.*GillSans.*|.*Perpetua.*|.*GEInspira.*|.*AGaramond.*|.*BMath.*|.*MSTT.*|.*Bookinsanity.*|.*ScalySans.*|.*Code2000.*|.*Minion.*|.*JansonTextLT.*|.*MathPack.*|.*Macmillan.*|.*NimbusSan.*|.*Mincho.*|.*Amerigo.*|.*MSGloriolaIIStd.*|.*LinLibertine.*|.*txsys.*)$/

/**
 * @description broad 层：TeX 数学字体族与符号字体 → 公式。
 */
const FORMULA_BROAD_RE
  = /CM[^RB]|(?:MS|XY|MT|BL|RM|EU|LA|RS)[A-Z]|LINE|LCIRCLE|TeX-|rsfs|txsy|wasy|stmary|.*Mono|.*Code|.*Sym|.*Math|AdvP4C4E74|AdvPSSym|AdvP4C4E59/

/**
 * @description 字体名判定是否公式字体（三层：precise → 排除 → broad；子集前缀 "+" 截尾）。
 * @param name pdfium 字体名（可能带 ABCDEF+ 子集前缀）。
 * @param cache 进程级判定缓存（同名只判一次）。
 * @returns true = 公式字体。
 */
export function isFormulasFont(name: string, cache: Map<string, boolean>): boolean {
  const font = String(name || '').split('+').pop() ?? ''
  if (!font)
    return false
  const hit = cache.get(font)
  if (hit !== undefined)
    return hit
  let result = false
  if (FORMULA_PRECISE_RE.test(font))
    result = true
  else if (FORMULA_EXCLUDE_RE.test(font))
    result = false
  else if (FORMULA_BROAD_RE.test(font))
    result = true
  cache.set(font, result)
  return result
}

/**
 * @description 粗略 Unicode 通用类别（覆盖公式判定所需集合）。
 */
function charCategory(cp: number): string {
  if (cp >= 0x300 && cp <= 0x36F)
    return 'Mn'
  if (cp >= 0x483 && cp <= 0x489)
    return 'Mn'
  if (cp >= 0x20D0 && cp <= 0x20FF)
    return 'Mn'
  if (cp >= 0x2070 && cp <= 0x209F)
    return 'Mn'
  if (cp >= 0x2200 && cp <= 0x22FF)
    return 'Sm'
  if (cp >= 0x2A00 && cp <= 0x2AFF)
    return 'Sm'
  if (cp >= 0x2190 && cp <= 0x21FF)
    return 'Sm'
  if (cp >= 0x2300 && cp <= 0x23FF)
    return 'Sm'
  if (cp >= 0x25B2 && cp <= 0x25FF)
    return 'Sm'
  if (cp >= 0x2B00 && cp <= 0x2BFF)
    return 'Sm'
  if (cp >= 0x2100 && cp <= 0x214F)
    return 'So'
  if (cp >= 0xE000 && cp <= 0xF8FF)
    return 'Co'
  if (cp === 0x5E || cp === 0x7E || cp === 0x2C7 || cp === 0x2D8 || cp === 0x2D9 || (cp >= 0x2DC && cp <= 0x2DD))
    return 'Sk'
  return 'C'
}

/**
 * @description 字符级公式起始判定：公式字体 / 数学类 Unicode（Mn·Sm·Sk·Zl·Zp·Zs·Co）/。
 *   希腊字母 / 私有区 / 替换符。BabelDOC 的 [0-9[]•] 起始规则不移植——普通正文数字过于
 *   常见，占位噪声大于收益。
 * @param ch 字符（空串 = 无有效 Unicode）。
 * @param fontFormula 该字符所属字体已判为公式字体。
 */
export function isFormulaStartChar(ch: string, fontFormula: boolean): boolean {
  if (fontFormula)
    return true
  if (!ch)
    return false
  const cp = ch.codePointAt(0) ?? 0
  if (cp === 0xFFFD)
    return true
  if (cp >= 0x370 && cp <= 0x3FF)
    return true
  if (cp >= 0xE000 && cp <= 0xF8FF)
    return true
  const cat = charCategory(cp)
  return cat === 'Mn' || cat === 'Sm' || cat === 'Sk' || cat === 'Zl' || cat === 'Zp' || cat === 'Zs' || cat === 'Co'
}
