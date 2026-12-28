import { AccountIcon, resolveAccountBrand } from '@beecount/web-features'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

it('matches bank names by bank field, simplified and traditional aliases, and abbreviations', () => {
  expect(resolveAccountBrand('bank_card', '建行工资卡')?.key).toBe('ccb')
  expect(resolveAccountBrand('credit_card', '浦发备用卡', '興業銀行')?.key).toBe('cib')
  expect(resolveAccountBrand('bank_card', 'PSBC 1234')?.key).toBe('psbc')
  expect(resolveAccountBrand('bank_card', '账户 ABCD')).toBeUndefined()
  expect(resolveAccountBrand('wechat', '微信（建行）')?.key).toBe('wechat')
  expect(resolveAccountBrand('other', '京东礼品卡')?.key).toBe('jd')
  expect(resolveAccountBrand('credit_card', '京东白条')?.key).toBe('jdfinance')
})

it('uses the local bank and account artwork in actual rendered icons', () => {
  const branded = renderToStaticMarkup(createElement(AccountIcon, {
    type: 'bank_card', name: '日常账户', bankName: '中国邮政储蓄银行',
  }))
  const generic = renderToStaticMarkup(createElement(AccountIcon, {
    type: 'bank_card', name: '未识别的银行',
  }))
  expect(branded).toContain('/icons/account/brands/psbc.webp')
  expect(generic).toContain('/icons/account/bank_card.svg')
})

it('prefers a manually selected brand and falls back to automatic matching for unknown keys', () => {
  expect(resolveAccountBrand('bank_card', '建行工资卡', '工商银行', 'starbucks')?.key).toBe('starbucks')
  expect(resolveAccountBrand('cash', '钱包', null, 'psbc')?.key).toBe('psbc')
  expect(resolveAccountBrand('bank_card', '建行工资卡', null, 'unknown')?.key).toBe('ccb')
  expect(renderToStaticMarkup(createElement(AccountIcon, { type: 'cash', brandIcon: 'sams' })))
    .toContain('/icons/account/brands/sams.webp')
})
