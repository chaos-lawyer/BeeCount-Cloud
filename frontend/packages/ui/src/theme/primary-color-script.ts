/** Local storage key for user's custom primary color (hex). */
export const PRIMARY_COLOR_STORAGE_KEY = 'beecount.primary-color'

/** Default matches mobile `BeeTheme.honeyGold` hex. */
export const DEFAULT_PRIMARY_COLOR = '#F8C91C'

/**
 * 预设色板（对齐 mobile `personalize_page.dart` 的常用色，加上几种互补）。
 * color picker 里先摆这些，用户也可以用 `<input type="color">` 自定义。
 */
export const PRIMARY_COLOR_PRESETS: string[] = [
  '#F8C91C', // 蜂蜜金（默认）
  '#EF4444', // 玫瑰红
  '#EC4899', // 粉
  '#8B5CF6', // 紫
  '#3B82F6', // 蓝
  '#06B6D4', // 青
  '#10B981', // 翠绿
  '#22C55E', // 叶绿
  '#84CC16', // 柠檬
  '#F97316'  // 橙
]

/** 把 #RRGGBB 转 HSL（tailwind CSS variable 需要 `H S% L%` 格式，不带 hsl() 包装）。 */
export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const normalized = hex.trim().replace(/^#/, '')
  const full =
    normalized.length === 3
      ? normalized
          .split('')
          .map((c) => c + c)
          .join('')
      : normalized
  const r = parseInt(full.slice(0, 2), 16) / 255
  const g = parseInt(full.slice(2, 4), 16) / 255
  const b = parseInt(full.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0)
        break
      case g:
        h = (b - r) / d + 2
        break
      case b:
        h = (r - g) / d + 4
        break
    }
    h /= 6
  }
  return {
    h: Number((h * 360).toFixed(2)),
    s: Number((s * 100).toFixed(2)),
    l: Number((l * 100).toFixed(2))
  }
}

/** Choose a foreground against the actual custom fill, including mid-tone colors. */
export function primaryForeground(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const v = parseInt(hex.slice(start, start + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  if (luminance >= 0.28) return '196 39% 13%'
  return luminance >= 0.18 ? '0 0% 0%' : '0 0% 100%'
}

export function applyPrimaryColor(hex: string): void {
  if (typeof document === 'undefined' || !/^#[0-9a-f]{6}$/i.test(hex)) return
  const { h, s, l } = hexToHsl(hex)
  const root = document.documentElement
  const honey = hex.toUpperCase() === DEFAULT_PRIMARY_COLOR
  root.style.setProperty('--primary', `${h} ${s}% ${l}%`)
  root.style.setProperty('--primary-foreground', primaryForeground(hex))
  // Theme switches work through CSS and do not require reapplying the preference.
  root.style.setProperty('--accent-light', honey ? '46 100% 89%' : `${h} ${Math.min(s, 65)}% 92%`)
  root.style.setProperty('--accent-dark', honey ? '44 49% 19%' : `${h} ${Math.min(s, 42)}% 19%`)
  root.style.setProperty('--accent-ink', honey ? '42 100% 23%' : `${h} ${Math.min(s, 55)}% 22%`)
  root.style.setProperty('--accent-ink-dark', honey ? '45 100% 70%' : `${h} ${Math.min(s, 65)}% 84%`)
}

/** 初次加载时从 localStorage 读；没有则用默认色。不写 style.setProperty
 *  —— 调用方负责触发 applyPrimaryColor（通常放 provider 里）。 */
export function initialPrimaryColor(): string {
  if (typeof window === 'undefined') return DEFAULT_PRIMARY_COLOR
  const raw = window.localStorage.getItem(PRIMARY_COLOR_STORAGE_KEY)
  if (typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw)) return raw
  return DEFAULT_PRIMARY_COLOR
}

/** 用户是否在 web 本地显式改过主题色。PrimaryColorProvider 用来决定 server
 *  下发的偏好该不该覆盖当前色：有 override 就尊重本地；没有就跟 server 走。 */
export function hasLocalPrimaryColorOverride(): boolean {
  if (typeof window === 'undefined') return false
  const raw = window.localStorage.getItem(PRIMARY_COLOR_STORAGE_KEY)
  return typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw)
}

export function persistPrimaryColor(hex: string): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(PRIMARY_COLOR_STORAGE_KEY, hex)
}
