export type AccountBrand = {
  key: string
  chinese: string
  traditional: string
  english: string
  aliases: readonly string[]
}

export const accountBanks: readonly AccountBrand[] = [
  {"key": "icbc", "chinese": "中国工商银行", "traditional": "中國工商銀行", "english": "ICBC", "aliases": ["工商银行", "工商銀行", "工商卡", "工行", "工银", "工銀", "Industrial and Commercial Bank of China"]},
  {"key": "abc", "chinese": "中国农业银行", "traditional": "中國農業銀行", "english": "Agricultural Bank of China", "aliases": ["农业银行", "農業銀行", "农业卡", "農業卡", "农行", "農行", "abc"]},
  {"key": "boc", "chinese": "中国银行", "traditional": "中國銀行", "english": "Bank of China", "aliases": ["中行", "中银信用卡", "中銀信用卡", "boc"]},
  {"key": "ccb", "chinese": "中国建设银行", "traditional": "中國建設銀行", "english": "China Construction Bank", "aliases": ["建设银行", "建設銀行", "建设卡", "建設卡", "建行", "ccb"]},
  {"key": "bocom", "chinese": "交通银行", "traditional": "交通銀行", "english": "Bank of Communications", "aliases": ["交行", "bocom"]},
  {"key": "psbc", "chinese": "中国邮政储蓄银行", "traditional": "中國郵政儲蓄銀行", "english": "Postal Savings Bank of China", "aliases": ["邮储", "郵儲", "邮政储蓄", "郵政儲蓄", "邮政银行", "郵政銀行", "psbc"]},
  {"key": "cmb", "chinese": "招商银行", "traditional": "招商銀行", "english": "China Merchants Bank", "aliases": ["招行", "招商卡", "cmb"]},
  {"key": "ceb", "chinese": "中国光大银行", "traditional": "中國光大銀行", "english": "China Everbright Bank", "aliases": ["光大银行", "光大銀行", "光大信用卡", "光大卡", "ceb"]},
  {"key": "cncb", "chinese": "中信银行", "traditional": "中信銀行", "english": "China CITIC Bank", "aliases": ["中信信用卡", "中信卡", "cncb", "citic bank"]},
  {"key": "spdb", "chinese": "浦发银行", "traditional": "浦發銀行", "english": "Shanghai Pudong Development Bank", "aliases": ["浦东发展银行", "浦東發展銀行", "浦发", "浦發", "spdb"]},
  {"key": "cib", "chinese": "兴业银行", "traditional": "興業銀行", "english": "Industrial Bank", "aliases": ["兴业信用卡", "興業信用卡", "兴业卡", "興業卡", "cib"]},
  {"key": "cmbc", "chinese": "中国民生银行", "traditional": "中國民生銀行", "english": "China Minsheng Bank", "aliases": ["民生银行", "民生銀行", "民生信用卡", "民生卡", "cmbc"]},
  {"key": "pab", "chinese": "平安银行", "traditional": "平安銀行", "english": "Ping An Bank", "aliases": ["平安口袋银行", "平安口袋銀行", "平安信用卡", "平安卡", "pab"]},
  {"key": "cgb", "chinese": "广发银行", "traditional": "廣發銀行", "english": "China Guangfa Bank", "aliases": ["广发信用卡", "廣發信用卡", "广发卡", "廣發卡", "cgb"]},
  {"key": "hxb", "chinese": "华夏银行", "traditional": "華夏銀行", "english": "Hua Xia Bank", "aliases": ["华夏信用卡", "華夏信用卡", "华夏卡", "華夏卡", "hxb"]},
  {"key": "bob", "chinese": "北京银行", "traditional": "北京銀行", "english": "Bank of Beijing", "aliases": ["北京银行信用卡", "北京銀行信用卡", "bob"]},
  {"key": "bos", "chinese": "上海银行", "traditional": "上海銀行", "english": "Bank of Shanghai", "aliases": ["上银信用卡", "上銀信用卡", "bos"]},
  {"key": "mybank", "chinese": "网商银行", "traditional": "網商銀行", "english": "MYbank", "aliases": ["网商贷", "網商貸", "网商卡", "網商卡"]},
]

