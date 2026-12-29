import { useEffect, useId, useRef, useState } from 'react'
import {
  Activity,
  Archive,
  Bot,
  Brush,
  Info,
  Key,
  Languages,
  LogOut,
  Moon,
  Smartphone,
  ScrollText,
  Sun,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react'

import type { AppSection, NavItem } from '@beecount/web-features'
import { useLocale, useT, useTheme } from '@beecount/ui'

// Settings 子项的 key → icon 映射。avatarMenuItems 动态传入,根据 item.key
// 反查对应 icon。新增 settings 子页时在这里加一行即可。
const SETTINGS_ICONS: Record<string, LucideIcon> = {
  'settings-profile': User,
  'settings-ai': Bot,
  'settings-health': Activity,
  'settings-devices': Smartphone,
  'settings-developer': Key,
}

interface Props {
  profileMe: {
    email: string
    display_name: string | null
    avatar_url: string | null
    avatar_version: number | null
  }
  currentSection: AppSection
  isAdminUser: boolean
  avatarMenuItems: NavItem[]
  onNavigate: (section: AppSection) => void
  onLogout: () => void
  onOpenAbout: () => void
  onOpenLogs: () => void
}

export function AvatarDropdown({
  profileMe,
  currentSection,
  isAdminUser,
  avatarMenuItems,
  onNavigate: navigate,
  onLogout,
  onOpenAbout,
  onOpenLogs,
}: Props) {
  const t = useT()
  const { locale, setLocale } = useLocale()
  const { mode: themeMode, setMode: setThemeMode } = useTheme()

  const [open, setOpen] = useState<'hover' | 'pinned' | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const onNavigate = (section: AppSection) => {
    setOpen(null)
    navigate(section)
  }
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(null)
      if (root.current?.contains(document.activeElement)) trigger.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const avatarSrc = withAvatarCacheBust(profileMe.avatar_url, profileMe.avatar_version)

  return (
    <div ref={root} className="relative"
      onPointerEnter={e => { if (e.pointerType === 'mouse') setOpen(value => value ?? 'hover') }}
      onPointerLeave={() => setOpen(value => value === 'hover' ? null : value)}>
      <button
        type="button"
        ref={trigger}
        aria-expanded={!!open}
        aria-controls={menuId}
        aria-label={profileMe.display_name || profileMe.email}
        onClick={() => setOpen(value => value === 'pinned' ? null : 'pinned')}
        className="flex size-9 shrink-0 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        title={profileMe.display_name || profileMe.email}
      >
        {avatarSrc ? (
          <img
            // key 跟 avatar_version 绑定:服务端 bump 版本号后 React 会重挂载
            // <img>,彻底绕开浏览器 disk cache 把旧帧当新 URL 继续复用的场景
            key={profileMe.avatar_version ?? 0}
            src={avatarSrc}
            alt=""
            className="h-8 w-8 shrink-0 rounded-full border border-border/40 object-cover"
          />
        ) : (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border/40 bg-muted text-[11px] font-semibold text-muted-foreground">
            {(profileMe.display_name || profileMe.email).slice(0, 1).toUpperCase()}
          </div>
        )}
      </button>
      <div id={menuId} hidden={!open} onFocus={() => setOpen('pinned')}
        className="absolute right-0 top-full z-50 w-64 max-w-[calc(100vw-2rem)] pt-2 text-foreground">
        <div className="max-h-[calc(100dvh-6rem)] overflow-y-auto overscroll-contain rounded-xl border border-border/60 bg-card/95 p-1.5 shadow-xl backdrop-blur">
          {/* 头部:角色标识 + email。display_name 跟 email 重复已删;
              admin/user 用 ShieldCheck/UserRound 区分 + tooltip 显示完整角色名。 */}
          <div className="flex items-center gap-1.5 px-2 py-2">
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-muted-foreground"
              title={profileMe.email}
            >
              {profileMe.email}
            </span>
            <span
              className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                isAdminUser
                  ? 'bg-secondary text-secondary-foreground'
                  : 'bg-muted text-muted-foreground'
              }`}
            >
              {isAdminUser
                ? t('enum.platformRole.admin')
                : t('enum.platformRole.user')}
            </span>
          </div>
          <div className="mx-1 h-px bg-border/60" />

          {/* Settings 组:avatarMenuItems 动态传入 */}
          <GroupLabel>{t('nav.group.settings')}</GroupLabel>
          {avatarMenuItems.map((item) => (
            <MenuButton
              key={item.key}
              icon={SETTINGS_ICONS[item.key]}
              active={currentSection === item.key}
              onClick={() => onNavigate(item.key)}
            >
              {t(item.labelKey)}
            </MenuButton>
          ))}

          {/* Admin 组(仅 admin) */}
          {isAdminUser ? (
            <>
              <Divider />
              <GroupLabel>{t('nav.group.admin')}</GroupLabel>
              <MenuButton
                icon={Users}
                active={currentSection === 'admin-users'}
                onClick={() => onNavigate('admin-users')}
              >
                {t('nav.users')}
              </MenuButton>
              <MenuButton
                icon={Archive}
                active={currentSection === 'admin-backup'}
                onClick={() => onNavigate('admin-backup')}
              >
                {t('nav.backup')}
              </MenuButton>
              <MenuButton
                icon={Brush}
                active={currentSection === 'admin-data-cleanup'}
                onClick={() => onNavigate('admin-data-cleanup')}
              >
                {t('nav.dataCleanup')}
              </MenuButton>
              <MenuButton icon={ScrollText} onClick={() => { setOpen(null); onOpenLogs() }}>
                {t('logs.open')}
              </MenuButton>
            </>
          ) : null}

          {/* Info 组:关于 —— 合并旧的「更新日志」+「GitHub 仓库」两条菜单 */}
          <Divider />
          <GroupLabel>{t('avatar.group.info')}</GroupLabel>
          <MenuButton icon={Info} onClick={() => { setOpen(null); onOpenAbout() }}>
            {t('avatar.about')}
          </MenuButton>

          {/* Preferences 组:主题 / 语言 — inline segmented control,
              不收子菜单。原 AppHeader 的 Theme/Language 图标搬到这里。 */}
          <Divider />
          <GroupLabel>{t('avatar.group.preferences')}</GroupLabel>
          <PreferenceRow icon={themeMode === 'dark' ? Moon : Sun} label={t('shell.theme')}>
            <Segment
              active={themeMode === 'system'}
              onClick={() => setThemeMode('system')}
              title={t('theme.system')}
            >
              {t('theme.systemShort')}
            </Segment>
            <Segment
              active={themeMode === 'light'}
              onClick={() => setThemeMode('light')}
              title={t('theme.light')}
            >
              <Sun className="h-3 w-3" />
            </Segment>
            <Segment
              active={themeMode === 'dark'}
              onClick={() => setThemeMode('dark')}
              title={t('theme.dark')}
            >
              <Moon className="h-3 w-3" />
            </Segment>
          </PreferenceRow>
          <PreferenceRow icon={Languages} label={t('shell.language')}>
            <Segment
              active={locale === 'zh-CN'}
              onClick={() => setLocale('zh-CN')}
              title="简体中文"
            >
              简
            </Segment>
            <Segment
              active={locale === 'zh-TW'}
              onClick={() => setLocale('zh-TW')}
              title="繁體中文"
            >
              繁
            </Segment>
            <Segment active={locale === 'en'} onClick={() => setLocale('en')} title="English">
              EN
            </Segment>
            <Segment active={locale === 'it'} onClick={() => setLocale('it')} title="Italiano">
              IT
            </Segment>
          </PreferenceRow>

          {/* Actions:logout */}
          <Divider />
          <GroupLabel>{t('avatar.group.actions')}</GroupLabel>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-destructive hover:bg-destructive/10"
            onClick={() => { setOpen(null); onLogout() }}
          >
            <LogOut className="h-3.5 w-3.5" />
            {t('shell.logout')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** 头像 URL cache-bust:服务端 bump version 时拼 `?v=<version>` 让浏览器
 *  disk cache 失效(不走 `key={version}` 只是 React 层重挂,不一定能迫使
 *  浏览器重下资源;两层兜底才稳)。 */
function withAvatarCacheBust(
  url: string | null | undefined,
  version: number | null | undefined,
): string {
  if (!url) return ''
  if (version == null) return url
  const separator = url.includes('?') ? '&' : '?'
  if (/[?&]v=\d+/.test(url)) {
    return url.replace(/([?&])v=\d+/, `$1v=${version}`)
  }
  return `${url}${separator}v=${version}`
}

// --- 小工具组件,本文件内自用,不 export ---

function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-1 pb-1 pt-1 text-[11px] uppercase tracking-wider text-muted-foreground">
      {children}
    </div>
  )
}

function Divider() {
  return <div className="mx-1 my-1 h-px bg-border/60" />
}

function MenuButton({
  children,
  active,
  onClick,
  icon: Icon,
}: {
  children: React.ReactNode
  active?: boolean
  onClick: () => void
  /** lucide-react icon 组件,统一 14px(h-3.5 w-3.5) */
  icon?: LucideIcon
}) {
  return (
    <button
      type="button"
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] ${
        active
          ? 'bg-secondary text-secondary-foreground'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground'
      }`}
      onClick={onClick}
    >
      {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" /> : null}
      <span className="flex-1 truncate">{children}</span>
    </button>
  )
}

/** 偏好行:左侧 icon + label,右侧 segmented buttons。padding / 排版跟 MenuButton 对齐。 */
function PreferenceRow({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5 text-[13px] text-muted-foreground">
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span className="flex-1 truncate">{label}</span>
      <div className="inline-flex items-center overflow-hidden rounded-md border border-border/60">
        {children}
      </div>
    </div>
  )
}

/** segmented 单个段。active 高亮主题色,其余 muted。 */
function Segment({
  children,
  active,
  onClick,
  title,
}: {
  children: React.ReactNode
  active: boolean
  onClick: () => void
  title?: string
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`flex h-6 min-w-[26px] items-center justify-center px-1.5 text-[11px] font-medium transition-colors first:border-l-0 [&+button]:border-l [&+button]:border-border/60 ${
        active
          ? 'bg-secondary text-secondary-foreground'
          : 'bg-card text-muted-foreground hover:bg-muted'
      }`}
    >
      {children}
    </button>
  )
}
