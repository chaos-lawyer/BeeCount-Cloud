# Account artwork

## Groups and custom icons

Open **Assets → Manage groups** on Web or **Assets → More → Account groups** on Android. Create a group and select its accounts. Selecting an account moves it out of any previous custom group. Unchecking it or deleting its group returns it to its default section. The group follows the account's sync ID across renames. Account types, balances and the rules for hidden and excluded accounts stay intact.

Choose a group to change its icon, including the four default groups. To override an individual icon, edit the account. Both pickers support bundled artwork, one emoji and local PNG, JPEG or WebP files up to 5 MiB. The client fits the image on a transparent 64 × 64 canvas and sends only the resulting PNG thumbnail. Resetting restores automatic matching for accounts and the default symbol for groups.

### Sync contract

Upgrade Cloud and the clients together. Cloud uses the existing profile and account columns. Android upgrades personal and shared account tables to schema 42. A signed-out Android installation keeps a local layout. Signed-in layouts are private to the user on that server. An account icon follows the account's existing sharing permissions.

Read `appearance.account_groups` from `GET /api/v1/profile/me`. A missing layout starts at version zero. Send the full layout as a top-level field to `PATCH /api/v1/profile/me`. Ordinary theme updates leave it untouched.

```json
{
  "account_groups": {
    "version": 0,
    "groups": [
      {"id": "travel", "name": "旅行", "icon": "emoji:🧳", "account_ids": ["demo-wallet"]}
    ],
    "default_icons": {"daily": "gift"}
  }
}
```

Use the returned version for the next edit. A stale version returns HTTP 409 with `ACCOUNT_GROUPS_CHANGED`. Reload before editing again. Android keeps offline edits locally and offers a choice of local or remote layout if both changed. Group names are unique within the custom list and have 1–32 characters. A layout can contain 100 custom groups and 5,000 total memberships. The default icon keys are `daily`, `liability`, `investment` and `fixed_receivable`.

The account write APIs use `brand_icon` and sync payloads use `brandIcon`. Omit the key to preserve it during a partial update or send `null` to restore automatic matching. A non-null icon is a bundled key, an `emoji:` sequence or a `data:image/png;base64,` thumbnail of at most 24 KiB decoded. External URLs and SVG are unsupported.

## General icons

BeeCount includes ten original 200 × 200 WebP icons for everyday accounts. The App and Web bundles use the same files and keys.

| Icon keys | Account names |
| --- | --- |
| `vip`, `meal`, `haircut`, `transit`, `topup` | VIP卡、饭卡、理发、公交卡、充值卡 |
| `gift`, `shopping`, `fuel`, `fitness`, `parking` | 礼品卡、购物卡、加油卡、健身卡、停车卡 |

Automatic matching uses the longest matching name or alias in the general catalog after existing bank, merchant and payment matches. Cash accounts only use the general catalog. Vehicles and real estate keep their type icons. These icons are separate from the list of banks.

## Brand artwork

These bundled icons are supplied by the named developers in their App Store listings. The artwork identifies the institution or service associated with an account. Product entries such as Huabei or Yu’E Bao use the provider’s app icon.

| Asset | Publisher listing |
| --- | --- |
| `icbc.webp` | [中国工商银行](https://apps.apple.com/cn/app/id423514795) |
| `abc.webp` | [中国农业银行](https://apps.apple.com/cn/app/id515651240) |
| `boc.webp` | [中国银行](https://apps.apple.com/cn/app/id399608199) |
| `ccb.webp` | [中国建设银行](https://apps.apple.com/cn/app/id391965015) |
| `bocom.webp` | [交通银行](https://apps.apple.com/cn/app/id337876534) |
| `psbc.webp` | [中国邮政储蓄银行](https://apps.apple.com/cn/app/id493489515) |
| `cmb.webp` | [招商银行](https://apps.apple.com/cn/app/id392899425) |
| `ceb.webp` | [中国光大银行](https://apps.apple.com/cn/app/id447733826) |
| `cncb.webp` | [中信银行](https://apps.apple.com/cn/app/id422844108) |
| `spdb.webp` | [浦发银行](https://apps.apple.com/cn/app/id471855847) |
| `cib.webp` | [兴业银行](https://apps.apple.com/cn/app/id433592972) |
| `cmbc.webp` | [中国民生银行](https://apps.apple.com/cn/app/id523091708) |
| `pab.webp` | [平安银行](https://apps.apple.com/cn/app/id1085016815) |
| `cgb.webp` | [广发银行](https://apps.apple.com/cn/app/id415872960) |
| `hxb.webp` | [华夏银行](https://apps.apple.com/cn/app/id1473728816) |
| `bob.webp` | [北京银行](https://apps.apple.com/cn/app/id434831001) |
| `bos.webp` | [上海银行](https://apps.apple.com/cn/app/id631875777) |
| `mybank.webp` | [网商银行](https://apps.apple.com/cn/app/id1012867463) |
| `alipay.webp` | [支付宝](https://apps.apple.com/cn/app/id333206289) |
| `wechat.webp` | [微信](https://apps.apple.com/cn/app/id414478124) |
| `meituan.webp` | [美团](https://apps.apple.com/cn/app/id423084029) |
| `jd.webp` | [京东](https://apps.apple.com/cn/app/id414245413) |
| `jdfinance.webp` | [京东金融](https://apps.apple.com/cn/app/id895682747) |
| `licaitong.webp` | [腾讯理财通](https://apps.apple.com/cn/app/id1187801604) |
| `starbucks.webp` | [星巴克](https://apps.apple.com/cn/app/id499819758) |
| `luckin.webp` | [瑞幸咖啡](https://apps.apple.com/cn/app/id1296749505) |
| `sams.webp` | [山姆会员商店](https://apps.apple.com/cn/app/id818237113) |
| `freshippo.webp` | [盒马](https://apps.apple.com/cn/app/id1063183999) |
