import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { BackupRestore } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { RestoreVerification } from '@beecount/web-features'
import { dictionaries } from './i18n'

function status(verification: BackupRestore['verification']) {
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
    <RestoreVerification verification={verification} />
  </LocaleProvider>)
}

describe('管理员恢复验证', () => {
  it('旧结果、PostgreSQL 和未知格式不标记为验证成功', () => {
    for (const data of [undefined, null, {status: 'unverified'} as const]) {
      expect(status(data)).toContain(dictionaries.en['backup.verify.unsupported'])
      expect(status(data)).not.toContain(dictionaries.en['backup.verify.scope'])
    }
  })
  it('失败时给出禁止替换的提示和具体原因', () => {
    const html = status({status: 'failed', reason: 'attachments'})
    expect(html).toContain('role="alert"')
    expect(html).toContain(dictionaries.en['backup.verify.failed'])
    expect(html).toContain(dictionaries.en['backup.verify.attachments'])
  })
  it('成功时仅报告已检查范围和附件是否打包', () => {
    const html = status({status: 'sqlite_checked', ledger_count: 2, entry_count: 234, attachments: 'omitted'})
    expect(html).toContain('2 ledgers')
    expect(html).toContain('234 entries')
    expect(html).toContain(dictionaries.en['backup.verify.scope'])
    expect(html).toContain(dictionaries.en['backup.verify.files.omitted'])
    expect(status({status: 'sqlite_checked', attachments: 'verified', checked_files: 52}))
      .toContain('52 attachments')
  })
})