const serviceBrands: readonly AccountBrand[] = [
  {"key": "alipay", "chinese": "支付宝", "traditional": "支付寶", "english": "Alipay", "aliases": ["花呗", "花唄", "余额宝", "餘額寶"]},
  {"key": "wechat", "chinese": "微信", "traditional": "微信", "english": "WeChat", "aliases": ["微信支付", "weixin"]},
  {"key": "meituan", "chinese": "美团", "traditional": "美團", "english": "Meituan", "aliases": ["美团月付", "美團月付"]},
  {"key": "jd", "chinese": "京东", "traditional": "京東", "english": "JD.com", "aliases": ["京东礼品卡", "京東禮品卡", "京东E卡", "京東E卡"]},
  {"key": "jdfinance", "chinese": "京东金融", "traditional": "京東金融", "english": "JD Finance", "aliases": ["京东理财", "京東理財", "京东白条", "京東白條", "白条", "白條"]},
  {"key": "licaitong", "chinese": "腾讯理财通", "traditional": "騰訊理財通", "english": "Licaitong", "aliases": ["理财通", "理財通", "腾讯活期", "騰訊活期"]},
  {"key": "starbucks", "chinese": "星巴克", "traditional": "星巴克", "english": "Starbucks", "aliases": ["星礼卡", "星禮卡", "星享卡"]},
  {"key": "luckin", "chinese": "瑞幸咖啡", "traditional": "瑞幸咖啡", "english": "Luckin Coffee", "aliases": ["瑞幸", "luckin"]},
  {"key": "sams", "chinese": "山姆会员商店", "traditional": "山姆會員商店", "english": "Sam’s Club", "aliases": ["山姆", "sam club"]},
  {"key": "freshippo", "chinese": "盒马", "traditional": "盒馬", "english": "Freshippo", "aliases": ["盒马鲜生", "盒馬鮮生"]},
]

export const generalAccountIcons: readonly AccountBrand[] = [
  {"key": "vip", "chinese": "VIP卡", "traditional": "VIP卡", "english": "VIP card", "aliases": ["VIP", "会员卡", "會員卡", "贵宾卡", "貴賓卡", "membership card"]},
  {"key": "meal", "chinese": "饭卡", "traditional": "飯卡", "english": "Meal card", "aliases": ["餐卡", "食堂卡", "食堂饭卡", "食堂飯卡", "餐饮卡", "餐飲卡", "餐费卡", "餐費卡", "饭票", "飯票", "膳食卡", "canteen card"]},
  {"key": "haircut", "chinese": "理发", "traditional": "理髮", "english": "Haircut", "aliases": ["理发卡", "理髮卡", "理发会员卡", "理髮會員卡", "美发会员卡", "美髮會員卡", "美发", "美髮", "剪发", "剪髮", "发廊", "髮廊", "发型屋", "髮型屋", "barber", "barbershop", "hair salon"]},
  {"key": "transit", "chinese": "公交卡", "traditional": "公車卡", "english": "Transit card", "aliases": ["交通卡", "地铁卡", "地鐵卡", "捷运卡", "捷運卡", "乘车卡", "乘車卡", "公交一卡通", "交通一卡通", "公交月票", "悠游卡", "悠遊卡", "八达通", "八達通", "bus card", "metro card", "transport card", "transit pass"]},
  {"key": "medical", "chinese": "医疗卡", "traditional": "醫療卡", "english": "Medical card", "aliases": ["医保卡", "醫保卡", "健保卡", "就诊卡", "就診卡", "诊疗卡", "診療卡", "门诊卡", "門診卡", "就医卡", "就醫卡", "医院卡", "醫院卡", "医疗储值卡", "醫療儲值卡", "医疗充值卡", "醫療充值卡", "医院充值卡", "醫院儲值卡", "health card", "health insurance card", "medical insurance card", "hospital card"]},
  {"key": "laundry", "chinese": "洗衣卡", "traditional": "洗衣卡", "english": "Laundry card", "aliases": ["干洗卡", "乾洗卡", "洗衣店", "干洗店", "乾洗店", "洗衣充值卡", "洗衣储值卡", "洗衣儲值卡", "洗衣会员卡", "洗衣會員卡", "洗衣店会员卡", "洗衣店會員卡", "干洗店会员卡", "乾洗店會員卡", "laundromat card", "dry cleaning card", "dry-cleaning card", "laundry pass"]},
  {"key": "topup", "chinese": "充值卡", "traditional": "儲值卡", "english": "Top-up card", "aliases": ["储值卡", "预付卡", "預付卡", "充值余额", "儲值餘額", "话费卡", "話費卡", "prepaid card", "top up card", "recharge card"]},
  {"key": "gift", "chinese": "礼品卡", "traditional": "禮品卡", "english": "Gift card", "aliases": ["礼物卡", "禮物卡", "礼券", "禮券", "礼金卡", "禮金卡", "gift voucher"]},
  {"key": "shopping", "chinese": "购物卡", "traditional": "購物卡", "english": "Shopping card", "aliases": ["超市卡", "商场卡", "商場卡", "百货卡", "百貨卡", "store card", "supermarket card"]},
  {"key": "fuel", "chinese": "加油卡", "traditional": "加油卡", "english": "Fuel card", "aliases": ["油卡", "油费卡", "油費卡", "中石油", "中石化", "中国石油", "中國石油", "中国石化", "中國石化", "gas card", "petrol card"]},
  {"key": "fitness", "chinese": "健身卡", "traditional": "健身卡", "english": "Gym card", "aliases": ["健身房", "健身年卡", "健身月卡", "健身会员卡", "健身會員卡", "gym membership", "fitness card", "gym pass"]},
  {"key": "parking", "chinese": "停车卡", "traditional": "停車卡", "english": "Parking pass", "aliases": ["停车费", "停車費", "停车场", "停車場", "停车月卡", "停車月卡", "车位卡", "車位卡", "parking card"]},
]

