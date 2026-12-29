import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ChartNoAxesCombined, CreditCard, Folder, House, Upload, Wallet } from 'lucide-react'

import { Button, Input, useLocale, useT } from '@beecount/ui'
import type { SystemAccountGroup } from '@beecount/api-client'

import { accountBrandIconUrl, accountBrands, bankBrandLabel, generalAccountIcons, getAccountBrand, resolveAccountBrand } from '../lib/accountBrands'
import { accountEmoji, EMOJI_PREFIX, isAccountPng, isValidAccountIcon, thumbnailFromFile } from '../lib/accountIcons'

// 账户类型 → 品牌 SVG 图标路径。SVG 已从 BeeCount (mobile) `assets/icons/*.svg`
// 拷到 `web/public/icons/account/`，公共资源目录直接通过 URL 访问即可（不用
// 打包到 bundle）。`other` 回退到 `other_account.svg`，其它直接同名。
export const ACCOUNT_TYPE_ICON_URL: Record<string, string> = {
  cash: '/icons/account/cash.svg?v=lucide1',
  bank_card: '/icons/account/bank_card.svg',
  alipay: '/icons/account/alipay.svg',
  wechat: '/icons/account/wechat.svg',
  other: '/icons/account/other_account.svg',
  credit_card: '/icons/account/credit_card.svg',
  loan: '/icons/account/loan.svg',
  investment: '/icons/account/investment.svg',
  deposit: '/icons/account/deposit.svg',
  social_fund: '/icons/account/social_fund.svg',
  insurance: '/icons/account/insurance.svg',
  real_estate: '/icons/account/real_estate.svg',
  vehicle: '/icons/account/vehicle.svg',
  receivable: '/icons/account/receivable.svg',
}

export function AccountIcon({
  type, name, bankName, brandIcon, size = 28
}: {
  type: string
  name?: string
  bankName?: string | null
  brandIcon?: string | null
  size?: number
}) {
  const emoji = accountEmoji(brandIcon)
  if (emoji) {
    return <span aria-hidden className="grid shrink-0 place-items-center select-none leading-none" style={{ width: size, height: size, fontSize: size * 0.86 }}>{emoji}</span>
  }
  const generic = Object.prototype.hasOwnProperty.call(ACCOUNT_TYPE_ICON_URL, type)
    ? ACCOUNT_TYPE_ICON_URL[type] : ACCOUNT_TYPE_ICON_URL.other
  const upload = isAccountPng(brandIcon) ? brandIcon : null
  const brand = upload ? undefined : resolveAccountBrand(type, name, bankName, brandIcon)
  const src = upload ?? (brand ? accountBrandIconUrl(brand.key) : generic)
  // Square card artwork follows the rounded corners of the bundled bank logos.
  const roundCard = brand && (brand.key === 'cash' || generalAccountIcons.includes(brand))
  return (
    <img
      key={src}
      src={src}
      alt=""
      width={size}
      height={size}
      className="block shrink-0 select-none object-contain"
      style={roundCard ? { borderRadius: '26%' } : undefined}
      draggable={false}
      onError={src !== generic ? (event) => {
        if (!event.currentTarget.src.endsWith(generic)) {
          event.currentTarget.style.removeProperty('border-radius')
          event.currentTarget.src = generic
        }
      } : undefined}
    />
  )
}

const defaultGroupIcons = {
  daily: Wallet,
  liability: CreditCard,
  investment: ChartNoAxesCombined,
  fixed_receivable: House
}

export function AccountGroupIcon({ preset, icon, size = 20 }: {
  preset?: SystemAccountGroup
  icon?: string | null
  size?: number
}) {
  if (getAccountBrand(icon) || accountEmoji(icon) || isAccountPng(icon)) {
    return <AccountIcon type="other" brandIcon={icon} size={size} />
  }
  const DefaultIcon = preset ? defaultGroupIcons[preset] : Folder
  return <DefaultIcon aria-hidden size={size} className="shrink-0 text-muted-foreground" />
}

