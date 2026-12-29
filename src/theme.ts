// The panel's greys come from the editor's own theme, so that it looks at home in any of them. A drawing cannot read the
// page's variables, so the panel reads them and works the rest out here.
export type Rgb = readonly [number, number, number]

/** `#rgb`, `#rrggbb` with or without opacity, `rgb()` and `rgba()`; anything else is not known. */
export const rgbIn = (s: string): Rgb | null => {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(s.trim())?.[1]
  if (hex && hex.length !== 5 && hex.length !== 7) {
    const full = hex.length < 6 ? [...hex].map(c => c + c).join('') : hex
    return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb
  }
  const parts = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/i.exec(s.trim())
  return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3])] : null
}
export const hexOf = (c: Rgb): string => `#${c.map(x => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('')}`
export const mix = (a: Rgb, b: Rgb, share: number): Rgb => [0, 1, 2].map(i => a[i]! + (b[i]! - a[i]!) * share) as unknown as Rgb

const WHITE: Rgb = [255, 255, 255]
const BLACK: Rgb = [0, 0, 0]
const light = (c: Rgb): number => {
  const [r, g, b] = c.map(x => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
/** The color itself where it can be read on this ground, or else only as much lighter or darker as that takes. */
export const legible = (c: Rgb, ground: Rgb, least: number): Rgb => {
  const to = contrast(WHITE, ground) > contrast(BLACK, ground) ? WHITE : BLACK
  for (let share = 0; share < 1; share += 0.04) {
    const tried = mix(c, to, share)
    if (contrast(tried, ground) >= least) return tried
  }
  return to
}

export type Ground = { card: Rgb; track: string; line: string; hollow: string; text: string; soft: string; faint: string; isDark: boolean }
const USUAL = { dark: [[24, 24, 24], [204, 204, 204]], light: [[248, 248, 248], [59, 59, 59]] } as const

/** Everything grey, from the side bar's ground and its text. */
export const groundOf = (isDark: boolean, back = '', ink = ''): Ground => {
  const usual = USUAL[isDark ? 'dark' : 'light']
  const base = rgbIn(back) ?? usual[0]
  const text = legible(mix(rgbIn(ink) ?? usual[1], isDark ? WHITE : BLACK, 0.5), base, 9)
  const card = mix(base, text, isDark ? 0.075 : 0.045)
  const on = (share: number): Rgb => mix(card, text, share)
  return {
    isDark, card, text: hexOf(text),
    track: hexOf(on(0.13)), line: hexOf(on(0.16)), hollow: hexOf(on(0.34)),
    soft: hexOf(legible(on(0.68), card, 6)), faint: hexOf(legible(on(0.52), card, 4.6)),
  }
}
