/** 分类图标存储键与 Flutter category_icon_catalog.dart 共用。 */
export type CategoryIconItem = {
  /** stored 值,跟 app categories.icon 字段对齐 */
  key: string
  /** 中文显示标签(picker grid 单元格底部的小字) */
  label: string
  /** 同一图标在收入场景下的常用含义。 */
  incomeLabel?: string
  /** 精确命中时用于默认图标，也可在选择器中搜索。 */
  names?: readonly string[]
}

export type CategoryIconGroup = {
  /** i18n key,用 t() 翻译 group tab 的标题 */
  labelKey: string
  icons: CategoryIconItem[]
}

/** 两种收支类型共享所有选项。只调整分组顺序和少数图标的显示名称。 */
export const EXPENSE_ICON_GROUPS: readonly CategoryIconGroup[] = [
  {
    labelKey: 'categories.iconGroup.dining',
    icons: [
      { key: 'restaurant', label: '餐厅', names: ['三餐'] },
      { key: 'local_dining', label: '用餐' },
      { key: 'fastfood', label: '快餐' },
      { key: 'local_pizza', label: '披萨' },
      { key: 'restaurant_menu', label: '食材', incomeLabel: '餐饮', names: ['食材'] },
      { key: 'soup_kitchen', label: '厨房', names: ['厨房', '廚房'] },
      { key: 'ramen_dining', label: '面食' },
      { key: 'delivery_dining', label: '外卖' },
      { key: 'set_meal', label: '鱼鲜' },
      { key: 'breakfast_dining', label: '早餐' },
      { key: 'lunch_dining', label: '汉堡' },
      { key: 'dinner_dining', label: '意面' },
      { key: 'egg', label: '鸡蛋' },
      { key: 'rice_bowl', label: '米饭' },
      { key: 'bento', label: '便当' },
      { key: 'kebab_dining', label: '烤串' },
      { key: 'outdoor_grill', label: '烧烤' },
      { key: 'grain', label: '五谷' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.drinks',
    icons: [
      { key: 'local_cafe', label: '咖啡' },
      { key: 'coffee', label: '热饮' },
      { key: 'local_drink', label: '饮料' },
      { key: 'liquor', label: '酒水' },
      { key: 'wine_bar', label: '红酒' },
      { key: 'local_bar', label: '酒吧' },
      { key: 'cake', label: '蛋糕' },
      { key: 'cookie', label: '饼干' },
      { key: 'icecream', label: '冰淇淋', names: ['零食'] },
      { key: 'bakery_dining', label: '烘焙' },
      { key: 'blender', label: '榨汁机' },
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
      { key: 'local_shipping', label: '快递费', incomeLabel: '物流', names: ['快递费', '快遞費'] },
      { key: 'directions_transit', label: '公共交通' },
      { key: 'motorcycle', label: '摩托车' },
      { key: 'traffic', label: '路况' },
      { key: 'electric_car', label: '电动汽车' },
      { key: 'ev_station', label: '充电桩' },
      { key: 'car_repair', label: '修车' },
      { key: 'local_car_wash', label: '洗车' },
      { key: 'car_rental', label: '租车' },
      { key: 'electric_scooter', label: '滑板车' },
      { key: 'two_wheeler', label: '机车' },
      { key: 'directions_railway', label: '轨道交通' },
      { key: 'airport_shuttle', label: '接送机' },
      { key: 'alt_route', label: '绕行' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.travel',
    icons: [
      { key: 'luggage', label: '行李箱' },
      { key: 'backpack', label: '背包' },
      { key: 'hotel', label: '酒店' },
      { key: 'cabin', label: '木屋' },
      { key: 'landscape', label: '风景' },
      { key: 'castle', label: '城堡' },
      { key: 'beach_access', label: '海滩' },
      { key: 'attractions', label: '游乐园' },
      { key: 'sailing', label: '帆船' },
      { key: 'boat', label: '轮船' },
      { key: 'map', label: '地图' },
      { key: 'location_on', label: '定位' },
      { key: 'explore', label: '探索' },
      { key: 'public', label: '环球' },
      { key: 'card_travel', label: '差旅' },
      { key: 'confirmation_number', label: '票券' },
      { key: 'umbrella', label: '雨伞' },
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
      { key: 'inventory_2', label: '包裹' },
      { key: 'sell', label: '折扣' },
      { key: 'shopping_basket', label: '购物篮' },
      { key: 'storefront', label: '店铺', incomeLabel: '经营' },
      { key: 'add_shopping_cart', label: '加购' },
      { key: 'inventory', label: '清单' },
      { key: 'price_check', label: '比价' },
      { key: 'loyalty', label: '积分' },
      { key: 'receipt', label: '小票' },
      { key: 'label', label: '标签' },
      { key: 'dry_cleaning', label: '干洗' },
      { key: 'iron', label: '熨烫' },
      { key: 'face_retouching_natural', label: '护肤品' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.entertainment',
    icons: [
      { key: 'movie', label: '电影' },
      { key: 'music_note', label: '音乐' },
      { key: 'sports_esports', label: '游戏' },
      { key: 'theater_comedy', label: '娱乐', names: ['娱乐', '娛樂'] },
      { key: 'camera_alt', label: '摄影' },
      { key: 'palette', label: '艺术' },
      { key: 'workspace_premium', label: '付费会员', incomeLabel: '会员', names: ['付费会员', '付費會員'] },
      { key: 'subscriptions', label: '订阅' },
      { key: 'local_activity', label: '门票' },
      { key: 'piano', label: '钢琴' },
      { key: 'mic', label: '唱歌' },
      { key: 'play_circle', label: '视频' },
      { key: 'videocam', label: '录像' },
      { key: 'music_video', label: '音乐视频' },
      { key: 'nightlife', label: '夜生活' },
      { key: 'party_mode', label: '派对' },
      { key: 'casino', label: '桌游' },
      { key: 'games', label: '手柄' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.sports',
    icons: [
      { key: 'directions_run', label: '跑步' },
      { key: 'hiking', label: '徒步' },
      { key: 'fitness_center', label: '健身' },
      { key: 'sports_soccer', label: '足球' },
      { key: 'sports_basketball', label: '篮球' },
      { key: 'sports_volleyball', label: '排球' },
      { key: 'sports_tennis', label: '网球' },
      { key: 'sports_martial_arts', label: '武术' },
      { key: 'pedal_bike', label: '骑行' },
      { key: 'kayaking', label: '皮划艇' },
      { key: 'pool', label: '游泳' },
      { key: 'sports', label: '运动' },
      { key: 'self_improvement', label: '瑜伽' },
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
      { key: 'chair', label: '家具', names: ['家具'] },
      { key: 'kitchen', label: '家电', names: ['家电', '家電'] },
      { key: 'microwave', label: '微波炉' },
      { key: 'bed', label: '床铺' },
      { key: 'table_restaurant', label: '餐桌' },
      { key: 'water_drop', label: '水费' },
      { key: 'hvac', label: '空调' },
      { key: 'house', label: '房屋', incomeLabel: '房产' },
      { key: 'flash_on', label: '水电', names: ['水电煤', '水電煤'] },
      { key: 'air', label: '通风' },
      { key: 'local_fire_department', label: '燃气' },
      { key: 'solar_power', label: '太阳能' },
      { key: 'electric_bolt', label: '电费' },
      { key: 'weekend', label: '沙发' },
      { key: 'fence', label: '围栏' },
      { key: 'desk', label: '书桌' },
      { key: 'lock', label: '门锁' },
      { key: 'vpn_key', label: '钥匙' },
      { key: 'recycling', label: '回收' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.renovation',
    icons: [
      { key: 'handshake', label: '中介费', incomeLabel: '合作', names: ['中介费', '中介費'] },
      { key: 'engineering', label: '人工费', incomeLabel: '技术', names: ['人工费', '人工費'] },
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
      { key: 'construction', label: '施工', incomeLabel: '建筑' },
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
      { key: 'trending_up', label: '股票基金', incomeLabel: '投资', names: ['股票基金'] },
      { key: 'money_off', label: '烂账', names: ['烂账', '烂帐', '坏账', '坏帐', '爛帳', '爛賬', '壞帳', '壞賬'] },
      { key: 'balance', label: '平账', names: ['平账', '平帐', '平帳', '平賬'] },
      { key: 'account_balance', label: '房款', incomeLabel: '银行', names: ['房款'] },
      { key: 'receipt_long', label: '税费', incomeLabel: '报销', names: ['税费', '稅費'] },
      { key: 'credit_card', label: '信用卡' },
      { key: 'savings', label: '储蓄' },
      { key: 'trending_down', label: '亏损' },
      { key: 'paid', label: '利息' },
      { key: 'currency_exchange', label: '汇率' },
      { key: 'wallet', label: '钱包' },
      { key: 'account_balance_wallet', label: '余额' },
      { key: 'show_chart', label: '行情' },
      { key: 'request_quote', label: '报价' },
      { key: 'price_change', label: '差价' },
      { key: 'money', label: '现金' },
      { key: 'payments', label: '付款' },
      { key: 'yen', label: '人民币' },
      { key: 'euro', label: '欧元' },
      { key: 'analytics', label: '统计' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.health',
    icons: [
      { key: 'local_hospital', label: '医院' },
      { key: 'medical_services', label: '医疗', names: ['医疗', '醫療'] },
      { key: 'security', label: '保险', names: ['保险', '保險'] },
      { key: 'local_pharmacy', label: '药店' },
      { key: 'spa', label: '美容', names: ['美妆', '美妝'] },
      { key: 'psychology', label: '心理' },
      { key: 'face', label: '护肤' },
      { key: 'content_cut', label: '理发' },
      { key: 'healing', label: '护理' },
      { key: 'health_and_safety', label: '健康险' },
      { key: 'medication', label: '药品' },
      { key: 'medication_liquid', label: '药水' },
      { key: 'vaccines', label: '疫苗' },
      { key: 'monitor_heart', label: '心电图' },
      { key: 'bloodtype', label: '验血' },
      { key: 'monitor_weight', label: '体重秤' },
      { key: 'medical_information', label: '病历' },
      { key: 'biotech', label: '化验' },
      { key: 'coronavirus', label: '防疫' },
      { key: 'accessible', label: '无障碍' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.education',
    icons: [
      { key: 'school', label: '学校', names: ['学习', '學習'] },
      { key: 'library_books', label: '书籍' },
      { key: 'language', label: '语言' },
      { key: 'science', label: '科学' },
      { key: 'calculate', label: '计算' },
      { key: 'brush', label: '绘画', names: ['文具'] },
      { key: 'edit', label: '书写' },
      { key: 'menu_book', label: '阅读' },
      { key: 'design_services', label: '设计' },
      { key: 'local_library', label: '图书馆' },
      { key: 'auto_stories', label: '故事书' },
      { key: 'book', label: '课本' },
      { key: 'bookmark', label: '书签' },
      { key: 'translate', label: '翻译' },
      { key: 'quiz', label: '考试' },
      { key: 'history_edu', label: '书法' },
      { key: 'model_training', label: '培训' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.digital',
    icons: [
      { key: 'devices', label: '电器数码', names: ['电器数码', '電器數碼', '電器數位'] },
      { key: 'computer', label: '电脑' },
      { key: 'phone', label: '通讯' },
      { key: 'phone_android', label: '手机' },
      { key: 'wifi', label: '网络', names: ['话费网费', '話費網費'] },
      { key: 'tv', label: '电视' },
      { key: 'speaker', label: '音箱' },
      { key: 'headphones', label: '耳机' },
      { key: 'tablet', label: '平板' },
      { key: 'keyboard', label: '键盘' },
      { key: 'mouse', label: '鼠标' },
      { key: 'desktop_windows', label: '显示器' },
      { key: 'router', label: '路由器' },
      { key: 'sim_card', label: '电话卡' },
      { key: 'memory', label: '芯片' },
      { key: 'scanner', label: '扫描仪' },
      { key: 'cloud', label: '云服务' },
      { key: 'network_cell', label: '流量' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.family',
    icons: [
      { key: 'family_restroom', label: '家庭' },
      { key: 'child_care', label: '母婴' },
      { key: 'crib', label: '婴儿床' },
      { key: 'stroller', label: '婴儿车' },
      { key: 'toys', label: '玩具' },
      { key: 'child_friendly', label: '亲子' },
      { key: 'elderly', label: '长辈' },
      { key: 'group', label: '亲友' },
      { key: 'groups', label: '聚会' },
      { key: 'pets', label: '宠物', names: ['宠物', '寵物'] },
      { key: 'pet_supplies', label: '宠物用品' },
      { key: 'cruelty_free', label: '小动物' },
      { key: 'favorite', label: '捐赠' },
      { key: 'bedtime', label: '睡眠' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.nature',
    icons: [
      { key: 'local_florist', label: '鲜花' },
      { key: 'yard', label: '园艺' },
      { key: 'grass', label: '草坪' },
      { key: 'park', label: '公园' },
      { key: 'forest', label: '森林' },
      { key: 'agriculture', label: '农业' },
      { key: 'eco', label: '环保' },
      { key: 'emoji_nature', label: '昆虫' },
      { key: 'bug_report', label: '除虫' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.workIncome',
    icons: [
      { key: 'work', label: '工作', incomeLabel: '工资', names: ['工作'] },
      { key: 'business', label: '商务' },
      { key: 'business_center', label: '公文包', incomeLabel: '商务' },
      { key: 'factory', label: '工厂' },
      { key: 'home_work', label: '办公楼' },
      { key: 'apartment', label: '公寓', incomeLabel: '租金' },
      { key: 'gavel', label: '法律' },
      { key: 'support_agent', label: '客服' },
      { key: 'code', label: '编程' },
      { key: 'developer_mode', label: '开发' },
      { key: 'description', label: '文档' },
      { key: 'attach_file', label: '附件' },
      { key: 'print', label: '打印' },
      { key: 'part_time', label: '兼职' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.reward',
    icons: [
      { key: 'card_giftcard', label: '请客送礼', incomeLabel: '红包', names: ['请客送礼', '請客送禮'] },
      { key: 'mail', label: '发红包', incomeLabel: '收红包', names: ['发红包', '發紅包'] },
      { key: 'volunteer_activism', label: '捐赠慈善', incomeLabel: '礼金', names: ['捐赠慈善', '捐贈慈善'] },
      { key: 'star', label: '星标', incomeLabel: '评级' },
      { key: 'grade', label: '评级', incomeLabel: '等级' },
      { key: 'redeem', label: '奖金' },
      { key: 'emoji_events', label: '奖杯', incomeLabel: '奖励' },
      { key: 'military_tech', label: '勋章', incomeLabel: '荣誉' },
      { key: 'verified', label: '认证' },
      { key: 'celebration', label: '庆祝' },
      { key: 'auto_awesome', label: '惊喜' },
    ],
  },
  {
    labelKey: 'categories.iconGroup.other',
    icons: [
      { key: 'smoking_rooms', label: '烟酒' },
      { key: 'warning', label: '意外', names: ['意外'] },
      { key: 'more_horiz', label: '其它', names: ['其它', '其他'] },
      { key: 'circle', label: '圆形', names: ['0'] },
      { key: 'category', label: '默认' },
      { key: 'undo', label: '退款' },
      { key: 'call_received', label: '转入' },
      { key: 'call_made', label: '转出' },
      { key: 'autorenew', label: '续费' },
      { key: 'sync', label: '同步' },
      { key: 'published_with_changes', label: '变更' },
      { key: 'toll', label: '通行费' },
      { key: 'local_post_office', label: '邮寄' },
      { key: 'help', label: '未分类' },
    ],
  },
] as const

const incomeFirst = [
  'categories.iconGroup.workIncome',
  'categories.iconGroup.finance',
  'categories.iconGroup.reward',
  'categories.iconGroup.other',
]
const incomeOrder = (group: CategoryIconGroup) => {
  const index = incomeFirst.indexOf(group.labelKey)
  return index < 0 ? incomeFirst.length : index
}

export const INCOME_ICON_GROUPS: readonly CategoryIconGroup[] = EXPENSE_ICON_GROUPS
  .map(group => ({
    ...group,
    icons: group.icons.map(item => item.incomeLabel ? { ...item, label: item.incomeLabel } : item),
  }))
  .sort((a, b) => incomeOrder(a) - incomeOrder(b))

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
    item.key.includes(term) || item.label.includes(term) || item.incomeLabel?.includes(term) ||
    item.names?.some(name => name.includes(term)),
  )
}

/** 收入与支出选择器中可选的全部存储键。 */
export const ALL_GROUPED_ICON_KEYS: readonly string[] = Object.freeze(
  EXPENSE_ICON_GROUPS.flatMap(group => group.icons.map(item => item.key)),
)

export function getIconGroupsByKind(kind: string): readonly CategoryIconGroup[] {
  return kind === 'income' ? INCOME_ICON_GROUPS : EXPENSE_ICON_GROUPS
}
