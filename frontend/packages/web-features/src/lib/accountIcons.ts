/// <reference lib="es2022.intl" />

export const EMOJI_PREFIX = 'emoji:'
const PNG_PREFIX = 'data:image/png;base64,'
const ICON_SIZE = 64
const MAX_SOURCE_BYTES = 5 * 1024 * 1024
const MAX_ICON_BYTES = 24 * 1024
const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : undefined

/** Keep flags, keycaps, skin tones and family sequences together. */
export function accountEmoji(icon?: string | null): string | null {
  if (!icon?.startsWith(EMOJI_PREFIX)) return null
  const text = icon.slice(EMOJI_PREFIX.length)
  if (text.length > 32 || [...text].length > 16) return null
  if (!/^(?:\p{Regional_Indicator}{2}|[0-9#*]\ufe0f?\u20e3|\p{Extended_Pictographic}[\ufe0e\ufe0f]?\p{Emoji_Modifier}?(?:\u200d\p{Extended_Pictographic}[\ufe0e\ufe0f]?\p{Emoji_Modifier}?)*(?:[\u{e0020}-\u{e007e}]+\u{e007f})?)$/u.test(text)) return null
  if (graphemes && Array.from(graphemes.segment(text)).length !== 1) return null
  return text
}

export function isAccountPng(icon?: string | null): boolean {
  if (!icon?.startsWith(PNG_PREFIX)) return false
  const base64 = icon.slice(PNG_PREFIX.length)
  // PNG signature and first 16 bytes of IHDR, including the 64×64 dimensions.
  return base64.length <= MAX_ICON_BYTES * 4 / 3 && base64.length % 4 === 0 &&
    /^iVBORw0KGgoAAAANSUhEUgAAAEAAAABA[A-Za-z0-9+/]{28,}={0,2}$/.test(base64)
}

export function isValidAccountIcon(icon?: string | null): boolean {
  return !icon || /^[a-z0-9]{1,32}$/.test(icon) || !!accountEmoji(icon) || isAccountPng(icon)
}

export async function thumbnailFromFile(file: File): Promise<string> {
  if (file.size > MAX_SOURCE_BYTES) throw new Error('size')
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const header = String.fromCharCode(...bytes)
  const allowed =
    (file.type === 'image/png' && header.startsWith('\x89PNG\r\n\x1a\n')) ||
    (file.type === 'image/jpeg' && header.startsWith('\xff\xd8\xff')) ||
    (file.type === 'image/webp' && header.startsWith('RIFF') && header.slice(8) === 'WEBP')
  if (!allowed) throw new Error('type')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = ICON_SIZE
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas')
    const scale = ICON_SIZE / Math.max(bitmap.width, bitmap.height)
    const width = bitmap.width * scale
    const height = bitmap.height * scale
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, (ICON_SIZE - width) / 2, (ICON_SIZE - height) / 2, width, height)
    const png = canvas.toDataURL('image/png')
    if (!isAccountPng(png)) throw new Error('png')
    return png
  } finally {
    bitmap.close()
  }
}
