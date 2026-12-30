import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import {
  fetchAdminDevices,
  fetchAdminUsers,
  fetchCloudVersion,
  revokeDevice,
  type AdminDevice,
  type UserAdmin,
} from '@beecount/api-client'
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useT,
  useToast,
} from '@beecount/ui'
import { OpsDevicesPanel } from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import { localizeError } from '../../i18n/errors'

import { DeviceSyncDetails } from './DeviceSyncDetails'

type WindowDays = '30' | 'all'

/**
 * 设备管理页 —— 普通用户看自己的 session,admin 可以按用户筛选 + 看全量。
 * "窗口" 下拉控制 active_within_days(默认 30 天,全部 = 0 传给后端)。
 */
export function SettingsDevicesPage() {
  const [params, setParams] = useSearchParams()
  const id = params.get('device')
  if (!id) return <DevicesList />
  return <DeviceSyncDetails key={id} deviceId={id} onBack={() => {
    const next = new URLSearchParams(params)
    next.delete('device')
    setParams(next, { replace: true })
  }} />
}

function DevicesList() {
  const t = useT()
  const toast = useToast()
  const { token, sessionUserId, isAdmin, isAdminResolved } = useAuth()

  const listRequest = useRef(0)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [rows, setRows] = useState<AdminDevice[]>([])
  const [listQuery, setListQuery] = useState('')
  const [listUserFilter, setListUserFilter] = useState('__all__')
  const [windowDays, setWindowDays] = useState<WindowDays>('30')
  const [adminUsers, setAdminUsers] = useState<UserAdmin[]>([])
  const [recommendedAppVersion, setRecommendedAppVersion] = useState<string | null>(null)

  const notifyError = useCallback(
    (err: unknown) => toast.error(localizeError(err, t), t('notice.error')),
    [toast, t]
  )

  const refresh = useCallback(async (offset = 0) => {
    const request = ++listRequest.current
    setLoading(true)
    try {
      const devices = await fetchAdminDevices(token, {
        user_id: isAdmin && listUserFilter !== '__all__' ? listUserFilter : undefined,
        q: listQuery || undefined,
        active_within_days: windowDays === 'all' ? 0 : 30,
        limit: 200,
        offset,
      })
      if (request !== listRequest.current) return
      setRows(previous => {
        if (!offset) return devices.items
        const merged = new Map(previous.map(row => [row.id, row]))
        for (const row of devices.items) merged.set(row.id, row)
        return Array.from(merged.values())
      })
      setHasMore(devices.items.length > 0 && offset + devices.items.length < devices.total)
    } catch (err) {
      if (request === listRequest.current) notifyError(err)
    } finally {
      if (request === listRequest.current) setLoading(false)
    }
  }, [token, isAdmin, listUserFilter, listQuery, windowDays, notifyError])

  async function removeDevice(device: AdminDevice) {
    if (!sessionUserId || device.user_id !== sessionUserId || device.is_current !== false) return false
    try {
      await revokeDevice(token, device.id)
      // 忽略删除前发起的列表请求，防止旧响应把设备加回来。
      listRequest.current++
      setLoading(false)
      setRows(previous => previous.filter(row => row.id !== device.id))
      toast.success(t('ops.devices.removed'))
      return true
    } catch (err) {
      notifyError(err)
      return false
    }
  }

  // admin 用户列表:仅 admin 才拉,非 admin 不渲染筛选下拉。
  useEffect(() => {
    if (!isAdminResolved || !isAdmin) return
    let cancelled = false
    const run = async () => {
      try {
        const users = await fetchAdminUsers(token, { limit: 500 })
        if (!cancelled) setAdminUsers(users.items)
      } catch (err) {
        if (!cancelled) notifyError(err)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [token, isAdmin, isAdminResolved, notifyError])

  useEffect(() => {
    let cancelled = false
    void fetchCloudVersion()
      .then((info) => {
        if (!cancelled) {
          setRecommendedAppVersion(info.recommended_app_version ?? null)
        }
      })
      .catch(() => {
        // Ignore version lookup failures on the devices list.
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!isAdminResolved) return
    void refresh()
    return () => { listRequest.current++ }
  }, [isAdminResolved, refresh])

  return (
    <div className="space-y-4">
      <div className="bc-toolbar flex flex-wrap items-center gap-3">
        <Input
          className="h-9 w-[220px] bg-muted lg:w-[320px]"
          placeholder={t('shell.placeholder.keyword')}
          value={listQuery}
          onChange={(event) => setListQuery(event.target.value)}
        />
        {isAdmin ? (
          <Select value={listUserFilter} onValueChange={setListUserFilter}>
            <SelectTrigger className="h-9 w-[240px] bg-muted shadow-sm">
              <SelectValue placeholder={t('shell.userFilter')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{t('shell.allUsers')}</SelectItem>
              {adminUsers.map((user) => (
                <SelectItem key={user.id} value={user.id}>
                  {user.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <Select value={windowDays} onValueChange={(value) => setWindowDays(value as WindowDays)}>
          <SelectTrigger className="h-9 w-[180px] bg-muted shadow-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="30">{t('ops.devices.window.30d')}</SelectItem>
            <SelectItem value="all">{t('ops.devices.window.all')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <OpsDevicesPanel
        key={sessionUserId}
        rows={rows}
        sessionUserId={sessionUserId}
        onRemove={removeDevice}
        onReload={() => void refresh()}
        recommendedAppVersion={recommendedAppVersion}
      />
      {hasMore && (
        <div className="flex justify-center">
          <Button variant="outline" disabled={loading} onClick={() => void refresh(rows.length)}>
            {t(loading ? 'common.loading' : 'ops.devices.loadMore')}
          </Button>
        </div>
      )}
    </div>
  )
}
