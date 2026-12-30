import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { WorkspaceCategory, WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { TransactionList } from '@beecount/web-features'
import { AllocationRows } from './components/dialogs/TransactionDetailDialog'
import { aggregateCategory } from './components/dialogs/CategoryDetailDialog'
import { dictionaries } from './i18n'
import { categoryPosting, splitNet } from './lib/categoryPosting'

const categories = ['food', 'fruit', 'meals', 'transport'].map(id => ({
  id, kind: 'expense', name: id, parent_sync_id: ['fruit', 'meals'].includes(id) ? 'food' : null,
} as WorkspaceCategory))

const splits = [
  {category_id: 'fruit', category_name: 'fruit', amount_minor: 3000},
  {category_id: 'meals', category_name: 'meals', amount_minor: 5000},
  {category_id: 'transport', category_name: 'transport', amount_minor: 2000},
]
const tx = {
  id:'payment', ledger_id:'x', tx_type:'expense', amount:100, happened_at:'2026-12-22T09:00:00Z',
  category_id:'fruit', category_name:'fruit', account_name:'Credit', tags_list:['Trip'],
  settlement_totals: {refund_minor: 1000, reimbursement_minor: 0},
  financial_details:{splits, refund_category_id:'meals'},
} as WorkspaceTransaction
const currencies = new Map([['x', 'CNY'], ['y','EUR']])
const forIndex = (index = 0, direct = false) => categoryPosting(categories[index], categories, direct, 'CNY', currencies)

describe('分类明细净额', () => {
  it('父分类包含两个子项但只算一笔，其他分类金额不混入，原记录不变', () => {
    const entry = forIndex()(tx)!
    expect(entry.amount).toBe(70)
    expect(entry.parts.map(p => p.amount)).toEqual([30,40])
    expect(forIndex(0, true)(tx)).toBeNull()
    expect(forIndex(1)(tx)?.amount).toBe(30)
    expect(forIndex(2)(tx)?.amount).toBe(40)
    expect(forIndex(3)(tx)?.amount).toBe(20)
    const agg = aggregateCategory([{tx, ...entry}], 25)
    expect(agg).toMatchObject({count:1, avg:70, total:70, max:{amount:70,tx},
      monthly:[{count:1, amount:70, bucket:'2026-11'}], topTags:[{amount:70}], topAccounts:[{amount:70}]})
    expect(tx.amount).toBe(100)
  })
  it('退款超过优先分类时将其归零并按剩余权重分摊，折算后保尾差', () => {
    const amount = (net: number) => splitNet(splits, net, 100, 'meals').map(p => p.amount)
    expect(amount(40)).toEqual([24,0,16])
    expect(amount(0)).toEqual([0,0,0])
    expect(amount(40.01).reduce((sum, p) => sum + p, 0)).toBeCloseTo(40.01)
    expect(forIndex()({...tx, currency_code:'USD', native_amount:710})?.amount).toBeCloseTo(497)
  })
  it('超收才进收入，排除项和未折算金额不进入合计', () => {
    for (const row of [{...tx, exclude_from_stats:true}, {...tx, ledger_id:'y'}, {...tx, currency_code:'USD'},
      {...tx, financial_details:{...tx.financial_details!, reimbursable:true}}]) expect(forIndex()(row)).toBeNull()
    const earned = categoryPosting({...categories[0],kind:'income'}, [], false, 'CNY', currencies)
    const receipt = {...tx, tx_type:'income', settlement_totals:null, exclude_from_stats:true,
      financial_details:{settlement_kind:'refund'}} as WorkspaceTransaction
    expect(earned(receipt)).toBeNull()
    expect(earned({...receipt, settlement_excess_native:12})?.amount).toBe(12)
  })
  it('非拆分支出按已结清报销及退款扣减', () => {
    const row = {...tx, financial_details:{...tx.financial_details!, splits:undefined,
      reimbursable:true, reimbursement_closed:true},
      settlement_totals:{refund_minor:1000,reimbursement_minor:3000}}
    expect(forIndex(1)(row)?.amount).toBe(60)
  })
  it('查看原单展示付款人、分类优先冲减与个人按比例承担的前后金额', () => {
    const allocated = {...tx, currency_code: 'CNY', financial_details: {...tx.financial_details!, payer:'Casey',
      shares:[{name:'Daniel',amount_minor:4000},{name:'Lena',amount_minor:6000}]}}
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <AllocationRows tx={allocated} />
    </LocaleProvider>)
    for (const label of ['Casey', 'Lena', 'Daniel', 'meals', 'CNY 36.00', 'CNY 54.00', 'CNY 40.00', 'CNY 50.00']) {
      expect(html).toContain(label)
    }
  })
  it('主行显示退款后的整笔实付，另显示所选分类的净额', () => {
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionList items={[tx]} renderMeta={row => <span>Net {forIndex()(row)?.amount}</span>}
        ledgerCurrencyFor={() => 'CNY'} />
    </LocaleProvider>)
    expect(html).toContain('-CNY 90.00')
    expect(html).toContain('Net 70')
  })
})
