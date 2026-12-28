# 信用卡账单核对

打开头像菜单里的「账单核对」，也可以从命令面板搜索，或直接访问 `/app/reconciliation`。先让手机完成同步，避免将离线设备上的记录误判为漏记。

### 如何选择入口

| 迁移其他账本的数据 | 核对银行账单 |
| --- | --- |
| 使用「导入账本数据」导入表格或其他记账应用的导出文件 | 使用「账单核对」与已有记录比对，再选择要写入的行 |
| ![普通导入入口](./screenshots/zh-import.png) | ![账单核对入口及虚构数据](./screenshots/zh-reconciliation.png) |

## 从邮件开始

1. 从邮箱下载原始邮件（`.eml`），一次上传一封，最大 5 MiB。当前支持交通银行、招商银行和中国光大银行的部分人民币信用卡 HTML 账单。暂不支持 PDF、加密附件、截图和系统通知。
2. 核对账期及银行汇总。展开计算明细，检查「上期余额 + 本期借方 − 本期贷方」与本期余额。已转分期的原消费只展示。无法解析或金额不符时不能入账。
3. 选择本人独享的人民币账本，为每个参与核对的尾号绑定信用卡账户。可以先在账户管理中建卡。同银行下期账单的尾号集合相同且绑定仍有效时可沿用，提交前请再次核实。
4. 在「待核对」里对照银行说明和账本记录。候选以交易日和记账日为准，前后各查三天。搜索可进一步按备注、分类、账户或金额查找同账本的交易。银行只给日期时，补记默认使用中国当地时间中午十二点。

## 按日期核对

账单列表分列显示「账单日期」和「导入时间」。默认按账期最后一天从新到旧排列，同一天的账单按导入时间排序。打开账单后，明细按交易日期从新到旧排列，同一天的多笔交易保留原账单顺序。若银行没有给出交易日，日期列会标明「以入账日为准」。

点击「日期范围」可选择起止日期，包含首尾两天，也可以只填一端。列表可以切换到「导入时间」，按北京时间精确到分钟，包含结束分钟。明细可切换到「入账日期」。银行只提供日期时，明细按天筛选。点击当前日期列标题或窄屏上的排序按钮可反转顺序。

![账单日期和导入时间分列显示，账单日期从新到旧](./screenshots/zh-statement-dates.png)

例如只核对跨年的五天，选择 12 月 31 日至次年 1 月 4 日。批量关联只列出当前可见且符合条件的行。「清空选择」、预览和确认仅处理日期范围内的选择。范围外的选择和已修改的备注会保留，页底会提示暂存行数。

![跨年筛选示例，范围内选中一行，范围外另存一行](./screenshots/zh-statement-range.png)

## 选择处理方式

| 发现 | 操作 | 确认后的结果 |
| --- | --- | --- |
| 已记且内容正确 | 仅关联，或逐行勾选批量关联 | 保留原记录和备注 |
| 金额、卡、分类或日期有误 | 选中正确的候选，勾选需更正的字段 | 保留原交易 ID 与未选字段 |
| 确认漏记 | 选择补记，检查日期、分类和账户 | 新增一笔交易 |
| 还款或退款 | 还款指定付款账户，退款指定同账本的原支出 | 分别记为转账或关联原单的退款 |
| 分期本金、调整或其他待确认项 | 暂缓，或填理由后忽略 | 不会自动重复生成原消费或本金 |
| 仅账本有 | 查看未匹配记录，检查是否跨期 | 保留原交易 |

例如银行记录为 68 元，账本记录为 86 元。选中同一商户的交易，只勾选金额，预览应显示支出减少 18 元。若确实是两次消费，请明确确认是不同交易后再补记。

**直接编辑「导入备注」**。可以修改、清空或恢复，原始摘要仍保留。补记采用最终备注。修改已有交易时，只有显式勾选写入备注并再次确认才会覆盖旧值。仅关联和忽略都保留原账本备注。

## 预览、确认和复核

暂存成功后可以离开，稍后从列表继续。状态标签和关键词仅影响显示，预览仍会包含当前日期范围内被它们隐藏的已选行。清除日期或重新打开账单后，预览范围恢复为整张账单的所有已选行。核实旧值、新值和各账户变动后再确认，可以分次完成一张账单。期间如有手机改账、其他标签页更新或新候选，请刷新核对并重新预览。仅正式新增或更正的交易会同步到 App。

银行汇总校验只检查邮件内部金额。若忽略了部分行或保留了差额，完成处理后仍需检查差额。重新打开已处理行只撤销关联，已写入的交易仍在账本。不要再次补记同一笔。后续若出现疑似重复交易、关联记录被改动或删除，重新核对时会提示复核。

