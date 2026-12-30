/** 分类图标存储键与 Flutter category_icon_catalog.dart 共用。 */
export type CategoryIconItem = {
  /** stored 值,跟 app categories.icon 字段对齐 */
  key: string
  /** 中文显示标签(picker grid 单元格底部的小字) */
  label: string
  /** 精确命中时用于默认图标，也可在选择器中搜索。 */
  names?: readonly string[]
}

export type CategoryIconGroup = {
  /** i18n key,用 t() 翻译 group tab 的标题 */
  labelKey: string
  icons: CategoryIconItem[]
}

/** 支出类目分组 */
export const EXPENSE_ICON_GROUPS: readonly CategoryIconGroup[] = [
  {
    labelKey: 'categories.iconGroup.dining',
    icons: [
      { key: 'restaurant', label: '餐厅', names: ['三餐'] },
      { key: 'local_dining', label: '用餐' },
      { key: 'fastfood', label: '快餐' },
      { key: 'local_cafe', label: '咖啡' },
      { key: 'local_bar', label: '酒吧' },
      { key: 'cake', label: '蛋糕' },
      { key: 'local_pizza', label: '披萨' },
      { key: 'icecream', label: '冰淇淋', names: ['零食'] },
      { key: 'restaurant_menu', label: '食材', names: ['食材'] },
      { key: 'soup_kitchen', label: '厨房', names: ['厨房', '廚房'] },
      { key: 'bakery_dining', label: '烘焙' },
      { key: 'ramen_dining', label: '面食' },
      { key: 'delivery_dining', label: '外卖' },
      { key: 'set_meal', label: '鱼鲜' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.transport',
    icons: [
      { key: 'directions_car', label: '汽车', names: ['交通'] },
      { key: 'directions_bus', label: '公交' },
      { key: 'directions_subway', label: '地铁' },
      { key: 'local_taxi', label: '出租车' },
      { key: 'flight', label: '飞机' },
      { key: 'train', label: '火车' },
      { key: 'directions_bike', label: '自行车' },
      { key: 'directions_walk', label: '步行' },
      { key: 'local_gas_station', label: '加油' },
      { key: 'local_parking', label: '停车' },
      { key: 'local_shipping', label: '快递费', names: ['快递费', '快遞費'] },
      { key: 'directions_transit', label: '公共交通' },
      { key: 'motorcycle', label: '摩托车' },
      { key: 'traffic', label: '路况' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.shopping',
    icons: [
      { key: 'shopping_cart', label: '购物车' },
      { key: 'shopping_bag', label: '购物袋' },
      { key: 'store', label: '商店' },
      { key: 'local_mall', label: '商场' },
      { key: 'local_grocery_store', label: '超市' },
      { key: 'checkroom', label: '服装', names: ['衣服'] },
      { key: 'watch', label: '手表' },
      { key: 'diamond', label: '珠宝' },
      { key: 'devices', label: '电器数码', names: ['电器数码', '電器數碼', '電器數位'] },
      { key: 'inventory_2', label: '包裹' },
      { key: 'sell', label: '折扣' },
      { key: 'shopping_basket', label: '购物篮' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.entertainment',
    icons: [
      { key: 'movie', label: '电影' },
      { key: 'music_note', label: '音乐' },
      { key: 'sports_esports', label: '游戏' },
      { key: 'sports_soccer', label: '足球' },
      { key: 'sports_basketball', label: '篮球' },
      { key: 'theater_comedy', label: '娱乐', names: ['娱乐', '娛樂'] },
      { key: 'camera_alt', label: '摄影' },
      { key: 'palette', label: '艺术' },
      { key: 'workspace_premium', label: '付费会员', names: ['付费会员', '付費會員'] },
      { key: 'subscriptions', label: '订阅' },
      { key: 'celebration', label: '庆祝' },
      { key: 'local_activity', label: '门票' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.life',
    icons: [
      { key: 'home', label: '居家', names: ['住房'] },
      { key: 'local_laundry_service', label: '洗衣' },
      { key: 'cleaning_services', label: '清洁', names: ['日用品'] },
      { key: 'plumbing', label: '维修' },
      { key: 'electrical_services', label: '电工' },
      { key: 'pets', label: '宠物', names: ['宠物', '寵物'] },
      { key: 'child_care', label: '母婴' },
      { key: 'chair', label: '家具', names: ['家具'] },
      { key: 'kitchen', label: '家电', names: ['家电', '家電'] },
      { key: 'microwave', label: '微波炉' },
      { key: 'bed', label: '床铺' },
      { key: 'table_restaurant', label: '餐桌' },
      { key: 'water_drop', label: '水费' },
      { key: 'hvac', label: '空调' },
      { key: 'house', label: '房屋' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.renovation',
    icons: [
      { key: 'handshake', label: '中介费', names: ['中介费', '中介費'] },
      { key: 'engineering', label: '人工费', names: ['人工费', '人工費'] },
      { key: 'carpenter', label: '全屋定制', names: ['全屋定制', '全屋定製', '全屋訂製'] },
      { key: 'bathtub', label: '卫浴', names: ['卫浴', '衛浴'] },
      { key: 'grid_view', label: '地板瓷砖', names: ['地板瓷砖', '地板瓷磚'] },
      { key: 'handyman', label: '工具', names: ['工具'] },
      { key: 'outlet', label: '插座', names: ['插座'] },
      { key: 'light', label: '灯具', names: ['灯具', '燈具'] },
      { key: 'curtains', label: '窗帘', names: ['窗帘', '窗簾'] },
      { key: 'cable', label: '线路改造', names: ['线路改造', '線路改造'] },
      { key: 'image', label: '装饰物品', names: ['装饰物品', '裝飾物品'] },
      { key: 'layers', label: '辅助材料', names: ['辅助材料', '輔助材料'] },
      { key: 'window', label: '门窗', names: ['门窗', '門窗'] },
      { key: 'countertops', label: '橱柜' },
      { key: 'construction', label: '施工' },
      { key: 'format_paint', label: '刷墙' },
      { key: 'home_repair_service', label: '工具箱' },
      { key: 'door_sliding', label: '移门' },
      { key: 'blinds', label: '百叶窗' },
      { key: 'shower', label: '淋浴' },
      { key: 'lightbulb', label: '灯泡' },
      { key: 'roofing', label: '屋顶' },
      { key: 'foundation', label: '地基' },
      { key: 'build', label: '扳手' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.finance',
    icons: [
      { key: 'swap_horiz', label: '转账', names: ['转账', '转帐', '轉帳', '轉賬'] },
      { key: 'trending_up', label: '股票基金', names: ['股票基金'] },
      { key: 'money_off', label: '烂账', names: ['烂账', '烂帐', '坏账', '坏帐', '爛帳', '爛賬', '壞帳', '壞賬'] },
      { key: 'balance', label: '平账', names: ['平账', '平帐', '平帳', '平賬'] },
      { key: 'account_balance', label: '房款', names: ['房款'] },
      { key: 'receipt_long', label: '税费', names: ['税费', '稅費'] },
      { key: 'card_giftcard', label: '请客送礼', names: ['请客送礼', '請客送禮'] },
      { key: 'mail', label: '发红包', names: ['发红包', '發紅包'] },
      { key: 'volunteer_activism', label: '捐赠慈善', names: ['捐赠慈善', '捐贈慈善'] },
      { key: 'credit_card', label: '信用卡' },
      { key: 'savings', label: '储蓄' },
      { key: 'trending_down', label: '亏损' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.health',
    icons: [
      { key: 'local_hospital', label: '医院' },
      { key: 'medical_services', label: '医疗', names: ['医疗', '醫療'] },
      { key: 'security', label: '保险', names: ['保险', '保險'] },
      { key: 'local_pharmacy', label: '药店' },
      { key: 'fitness_center', label: '健身' },
      { key: 'spa', label: '美容', names: ['美妆', '美妝'] },
      { key: 'psychology', label: '心理' },
      // app 用 'face' 但 FLUTTER_RENAMES 里 face_retouching → face,这里直接用
      // face 跟 app 行为对齐
      { key: 'face', label: '护肤' },
      { key: 'content_cut', label: '理发' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.education',
    icons: [
      { key: 'school', label: '学校', names: ['学习', '學習'] },
      { key: 'library_books', label: '书籍' },
      { key: 'computer', label: '电脑' },
      { key: 'phone', label: '通讯' },
      { key: 'language', label: '语言' },
      { key: 'science', label: '科学' },
      { key: 'calculate', label: '计算' },
      { key: 'brush', label: '绘画', names: ['文具'] },
      { key: 'edit', label: '书写' },
      { key: 'menu_book', label: '阅读' },
      { key: 'print', label: '打印' },
      { key: 'design_services', label: '设计' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.other',
    icons: [
      { key: 'business', label: '商务' },
      { key: 'work', label: '工作', names: ['工作'] },
      { key: 'flash_on', label: '水电', names: ['水电煤', '水電煤'] },
      { key: 'wifi', label: '网络', names: ['话费网费', '話費網費'] },
      { key: 'phone_android', label: '手机' },
      { key: 'smoking_rooms', label: '烟酒' },
      { key: 'favorite', label: '捐赠' },
      { key: 'warning', label: '意外', names: ['意外'] },
      { key: 'more_horiz', label: '其它', names: ['其它', '其他'] },
      { key: 'circle', label: '圆形', names: ['0'] },
      { key: 'category', label: '默认' },
    ],
  },
] as const

/** 收入类目分组(4 组) */
export const INCOME_ICON_GROUPS: readonly CategoryIconGroup[] = [
  {
    labelKey: 'categories.iconGroup.workIncome',
    icons: [
      { key: 'work', label: '工资' },
      { key: 'business_center', label: '商务' },
      { key: 'engineering', label: '技术' },
      { key: 'design_services', label: '设计' },
      { key: 'agriculture', label: '农业' },
      { key: 'construction', label: '建筑' },
      { key: 'local_shipping', label: '物流' },
      { key: 'restaurant_menu', label: '餐饮' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.finance',
    icons: [
      { key: 'account_balance', label: '银行' },
      { key: 'savings', label: '储蓄' },
      { key: 'trending_up', label: '投资' },
      { key: 'paid', label: '利息' },
      { key: 'currency_exchange', label: '汇率' },
      { key: 'wallet', label: '钱包' },
      { key: 'credit_card', label: '信用卡' },
      { key: 'account_balance_wallet', label: '余额' },
      { key: 'swap_horiz', label: '转账' },
      { key: 'balance', label: '平账' },
      { key: 'show_chart', label: '行情' },
      { key: 'trending_down', label: '亏损' },
      { key: 'request_quote', label: '报价' },
      { key: 'price_change', label: '差价' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.reward',
    icons: [
      { key: 'card_giftcard', label: '红包' },
      { key: 'redeem', label: '奖金' },
      { key: 'emoji_events', label: '奖励' },
      { key: 'star', label: '评级' },
      { key: 'grade', label: '等级' },
      { key: 'loyalty', label: '积分' },
      { key: 'volunteer_activism', label: '礼金' },
      { key: 'celebration', label: '庆祝' },
      { key: 'military_tech', label: '荣誉' },
      { key: 'workspace_premium', label: '会员' },
      { key: 'mail', label: '收红包' },
      { key: 'verified', label: '认证' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.other',
    icons: [
      { key: 'receipt_long', label: '报销' },
      // app 用 'part_time' stored,FLUTTER_RENAMES 映射到 schedule。这里
      // 保留 'part_time' 以跟 app stored 值一致,渲染走 resolveMaterialIconName
      { key: 'part_time', label: '兼职' },
      { key: 'undo', label: '退款' },
      // 同理 app 用 'money' → attach_money
      { key: 'money', label: '现金' },
      { key: 'apartment', label: '租金' },
      { key: 'handshake', label: '合作' },
      { key: 'house', label: '房产' },
      { key: 'storefront', label: '经营' },
      { key: 'more_horiz', label: '其它' },
      { key: 'circle', label: '圆形' },
      { key: 'category', label: '默认' },
      { key: 'help', label: '未分类' },
    ],
  },
] as const

// 只使用显式列出的分类名，避免「家电」误命中「家」等模糊规则。
const suggestedIcons = new Map<string, string>()
for (const group of EXPENSE_ICON_GROUPS) {
  for (const item of group.icons) {
    for (const name of item.names ?? []) suggestedIcons.set(name, item.key)
  }
}

export function suggestedCategoryIcon(name: string | null | undefined): string | undefined {
  return suggestedIcons.get(name?.trim() ?? '')
}

export function searchCategoryIcons(kind: string, query: string): CategoryIconItem[] {
  const term = query.trim().toLowerCase()
  if (!term) return []
  return getIconGroupsByKind(kind).flatMap(group => group.icons).filter(item =>
    item.key.includes(term) || item.label.includes(term) || item.names?.some(name => name.includes(term)),
  )
}

/** 收入与支出选择器中可选的全部存储键。 */
export const ALL_GROUPED_ICON_KEYS: readonly string[] = Object.freeze(
  Array.from(
    new Set([
      ...EXPENSE_ICON_GROUPS.flatMap((g) => g.icons.map((i) => i.key)),
      ...INCOME_ICON_GROUPS.flatMap((g) => g.icons.map((i) => i.key)),
    ]),
  ),
)

/** 按 kind 取分组数据 */
export function getIconGroupsByKind(
  kind: 'expense' | 'income' | string,
): readonly CategoryIconGroup[] {
  return kind === 'income' ? INCOME_ICON_GROUPS : EXPENSE_ICON_GROUPS
}
