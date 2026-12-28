import { useEffect, useId, useRef, useState } from 'react'
import { Download, LoaderCircle, ShieldCheck, Upload } from 'lucide-react'
import { reconciliation } from '@beecount/api-client'
import { useT, useToast } from '@beecount/ui'
import { useAuth } from '../../context/AuthContext'
import { errorKey } from './reviewModel'
import { Hint, Modal } from './Shared'

// The parser expects these column names in all interface languages.
export const csvTemplate = '\uFEFF' + [
  '日期时间,收支,金额,交易对方,商品说明,支付方式,备注,订单号',
  '2030-01-02 12:30:00,支出,28.50,示例餐厅,午餐,零钱,示例支出,DEMO0001',
  '2030-01-03 09:15:00,收入,50.00,示例书店,稿酬,银行卡,示例收入,DEMO0002',
].join('\r\n') + '\r\n'

export function fileError(file: Pick<File, 'name' | 'size'>) {
  if (!/\.(eml|csv|xlsx|zip)$/i.test(file.name) || !file.size) return 'recon.error.INVALID_STATEMENT'
  return file.size > 5 * 1024 * 1024 ? 'recon.error.size' : ''
}

export function StatementUpload({ open }: { open: (id: string) => void }) {
  const t = useT()
  const toast = useToast()
  const { token } = useAuth()
  const fileRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const formId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [encrypted, setEncrypted] = useState<File>()
  const [dragging, drag] = useState(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  async function upload(file?: File, password?: string) {
    if (busy || !file) return
    const invalid = fileError(file)
    if (invalid) return setError(invalid)
    setError('')
    setBusy(true)
    try {
      const result = await reconciliation.upload(token, file, password)
      if (!active.current) return
      if (result.duplicate) toast.info(t('recon.duplicate'))
      setEncrypted(undefined)
      open(result.id)
    } catch (err) {
      if (!active.current) return
      const key = errorKey(err)
      const required = key === 'recon.error.STATEMENT_PASSWORD_REQUIRED'
      setEncrypted(required || key === 'recon.error.INVALID_STATEMENT_PASSWORD' ? file : undefined)
      if (!required) setError(key)
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return <section className="card p-4 md:p-6">
    <input hidden ref={fileRef} type="file" accept=".eml,.csv,.xlsx,.zip,message/rfc822" disabled={busy}
      onChange={event => { void upload(event.target.files?.[0]); event.target.value = '' }}/>
    <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}
      onDragOver={e => { e.preventDefault(); drag(true) }} onDragLeave={() => drag(false)}
      onDrop={e => {
        e.preventDefault()
        drag(false)
        if (e.dataTransfer.files.length !== 1) return setError('recon.error.INVALID_STATEMENT')
        void upload(e.dataTransfer.files[0])
      }}
      className={'rc-drop ' + (dragging ? 'rc-active' : '')}>
      {busy ? <LoaderCircle size={28} className="animate-spin"/> : <Upload size={28}/>}
      <strong className="text-base">{t(busy ? 'recon.parsing' : 'recon.upload')}</strong>
      <span className="text-muted-foreground">CSV · XLSX · ZIP · EML　≤ 5 MiB</span>
    </button>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="min-w-0 flex-1 basis-80">{t('recon.formats')}</p>
      <a className="rc-link" download="BeeCount-template.csv"
        href={'data:text/csv;charset=utf-8,' + encodeURIComponent(csvTemplate)}>
        <Download size={15}/>{t('recon.template')}
      </a>
    </div>
    <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t('recon.attachments')}</p>
    <div className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
      <ShieldCheck size={16}/>{t('recon.privacy')}
    </div>
    {encrypted ? <Modal title={t('recon.password')} busy={busy} error={error && t(error)}
      close={() => { setEncrypted(undefined); setError('') }}
      footer={<button type="submit" form={formId} disabled={busy} className="rc-btn rc-primary">
        {t(busy ? 'recon.parsing' : 'recon.unlock')}
      </button>}>
      <form autoComplete="off" id={formId} className="space-y-3" onSubmit={e => {
        e.preventDefault()
        const input = passwordRef.current
        if (!input?.value || busy) return
        void upload(encrypted, input.value)
        input.value = ''
      }}>
        <p>{encrypted.name}</p>
        <label className="rc-field">{t('recon.error.STATEMENT_PASSWORD_REQUIRED')}
          <input type="password" autoComplete="off" ref={passwordRef} required readOnly={busy}/>
        </label>
        <p className="text-xs text-muted-foreground">{t('recon.passwordHint')}</p>
      </form>
    </Modal> : error && <div className="mt-3"><Hint warn>{t(error)}</Hint></div>}
  </section>
}
