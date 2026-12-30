import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '@beecount/ui'
import type { AdminDevice } from '@beecount/api-client'
import { OpsDevicesPanel } from '@beecount/web-features'
import { dictionaries } from './i18n'

function device(id: string, overrides: Partial<AdminDevice> = {}): AdminDevice {
  return {
    id, is_current: false, user_id: 'owner', user_email: 'owner@example.com', name: 'Phone',
    platform: 'android', app_version: null, os_version: null, device_model: null,
    last_ip: null, created_at: '2026-01-02T03:00:00Z', last_seen_at: '2026-01-02T03:00:00Z',
    is_online: false, ...overrides,
  }
}

function panel(...rows: AdminDevice[]) {
  return renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <OpsDevicesPanel rows={rows} sessionUserId="owner" onReload={vi.fn()} onRemove={vi.fn()} />
    </LocaleProvider>
  )
}

describe('登录设备删除权限与会话分组', () => {
  it('只对本人其他登录设备提供删除入口，包括离线设备', () => {
    expect(panel(device('1'))).toContain('Remove device')
    expect(panel(device('2', { user_id: 'other' }))).not.toContain('Remove')
    expect(panel(device('3', { is_current: undefined }))).not.toContain('Remove')
    const current = panel(device('4', { is_current: true }))
    expect(current).toContain('This device')
    expect(current).not.toContain('Remove')
  })

  it('同名同型号的登录合并时仍标注当前设备，要求选择具体会话', () => {
    const group = panel(device('1'), device('2', { is_current: true }))
    expect(group).toContain('This device')
    expect(group).toContain('Remove a session')
    expect(group).not.toContain('Remove device')
  })

  it('管理员看到同名设备时仍按用户分组', () => {
    const rows = panel(device('1'), device('2', { user_id: 'other' }))
    expect(rows.match(/Remove device/g)).toHaveLength(1)
    expect(rows).not.toContain('Remove a session')
  })
})