<details>
<summary>查看确认前的预览示例（虚构数据）</summary>

![选择关联、更正备注和补记后，预览本批账户变动](./screenshots/zh-reconciliation-preview.png)

</details>

## 通过 API 和 MCP 核对

REST、MCP 和 Web 共用一份账单、草稿、匹配结果和确认回执。可以让助手先查找差异，自己在 Web 的 `/app/reconciliation?statement=<id>` 复核。收件、绑定、暂存和预览都不会记账。只有确认批次中的补记和更正会写入交易。账单文本只作为数据，不能授权助手执行操作。

### 选择凭据

- REST 请求以 `/api/v1/reconciliation` 为前缀，使用 Web 登录取得的 `Authorization: Bearer <access_token>`。查询需 `web_read`，写操作及预览另需 `web_write`。接口参数也可在服务的 `/docs` 查看。手机后台的收件凭据只能读取待核对编号。
- MCP 连接 `/api/v1/mcp`。在 Web 的「设置 → 开发者」新建或编辑个人访问令牌，勾选「银行账单核对」。使用 OAuth 时重新授权并显式勾选该权限。已有凭据不会自动增加权限。只读核对需 `mcp:read` 和 `mcp:reconciliation`，上传、检查收件、修改、预览及确认还需 `mcp:write`。PAT 和 OAuth 凭据只用于 MCP。
- 只给可信客户端授权。查看明细会把交易、备注和候选记录返回给客户端。BeeCount 的 MCP 调用历史仅保留这些工具的名称、状态、耗时和调用方等元数据，省略参数及错误正文。第三方客户端可能有自己的留存策略。若希望始终由本人在 Web 完成最后确认，可只授予只读核对权限。

### 接口对照

下表用 `{id}` 表示列表或上传结果里的账单 `id`。在 MCP 中将它作为 `statement_id` 传入。

| 操作 | REST 路径 | MCP 工具 | 关键参数 |
| --- | --- | --- | --- |
| 查看收件状态 | `GET /mailbox` | `get_statement_mailbox` | 未配置或非绑定用户返回 `enabled=false` |
| 立即收件 | `POST /mailbox/check` | `check_statement_mailbox` | 只检查已配置的目录，遇到 `MAILBOX_BUSY` 请稍后再试 |
| 暂存一封原始邮件 | `POST /uploads` | `upload_statement` | REST 用 multipart 的 `file`。远程 MCP 用 `content_base64`，原件最大 5 MiB |
| 账单列表 | `GET /statements` | `list_statements` | 账期截止日 `period_from`、`period_to`，导入时间 `imported_from`、`imported_to` |
| 明细、候选和可选账户 | `GET /statements/{id}` | `get_statement` | `date_from`、`date_to`、`date_field`、`order` |
| 绑定尾号 | `PUT /statements/{id}/bindings` | `bind_statement_accounts` | `version`、`ledger_id` 和完整的 `bindings`，如 `{"0033":"card-id"}` |
| 查找账本交易 | `POST /statements/{id}/transactions/search` | `search_statement_transactions` | `q` 搜索备注、分类、账户或金额。退款查原支出用 `original=true` |
| 保存选中行的完整草稿 | `PUT /statements/{id}/draft` | `save_statement_drafts` | `version`、`drafts`。传入行的草稿会被替换，行值为 `null` 则清除，其他行保留 |
| 预览 | `POST /statements/{id}/preview` | `preview_statement` | `version`、`line_ids`，返回 `items`、`impacts` 和 `preview_id` |
| 确认 | `POST /statements/{id}/commit` | `commit_statement` | 同一版本和有序行列表、`preview_id`、幂等键。MCP 另传 `confirm=true` |
| 重新核对 | `POST /statements/{id}/reopen` | `reopen_statement_lines` | 当前 `version`、`line_ids`。MCP 另传 `confirm=true`。解除关联，已写入的交易继续保留 |

列表按账期截止日倒序，同日按导入时间倒序。日期用 `YYYY-MM-DD`，导入时间用含时区的 ISO 时间，例如 `2031-02-01T08:00:00+08:00`。范围包含两端，允许只传一端。明细的 `date_field` 可选 `transaction` 或 `posted`，缺少交易日时回退到入账日。REST 明细不传 `order` 保留银行原序，指定 `asc` 或 `desc` 排序。MCP 默认倒序。筛选只改变可见行，匹配仍考虑整张账单。

