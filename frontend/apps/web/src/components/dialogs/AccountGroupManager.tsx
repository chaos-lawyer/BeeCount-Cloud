import { useId, useMemo, useState } from 'react'
import { ArrowUpDown, ChevronRight, Folders, Plus } from 'lucide-react'

import {
  ApiError, patchAccountGroups,
  type AccountGroups, type CustomAccountGroup, type ReadAccount, type SystemAccountGroup
} from '@beecount/api-client'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Input, Label, useT, useToast
} from '@beecount/ui'
import {
  ACCOUNT_TYPE_GROUPS, AccountGroupIcon, AccountIcon, AccountIconPicker, isValidAccountIcon, useSingleFlight
} from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import {
  emptyAccountGroups, isDuplicateGroupName, newAccountGroup, removeAccountGroup, saveAccountGroup,
  setDefaultGroupRemoved, setSystemGroupIcon
} from '../../lib/accountGroups'
import { AccountOrderEditor } from './AccountOrderEditor'

type Editor = {
  // Pin this version while editing. A profile_change event must not hide a concurrent edit.
  base: AccountGroups
  draft: CustomAccountGroup
  preset?: SystemAccountGroup
}

export function AccountGroupManager({ rows }: { rows: ReadAccount[] }) {
  const t = useT()
  const toast = useToast()
  const nameId = useId()
  const { profileMe, token, refreshProfile } = useAuth()
  const layout = profileMe?.appearance?.account_groups ?? emptyAccountGroups
  const [open, setOpen] = useState(false)
  const [editor, edit] = useState<Editor | null>(null)
  const [sorting, setSorting] = useState<{ base: AccountGroups, draft: AccountGroups } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const { saving, guard } = useSingleFlight()

  const draft = editor?.draft
  const existing = !!editor?.preset || editor?.base.groups.some((group) => group.id === draft?.id)
  const name = draft?.name.trim() ?? ''
  const duplicate = editor && !editor.preset && isDuplicateGroupName(editor.base, editor.draft, [
    ...ACCOUNT_TYPE_GROUPS.map(({ labelKey }) => t(labelKey)), t('accounts.groups.ungrouped')
  ])
  const tooLong = [...name].length > 32
  const invalid = !name || duplicate || tooLong || !isValidAccountIcon(draft?.icon)
  const reset = () => {
    edit(null)
    setSorting(null)
    setError('')
    setDeleting(false)
  }

  const persist = (next: AccountGroups) => guard(async () => {
    if (next.version !== layout.version) {
      setError(t('accounts.groups.conflict'))
      return
    }
    setError('')
    try {
      const profile = await patchAccountGroups(token, next)
      if (!profile) {
        setError(t('accounts.groups.unsupported'))
        return
      }
      await refreshProfile(profile)
      if (sorting) setOpen(false)
      reset()
      toast.success(t(sorting ? 'accounts.groups.sorted' : 'accounts.groups.saved'), t('notice.success'))
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError(t('accounts.groups.conflict'))
        await refreshProfile().catch(() => undefined)
      } else {
        setError(t('accounts.groups.failed'))
      }
    }
  })

  const save = () => {
    if (sorting) return persist(sorting.draft)
    if (!draft || !editor || (!deleting && invalid) || uploading) return
    const { base, preset } = editor
    if (preset) return persist(deleting
      ? setDefaultGroupRemoved(base, preset, true)
      : setSystemGroupIcon(base, preset, draft.icon))
    return persist(deleting ? removeAccountGroup(base, draft.id) : saveAccountGroup(base, draft))
  }

  const title = sorting ? t('accounts.groups.sort') : !editor ? t('accounts.groups.manage')
    : deleting ? t('accounts.groups.remove') : editor.preset ? draft?.name
    : t(existing ? 'accounts.groups.edit' : 'accounts.groups.create')
  const description = sorting ? t('accounts.groups.sortHint') : !editor ? t('accounts.groups.hint')
    : deleting ? t(editor.preset ? 'accounts.groups.removePresetHint' : 'accounts.groups.removeHint', { name })
    : editor.preset ? t('accounts.groups.presetHint') : t('accounts.groups.editHint')
  const presets = ACCOUNT_TYPE_GROUPS.filter(({ id }) => !layout.removed_defaults?.includes(id))
  const removed = ACCOUNT_TYPE_GROUPS.filter(({ id }) => layout.removed_defaults?.includes(id))

  return (
    <>
      <Button variant="outline" size="sm" className="gap-1.5"
        disabled={!profileMe || (!presets.length && !layout.groups.length && !rows.some((row) => !row.hidden))}
        onClick={() => { setSorting({ base: layout, draft: layout }); setOpen(true) }}>
        <ArrowUpDown size={16} aria-hidden />{t('accounts.groups.sort')}
      </Button>
      <Button variant="outline" size="sm" className="gap-1.5" disabled={!profileMe} onClick={() => setOpen(true)}>
        <Folders size={16} aria-hidden />{t('accounts.groups.manage')}
      </Button>
      <Dialog open={open} onOpenChange={(next) => {
        if (saving) return
        setOpen(next)
        if (!next) reset()
      }}>
        <DialogContent className="flex max-h-[90dvh] flex-col gap-4 overflow-hidden p-5">
          <DialogHeader className="pr-5">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="break-words">{description}</DialogDescription>
          </DialogHeader>
          {sorting ? (
            <AccountOrderEditor rows={rows} layout={sorting.draft} disabled={saving}
              onChange={(draft) => setSorting({ ...sorting, draft })} />
          ) : !editor ? (
            <div className="min-h-0 space-y-5 overflow-y-auto pr-1">
              <section>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">{t('accounts.groups.custom')}</h3>
                  <Button size="sm" disabled={saving || layout.groups.length >= 100}
                    onClick={() => edit({ base: layout, draft: newAccountGroup() })}>
                    <Plus size={15} aria-hidden />{t('accounts.groups.create')}
                  </Button>
                </div>
                {!layout.groups.length ? (
                  <p className="py-2 text-sm text-muted-foreground">{t('accounts.groups.empty')}</p>
                ) : null}
                {layout.groups.map((group) => (
                  <button type="button" key={group.id} disabled={saving} onClick={() => edit({ base: layout, draft: group })}
                    className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm hover:bg-muted">
                    <AccountGroupIcon icon={group.icon} size={24} />
                    <span className="flex-1 truncate">{group.name}</span>
                    <span className="text-xs text-muted-foreground">{group.account_ids.length}</span>
                    <ChevronRight size={16} aria-hidden className="text-muted-foreground" />
                  </button>
                ))}
              </section>
              {presets.length ? (
                <section>
                  <h3 className="mb-2 text-sm font-medium">{t('accounts.groups.presets')}</h3>
                  {presets.map(({ id, labelKey }) => (
                    <button key={id} type="button" disabled={saving} onClick={() => edit({
                      base: layout, preset: id,
                      draft: { id, name: t(labelKey), icon: layout.default_icons[id] ?? null, account_ids: [] }
                    })} className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm hover:bg-muted">
                      <AccountGroupIcon icon={layout.default_icons[id]} preset={id} size={24} />
                      <span className="flex-1">{t(labelKey)}</span>
                      <ChevronRight size={16} aria-hidden className="text-muted-foreground" />
                    </button>
                  ))}
                </section>
              ) : null}
              {removed.length ? (
                <section>
                  <h3 className="mb-2 text-sm font-medium">{t('accounts.groups.removed')}</h3>
                  {removed.map(({ id, labelKey }) => (
                    <div key={id} className="flex items-center gap-3 px-2 py-1 text-sm">
                      <AccountGroupIcon icon={layout.default_icons[id]} preset={id} size={24} />
                      <span className="flex-1">{t(labelKey)}</span>
                      <Button variant="outline" size="sm" disabled={saving}
                        onClick={() => void persist(setDefaultGroupRemoved(layout, id, false))}>
                        {t('accounts.groups.restore')}
                      </Button>
                    </div>
                  ))}
                </section>
              ) : null}
            </div>
          ) : draft && !deleting ? (
            <div className="min-h-0 space-y-4 overflow-y-auto px-1 pb-1">
              {!editor.preset ? (
                <div className="space-y-1">
                  <Label htmlFor={nameId}>{t('accounts.groups.name')}</Label>
                  <Input autoFocus id={nameId} disabled={saving} value={draft.name}
                    onChange={(e) => edit({ ...editor, draft: { ...draft, name: e.target.value } })} />
                  {duplicate || tooLong ? <p role="alert" className="text-xs text-destructive">
                    {t(duplicate ? 'accounts.groups.duplicate' : 'accounts.groups.tooLong')}
                  </p> : null}
                </div>
              ) : null}
              <AccountIconPicker
                label={t('accounts.groups.icon')}
                value={draft.icon}
                preview={<AccountGroupIcon icon={draft.icon} preset={editor.preset} size={32} />}
                onChange={(icon) => edit({ ...editor, draft: { ...draft, icon: icon || null } })}
                onUploading={setUploading}
                disabled={saving}
              />
              {!editor.preset ? (
                <MemberPicker rows={rows} editor={editor} disabled={saving}
                  onChange={(account_ids) => edit({ ...editor, draft: { ...draft, account_ids } })} />
              ) : null}
            </div>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {editor || sorting ? (
            <DialogFooter>
              {existing && !deleting ? (
                <Button size="sm" variant="ghost" className="mr-auto text-destructive"
                  disabled={saving || uploading} onClick={() => { setError(''); setDeleting(true) }}>
                  {t('common.delete')}
                </Button>
              ) : null}
              <Button size="sm" variant="outline" disabled={saving}
                onClick={() => {
                  if (deleting) { setError(''); setDeleting(false); return }
                  if (sorting) setOpen(false)
                  reset()
                }}>
                {t('common.cancel')}
              </Button>
              <Button size="sm" variant={deleting ? 'destructive' : 'default'}
                disabled={saving || uploading || (sorting ? sorting.draft === sorting.base : !deleting && invalid)}
                onClick={() => void save()}>
                {t(deleting ? 'accounts.groups.remove' : 'common.save')}
              </Button>
            </DialogFooter>
          ) : (
            <DialogFooter>
              <Button variant="outline" size="sm" disabled={saving}
                onClick={() => { setOpen(false); reset() }}>{t('common.close')}</Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

function MemberPicker({ rows, editor, disabled, onChange }: {
  rows: ReadAccount[]
  editor: Editor
  disabled: boolean
  onChange: (ids: string[]) => void
}) {
  const t = useT()
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const { base, draft } = editor
  const selected = new Set(draft.account_ids)
  const otherGroups = useMemo(() => {
    const members = new Map<string, string>()
    for (const group of base.groups) {
      if (group.id === draft.id) continue
      for (const id of group.account_ids) members.set(id, group.name)
    }
    return members
  }, [base, draft.id])
  const matches = rows.filter((row) => !query || row.name.toLowerCase().includes(query))
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">{t('accounts.groups.members', { count: selected.size })}</legend>
      <Input type="search" placeholder={t('accounts.groups.search')} aria-label={t('accounts.groups.search')}
        value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="max-h-60 overflow-y-auto">
        {!matches.length ? <p className="py-3 text-center text-sm text-muted-foreground">{t('accounts.groups.noAccounts')}</p> : null}
        {matches.map((row) => (
          <label key={row.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm hover:bg-muted">
            <AccountIcon type={row.account_type || 'other'} brandIcon={row.brand_icon} bankName={row.bank_name}
              name={row.name} size={22} />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{row.name}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {[row.currency, row.card_last_four && '•• ' + row.card_last_four,
                  row.hidden && t('accounts.hidden.badge'), otherGroups.get(row.id)].filter(Boolean).join(' · ')}
              </span>
            </span>
            <input type="checkbox" className="h-4 w-4 accent-primary" checked={selected.has(row.id)}
              onChange={(e) => {
                if (e.target.checked) selected.add(row.id)
                else selected.delete(row.id)
                onChange([...selected])
              }} />
          </label>
        ))}
      </div>
    </fieldset>
  )
}
