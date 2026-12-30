import { useEffect, useState, type CSSProperties } from 'react'
import { Shapes } from 'lucide-react'

import { resolveMaterialIconName } from '../lib/categoryIconMap'

interface Props {
  icon: string | null | undefined
  iconType: string | null | undefined
  iconCloudFileId?: string | null
  iconPreviewUrlByFileId?: Record<string, string>
  fallbackLabel?: string
  className?: string
  style?: CSSProperties
  /** 字体像素大小,默认 20px(分类卡片小方块)。决定 Material Symbols 字号。 */
  size?: number
  /** 图标颜色,默认 `currentColor`(继承父元素)。 */
  color?: string
}

// Font ligature names can be several words long. Never paint that text over
// the category label when the optional web font is blocked or still loading.
let symbolFont: Promise<boolean> | undefined
let symbolsReady = false

function useSymbolFont() {
  const [ready, setReady] = useState(symbolsReady)
  useEffect(() => {
    if (ready || !document.fonts) return
    let active = true
    symbolFont ??= document.fonts.load('24px "Material Symbols Outlined"')
      .then(fonts => (symbolsReady = fonts.length > 0))
      .catch(() => false)
    void symbolFont.then(ok => { if (active && ok) setReady(true) })
    return () => { active = false }
  }, [ready])
  return ready
}

/**
 * 分类图标渲染。三种数据来源按优先级:
 * 1. `iconType='custom'` + 云端文件 → 从 `iconPreviewUrlByFileId` 取预签 URL
 * 2. `iconType='custom'` + URL/data URI → 直接当 <img>
 * 3. 其他(material)→ Material Symbols Outlined 字体 ligature 渲染
 *
 * 使用应用内置的 Material Symbols 字体子集，离线也能展示。
 * 字体未就绪时优先显示分类首字。
 */
export function CategoryIcon({
  icon,
  iconType,
  iconCloudFileId,
  iconPreviewUrlByFileId,
  fallbackLabel,
  className,
  style,
  size = 20,
  color,
}: Props) {
  const hasSymbols = useSymbolFont()
  const normalized = (icon || '').trim()
  const kind = (iconType || 'material').trim() || 'material'
  const cloudFileId = typeof iconCloudFileId === 'string' ? iconCloudFileId.trim() : ''
  const cloudPreview = cloudFileId ? iconPreviewUrlByFileId?.[cloudFileId] : undefined

  if (kind === 'custom' && cloudPreview) {
    return (
      <img
        alt=""
        className={className}
        src={cloudPreview}
        style={{ width: size, height: size, objectFit: 'cover', ...style }}
      />
    )
  }
  if (kind === 'custom' && /^(https?:\/\/|data:image\/|\/)/.test(normalized)) {
    return (
      <img
        alt=""
        className={className}
        src={normalized}
        style={{ width: size, height: size, objectFit: 'cover', ...style }}
      />
    )
  }
  // iconType='custom' + 有 cloud file id + cache 里 entry 还是 undefined →
  // **下载中**(AttachmentCache 区分:undefined=未尝试/in-flight,空串=已尝试
  // 但 fail/non-image,blob URL=已加载完成)。这种情况下不要先渲 sync fallback
  // 再切 img,中间帧会闪一下。返回透明占位,占住宽高不挪位。
  if (
    kind === 'custom' &&
    cloudFileId &&
    iconPreviewUrlByFileId &&
    iconPreviewUrlByFileId[cloudFileId] === undefined
  ) {
    return (
      <span
        aria-hidden
        style={{
          display: 'inline-block',
          width: size,
          height: size,
          ...style,
        }}
      />
    )
  }
  if (!hasSymbols) {
    const initial = Array.from(fallbackLabel?.trim() || '')[0]
    return initial ? (
      <span aria-hidden className={className} style={{ color, fontSize: size * 0.78, lineHeight: 1, ...style }}>
        {initial}
      </span>
    ) : <Shapes aria-hidden className={className} style={style} color={color} size={size} />
  }
  // iconType='custom' 但既没有 cloud blob 也不是合法 URL —— 大概率是 app 端
  // 上传时本地文件已经丢了(_uploadCategoryIcons 静默 skip),server 端
  // icon_cloud_file_id 留空,或者 cache 已经下载失败(空串)。这种情况下用
  // 'sync' 半透明字形作为"未同步"提示,跟默认 'category' 图标区分开。
  if (kind === 'custom') {
    return (
      <span
        aria-hidden
        title="custom icon not synced"
        className={`material-symbols-outlined ${className || ''}`.trim()}
        style={{
          fontSize: size,
          lineHeight: 1,
          color: color || 'currentColor',
          opacity: 0.45,
          fontVariationSettings: `'FILL' 0, 'wght' 400, 'GRAD' 0, 'opsz' ${size}`,
          ...style,
        }}
      >
        sync
      </span>
    )
  }

  const name = resolveMaterialIconName(normalized, kind === 'material' ? fallbackLabel : undefined)
  return (
    <span
      aria-hidden
      className={`material-symbols-outlined ${className || ''}`.trim()}
      style={{
        fontSize: size,
        lineHeight: 1,
        color: color || 'currentColor',
        // 这里显式重申 variation-settings,防止宿主页面有别的字体层级干扰。
        // opsz 必须跟 fontSize 对齐才能拿到最佳笔画粗细。
        fontVariationSettings: `'FILL' 0, 'wght' 400, 'GRAD' 0, 'opsz' ${size}`,
        ...style,
      }}
    >
      {name}
    </span>
  )
}