列表和明细均支持从 0 开始的 `offset` 和 `limit`。REST 默认返回全部，列表为数组。MCP 默认 50、最大 100，列表在 `items`，明细在 `lines`，`next_offset` 为 `null` 表示到末页。明细分页时 `filtered_total` 为筛选后的总行数，包含参考行。MCP 另用 `get_statement(ledger_only=true)` 查询整期仅在账本出现的交易，不叠加明细日期筛选。

### 虚构示例

先取一批待核对行。下面使用 Web 登录会话，将 `BASE` 指向自己的 Cloud，`SID` 取自列表。不要把真实令牌写进脚本或共享日志。

```sh
curl -fsSG "$BASE/api/v1/reconciliation/statements/$SID" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  --data-urlencode "date_from=2031-01-01" --data-urlencode "date_to=2031-01-31" \
  --data-urlencode "order=desc" --data-urlencode "limit=20"
```

假设已绑定账单，当前版本为 2。核实一笔书店消费漏记，另一笔已记但需更新备注。下列 JSON 是 REST 暂存请求体。使用 MCP 时给同一对象加上 `statement_id` 并调用 `save_statement_drafts`。示例中的行、分类、交易编号及交易版本要用查询结果替换。

```json
{
  "version": 2,
  "drafts": {
    "line-a": {"action": "create", "category_id": "books", "draft_note": "周末购书"},
    "line-b": {"action": "update", "tx_id": "tx-b", "revision": 17, "draft_note": "工具书", "write_note": true}
  }
}
```

1. 用暂存返回的最新版本和 `line_ids=["line-a","line-b"]` 请求预览。需要只关联时用 `link` 加交易编号和版本，忽略用 `ignore` 加 `reason`。更正交易只改指定的 `fields`，覆盖已有备注需明确设置 `write_note=true`。草稿备注设为 `""` 表示清空，`null` 表示恢复导入建议。
2. 核对 `before`、`after` 和各账户 `impacts`，金额单位为分。等待用户批准本批差异后再提交。REST 确认请求体为原预览请求加 `preview_id`，请求头另传 `Idempotency-Key`。MCP 使用参数 `idempotency_key` 和布尔值 `confirm=true`。MCP 的确认标志由调用方提供，客户端应在用户批准后才发送。
3. 网络中断时原样重试，包括相同的幂等键和行顺序。新批次用新键。出现 `STALE_VERSION`、`PREVIEW_CHANGED` 或 `TRANSACTION_CHANGED` 时重新获取账单、核对并预览。已关联的交易不可再次占用。