export const accountBrands: readonly AccountBrand[] = [
  // Cash is a manual choice. The account type already provides its default.
  {"key": "cash", "chinese": "现金", "traditional": "現金", "english": "Cash", "aliases": []},
  ...generalAccountIcons,
  ...accountBanks,
  ...serviceBrands,
]

export function getAccountBrand(key?: string | null) {
  return accountBrands.find((brand) => brand.key === key)
}

export function bankBrandLabel(brand: AccountBrand, locale: string): string {
  if (!locale.startsWith('zh')) return brand.english
  return /(?:TW|HK|Hant)/i.test(locale) ? brand.traditional : brand.chinese
}

function hasAlias(value: string, alias: string) {
  const text = alias.toLowerCase()
  if (!value.includes(text)) return false
  if (!/^[a-z0-9 .-]+$/.test(text)) return true
  const escaped = text.replace(/\./g, '\\.')
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(value)
}

function matchBrand(input: string | null | undefined, catalog: readonly AccountBrand[]) {
  const value = input?.trim().toLowerCase()
  if (!value) return undefined
  let best: AccountBrand | undefined
  let bestLength = 0
  for (const brand of catalog) {
    for (const alias of [...brand.aliases, brand.chinese, brand.traditional, brand.english]) {
      if (alias.length > bestLength && hasAlias(value, alias)) {
        best = brand
        bestLength = alias.length
      }
    }
  }
  return best
}

export function resolveAccountBrand(type: string, name?: string, bankName?: string | null, brandIcon?: string | null) {
  const selected = getAccountBrand(brandIcon)
  if (selected) return selected
  if (type === 'vehicle' || type === 'real_estate') return undefined
  if (type === 'cash') return matchBrand(name, generalAccountIcons)
  const bankType = ['bank_card', 'credit_card', 'deposit', 'investment', 'loan', 'other'].includes(type)
  const bank = bankType ? matchBrand(bankName, accountBanks) ?? matchBrand(name, accountBanks) : undefined
  return bank ??
    matchBrand(name, serviceBrands) ??
    (type === 'alipay' ? serviceBrands[0] : type === 'wechat' ? serviceBrands[1] : undefined) ??
    matchBrand(name, generalAccountIcons)
}

export function accountBrandIconUrl(key: string): string {
  // The installed PWA uses cache-first for public images.
  const version = key === 'cash' || generalAccountIcons.some(icon => icon.key === key) ? '?v=lucide1' : ''
  return `/icons/account/brands/${key}.webp${version}`
}