export function AccountIconPicker({
  label, value, onChange, onUploading, defaultLabel, disabled, preview
}: {
  label: string
  value?: string | null
  onChange: (value: string) => void
  onUploading: (uploading: boolean) => void
  defaultLabel?: string
  disabled?: boolean
  preview: ReactNode
}) {
  const t = useT()
  const { locale } = useLocale()
  const id = useId()
  const file = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<'builtIn' | 'emoji' | null>(null)
  const [error, setError] = useState(false)
  const [uploading, setUploading] = useState(false)
  const active = useRef(false)
  // The user may edit other account fields while decoding the image.
  const latestChange = useRef(onChange)
  latestChange.current = onChange
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      onUploading(false)
    }
  }, [onUploading])

  const choose = (next: string) => {
    setError(false)
    setMode(null)
    onChange(next)
  }
  const upload = async (image: File) => {
    setUploading(true)
    onUploading(true)
    setError(false)
    try {
      const png = await thumbnailFromFile(image)
      if (active.current) {
        setMode(null)
        latestChange.current(png)
      }
    } catch {
      if (active.current) setError(true)
    } finally {
      if (active.current) {
        setUploading(false)
        onUploading(false)
      }
    }
  }
  const brand = getAccountBrand(value)
  const emoji = value?.startsWith(EMOJI_PREFIX) ? value.slice(EMOJI_PREFIX.length) : ''
  const current = !value ? (defaultLabel ?? t('accounts.icon.default')) :
    brand ? bankBrandLabel(brand, locale) : value.startsWith(EMOJI_PREFIX) ? 'Emoji' :
      isAccountPng(value) ? t('accounts.icon.image') : t('accounts.icon.builtIn')
  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled || uploading}>
      <legend className="text-sm font-medium">{label}</legend>
      <div className="flex items-center gap-3">
        {preview}
        <span className="flex-1 truncate text-sm text-muted-foreground">{current}</span>
        {value ? <Button variant="ghost" size="sm" type="button" onClick={() => choose('')}>
          {defaultLabel ?? t('accounts.icon.reset')}
        </Button> : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" variant={mode === 'builtIn' ? 'secondary' : 'outline'} size="sm"
          aria-expanded={mode === 'builtIn'} onClick={() => { setError(false); setMode(mode === 'builtIn' ? null : 'builtIn') }}>
          {t('accounts.icon.builtIn')}
        </Button>
        <Button type="button" variant={mode === 'emoji' ? 'secondary' : 'outline'} size="sm"
          aria-expanded={mode === 'emoji'} onClick={() => { setError(false); setMode(mode === 'emoji' ? null : 'emoji') }}>
          Emoji
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => file.current?.click()}>
          <Upload size={14} aria-hidden />{t('accounts.icon.upload')}
        </Button>
        <input hidden type="file" accept="image/png,image/jpeg,image/webp" ref={file}
          aria-label={t('accounts.icon.upload')} onChange={(e) => {
            const image = e.target.files?.[0]
            e.target.value = ''
            if (image) void upload(image)
          }} />
      </div>
      {mode === 'builtIn' ? (
        <div className="grid max-h-48 grid-cols-[repeat(auto-fill,minmax(40px,1fr))] gap-1 overflow-y-auto p-1">
          {accountBrands.map((item) => {
            const name = bankBrandLabel(item, locale)
            return (
              <button type="button" title={name} aria-label={name} aria-pressed={value === item.key}
                key={item.key} className="grid h-10 place-items-center rounded-lg hover:bg-muted aria-pressed:ring-2 aria-pressed:ring-primary"
                onClick={() => choose(item.key)}>
                <AccountIcon type="other" brandIcon={item.key} size={26} />
              </button>
            )
          })}
        </div>
      ) : mode === 'emoji' ? (
        <Input autoFocus id={id} value={emoji} placeholder={t('accounts.icon.emojiHint')}
          aria-label={t('accounts.icon.emojiHint')} maxLength={34}
          onChange={(e) => onChange(EMOJI_PREFIX + e.target.value.trim())} />
      ) : null}
      {error || !isValidAccountIcon(value) ? (
        <p role="alert" className="text-xs text-destructive">
          {t(error ? 'accounts.icon.invalidFile' : 'accounts.icon.emojiHint')}
        </p>
      ) : null}
    </fieldset>
  )
}