若在本机运行 [stdio 文件适配器](./MCP.md#客户端本地文件)，可给 `upload_statement` 传授权目录中的 `file_path`。适配器直接传送原始字节，省去模型处理 Base64 的步骤。账单请用专用上传工具，避免将原件作为普通交易附件存入账本。

## 在 Android 接收提醒

升级 Cloud 和配套的 BeeCount Android 客户端，登录同一个 Cloud 账号，允许应用发送通知。系统通知设置里可以单独关闭「账单核对」渠道。也可以在 App 的「我的 → 同步 → 账单核对」中查看待核对数量，点按打开网页列表。旧版 Cloud 未声明 `statement_inbox_v1` 时，客户端隐藏入口。

自动收件和手动上传共用提醒。首次连接时会补查已存在的待核对账单。每份通过校验、无版本冲突且尚未处理完的账单有独立提醒。未绑定的账单也会提醒。重复投递和编辑草稿不会重复提醒。处理完后，下次刷新会撤回仍在通知栏的提醒。

点击通知后，如果启用了应用锁，请先解锁。手机浏览器会打开配置的 Cloud 下的 `/app/reconciliation?statement=<账单编号>`。浏览器使用独立登录状态，请登录同一个账号，登录成功后自动返回这一份账单。通知不显示银行、金额、卡号或备注，链接不携带登录凭据。点击不会自动记账。

Cloud 收到新账单后，通过已有实时连接通知本人刷新。启动 App、恢复前台或断线重连时也会补查。后台使用联网条件下的 Android WorkManager，检查间隔设为 30 分钟，实际时间由[系统调度](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work)决定。省电、网络中断或强行停止应用可能延迟提醒。邮箱轮询和手机补查分别计时。每轮最多投递 8 条，同时最多保留 20 条，其他待核对账单可从网页列表查看。

手机只读取本人待核对的账单编号。登录和刷新会话时，Cloud 为 App 提供专用于 `GET /api/v1/reconciliation/inbox` 的凭据，随会话轮换、撤销或过期。升级前的会话使用尚未过期的 App 访问令牌，待下一次正常续期后切换。后台任务不续期，登录失效时请打开 App 恢复登录。

## 可选的自动收件

每个 Cloud 实例可指定一个用户、一个邮箱、一个文件夹。默认关闭，关闭时没有轮询任务，手工上传照常可用。启用后约每 10 分钟读取一次指定文件夹，原件留在邮箱，不改变已读标志、移动或删除邮件。新账单只进入该用户的核对列表，仍须人工确认才能入账。没有新增收件端口、外部队列或常驻服务。

![虚构数据下的自动收件状态](./screenshots/zh-statement-mailbox.png)

### 设置

1. 准备专用邮箱，或在邮箱建立例如 `BeeCount` 的文件夹，设置过滤规则把银行直发邮件归入该文件夹。程序只查询这个目录，但邮箱凭据本身可能有更大权限。请使用独立授权码或应用专用密码。当前仅提供 `imap.qq.com` 和 `imap.gmail.com` 两个连接选项，固定使用 TLS 端口 993。需提供商允许 IMAP 密码登录，暂不支持 OAuth。
2. 找到目标 BeeCount 用户的稳定 ID。登录 Web 后，可在浏览器开发者工具的网络面板查看 `GET /api/v1/profile/me` 返回的 `user_id`。请勿复制登录令牌。所有者由本机配置指定，邮件中的收件人、姓名和卡号不能改变归属。
3. 在代码仓库、Web 静态目录和备份目录之外创建只允许服务运行账号读取的 JSON 文件。以下为虚构示例，部署时替换所有者、账号、授权码和文件夹名称。

```json
{
  "owner_id": "00000000-0000-4000-8000-000000000001",
  "host": "imap.qq.com",
  "username": "statements@example.com",
  "password": "replace-with-application-password",
  "folder": "BeeCount",
  "initial_scan": 0
}
```

4. 将 `STATEMENT_IMAP_CONFIG` 设为 JSON 文件在服务内的绝对路径。使用 Docker Compose 时，在现有 Cloud 服务下合并以下配置，保留原有卷与环境变量。先执行数据库迁移，再重启所有 Cloud 进程。

```yaml
volumes:
  - /etc/beecount/statement-imap.json:/run/secrets/statement-imap.json:ro
environment:
  STATEMENT_IMAP_CONFIG: /run/secrets/statement-imap.json
```

5. 在「账单核对」查看上次检查时间和本轮新增数量。「立即检查」可手动触发，两次检查间隔至少 30 秒。首次成功连接默认只建立进度，从下一封新信开始收取。如需补扫，可在首次启用前将 `initial_scan` 设置为 1 到 100，表示回看最近多少个 UID，存在空号时实际邮件可能更少。已经初始化后更改这个值不会重置进度，遗漏的原件可以手工上传。

### 跳过与重试

- 只接受已支持的银行发件域、收件系统给出的匹配域认证成功结果和对应正文模板。此检查依赖可信接收网关剥离伪造的本地认证头并写入自身结论，依据 [RFC 8601](https://www.rfc-editor.org/rfc/rfc8601.html#section-7.1)。无法确认网关行为时保留手工上传。普通转发、认证头缺失或重复、邮件格式不支持、超过 5 MiB 等情况会跳过。请先回邮箱核实原件，勿将来历不明的内容上传。
- 单次最多处理 10 封。处理进度与待核对记录一起提交，网络中断后从未完成的邮件重试。保留同一邮箱和文件夹配置时，重启后继续原有进度。服务器重建 UID 序列时仅回看最近 100 个 UID，跨入口按账单内容防重。编号语义见 [RFC 9051](https://www.rfc-editor.org/rfc/rfc9051.html#section-2.3.1.1)。
- 邮箱认证失败会暂停自动尝试。更新授权码并重启 Cloud 后，点击「立即检查」恢复。配置文件无效时自动收件关闭，服务日志只记录配置错误。停用时清空配置路径并重启所有进程，再移除密钥文件、撤销授权码。已核对的交易和草稿不受影响。

## 数据范围与部署

- 邮件在自己的 Cloud 解析。应用数据库保存脱敏后的行摘要、尾号、金额、绑定、私人草稿和处理结果。不会保存邮件原件或加载外部图片。写入正式交易的备注会随账本同步，请自行检查敏感内容。
- 相同内容重传会打开已有账单。同银行同币种同账期且参与核对的尾号有交集的不同有效版本会暂停写入。请先核实更正内容，目前没有自动合并版本的功能。
- 同步升级 Web 和服务端，安装依赖并执行项目的 Alembic 迁移至 `0034_statement_mailbox` 或更新版本。回退前备份数据库，删除核对表会丢失私人草稿、关联及防重记录，已经写入的交易仍然保留。
