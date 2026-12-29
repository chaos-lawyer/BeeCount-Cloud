import { AccountGroupIcon, AccountIcon, resolveAccountBrand } from '@beecount/web-features'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { accountBrands } from '../../../packages/web-features/src/lib/accountBrands'

it('matches bank names by bank field, simplified and traditional aliases, and abbreviations', () => {
  expect(resolveAccountBrand('bank_card', '建行工资卡')?.key).toBe('ccb')
  expect(resolveAccountBrand('credit_card', '浦发备用卡', '興業銀行')?.key).toBe('cib')
  expect(resolveAccountBrand('bank_card', 'PSBC 1234')?.key).toBe('psbc')
  expect(resolveAccountBrand('bank_card', '账户 ABCD')).toBeUndefined()
  expect(resolveAccountBrand('wechat', '微信（建行）')?.key).toBe('wechat')
  expect(resolveAccountBrand('other', '京东礼品卡')?.key).toBe('jd')
  expect(resolveAccountBrand('credit_card', '京东白条')?.key).toBe('jdfinance')
})

it.each([
  ['vip', '贵宾卡', '會員卡', 'VIP card'],
  ['meal', '食堂饭卡', '飯卡', 'Canteen card'],
  ['haircut', '理发', '美髮', 'Hair salon'],
  ['transit', '公交卡', '悠遊卡', 'Transit pass'],
  ['medical', '职工医保卡', '兒童就診卡', 'Medical card'],
  ['laundry', '干洗卡', '洗衣儲值卡', 'Laundry card'],
  ['topup', '充值卡', '儲值卡', 'Top-up card'],
  ['gift', '礼品卡', '禮券', 'Gift card'],
  ['shopping', '超市卡', '購物卡', 'Store card'],
  ['fuel', '加油卡', '油費卡', 'Fuel card'],
  ['fitness', '健身会员卡', '健身會員卡', 'Gym pass'],
  ['parking', '停车卡', '停車月卡', 'Parking pass'],
])('recognizes %s in simplified Chinese, traditional Chinese and English', (key, cn, tw, en) => {
  expect(resolveAccountBrand('cash', cn)?.key).toBe(key)
  expect(resolveAccountBrand('other', tw)?.key).toBe(key)
  expect(resolveAccountBrand('other', en.toUpperCase())?.key).toBe(key)
  const auto = renderToStaticMarkup(createElement(AccountIcon, { type: 'cash', name: cn }))
  expect(auto).toContain(`/icons/account/brands/${key}.webp?v=lucide1`)
  expect(auto).toContain('border-radius:26%')
  expect(renderToStaticMarkup(createElement(AccountGroupIcon, { icon: key }))).toContain('border-radius:26%')
})

it('prefers haircut membership cards over generic membership cards', () => {
  expect(resolveAccountBrand('cash', '理发会员卡')?.key).toBe('haircut')
  expect(resolveAccountBrand('other', '美髮會員卡')?.key).toBe('haircut')
})

it('recognizes specialist cards ahead of generic top-up and membership cards', () => {
  for (const name of ['医疗充值卡', '醫療儲值卡', '医院卡', '診療卡', 'Health insurance card']) {
    expect(resolveAccountBrand('cash', name)?.key).toBe('medical')
  }
  for (const name of ['自助洗衣充值卡', '洗衣店儲值卡', '干洗店会员卡', '社區乾洗卡', 'Dry cleaning card']) {
    expect(resolveAccountBrand('other', name)?.key).toBe('laundry')
  }
})

it('offers cash as the first manual choice without overriding automatic matches', () => {
  expect(accountBrands[0].key).toBe('cash')
  expect(renderToStaticMarkup(createElement(AccountIcon, { type: 'cash' }))).toContain('/cash.svg?v=lucide1')
  const manual = renderToStaticMarkup(createElement(AccountGroupIcon, { icon: 'cash' }))
  expect(manual).toContain('/brands/cash.webp?v=lucide1')
  expect(manual).toContain('border-radius:26%')
  expect(resolveAccountBrand('cash', '现金')).toBeUndefined()
  expect(resolveAccountBrand('other', '建行医疗卡', null, 'cash')?.key).toBe('cash')
  expect(resolveAccountBrand('other', '建行医疗卡')?.key).toBe('ccb')
  expect(resolveAccountBrand('wechat', '洗衣卡')?.key).toBe('wechat')
})

it('keeps banks, merchants and payment types ahead of general icons', () => {
  expect(resolveAccountBrand('bank_card', '购物卡', '建设银行')?.key).toBe('ccb')
  expect(resolveAccountBrand('other', '京東禮品卡')?.key).toBe('jd')
  expect(resolveAccountBrand('other', '山姆会员卡')?.key).toBe('sams')
  expect(resolveAccountBrand('other', 'Starbucks gift card')?.key).toBe('starbucks')
  expect(resolveAccountBrand('alipay', '公交卡')?.key).toBe('alipay')
  expect(resolveAccountBrand('wechat', '充值卡')?.key).toBe('wechat')
})

it('limits cash to general icons and preserves vehicle, property and unknown fallbacks', () => {
  expect(resolveAccountBrand('cash', '京东礼品卡')?.key).toBe('gift')
  expect(resolveAccountBrand('cash', '微信')).toBeUndefined()
  expect(resolveAccountBrand('other', 'VIPER')).toBeUndefined()
  expect(resolveAccountBrand('vehicle', '加油卡')).toBeUndefined()
  expect(resolveAccountBrand('real_estate', '停车场')).toBeUndefined()
})

it('uses the local bank and account artwork in actual rendered icons', () => {
  const branded = renderToStaticMarkup(createElement(AccountIcon, {
    type: 'bank_card', name: '日常账户', bankName: '中国邮政储蓄银行',
  }))
  const generic = renderToStaticMarkup(createElement(AccountIcon, {
    type: 'bank_card', name: '未识别的银行',
  }))
  expect(branded).toContain('/icons/account/brands/psbc.webp')
  expect(branded).not.toContain('border-radius')
  expect(generic).toContain('/icons/account/bank_card.svg')
  expect(generic).not.toContain('border-radius')
})

it('prefers a manually selected brand and falls back to automatic matching for unknown keys', () => {
  expect(resolveAccountBrand('bank_card', '建行工资卡', '工商银行', 'starbucks')?.key).toBe('starbucks')
  expect(resolveAccountBrand('cash', '钱包', null, 'psbc')?.key).toBe('psbc')
  expect(resolveAccountBrand('bank_card', '建行工资卡', null, 'unknown')?.key).toBe('ccb')
  expect(renderToStaticMarkup(createElement(AccountIcon, { type: 'cash', brandIcon: 'sams' })))
    .toContain('/icons/account/brands/sams.webp')
})

it('allows a general icon to override a brand until automatic matching is restored', () => {
  for (const brandIcon of ['cash', 'vip', 'meal', 'haircut', 'transit', 'medical', 'laundry', 'topup', 'gift', 'shopping', 'fuel', 'fitness', 'parking']) {
    expect(resolveAccountBrand('other', '京东礼品卡', null, brandIcon)?.key).toBe(brandIcon)
  }
  expect(resolveAccountBrand('other', '京东礼品卡', null, '')?.key).toBe('jd')
})
