"""跨账本聚合读端点:/workspace/{accounts,categories,tags,transactions,
ledger-counts,analytics}。

跟 ledgers.py 的区别:这里的查询不锁定到单个账本,会扫 caller 所有可见账本的
projection 做聚合(tx 计数 / balance / category 排行等)。
去重 / 跨账本 dedup / owner 信息回填的逻辑也在这里。"""
from __future__ import annotations

import hashlib
import statistics as _stats

from fastapi import Request, Response
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import exists, false as sa_false, text as sa_text

from ._settlement_rows import transaction_page
from ._workspace_rows import workspace_transaction_items
from ._shared import *  # noqa: F401,F403 — imports + helpers + router
from ._category_hierarchy import (
    workspace_category_filter_clause,
    load_owner_hierarchies,
)
from ...models import ExchangeRateCache, ReadTxTag, UserExchangeRateProjection
from ...money import round_currency_amount
from ...read_cache import read_result_cache
from ...search_index import tx_text_search_clause
from ...services.financial_details import allocated_amounts, transfer_debit, transfer_debit_column


def _make_etag(parts: tuple[Any, ...]) -> str:
    raw = repr(parts).encode("utf-8")
    return f'W/"{hashlib.sha256(raw).hexdigest()[:24]}"'


def _check_etag(request: Request | None, response: Response | None, etag: str) -> Response | None:
    if response is not None:
        response.headers["ETag"] = etag
        response.headers["Cache-Control"] = "private, no-cache"
    if request is not None:
        inm = (request.headers.get("if-none-match") or "").strip()
        if inm and (inm == etag or inm == "*"):
            return Response(
                status_code=304,
                headers={"ETag": etag, "Cache-Control": "private, no-cache"},
            )
    return None


class WorkspaceOverviewOut(BaseModel):
    year_expense: WorkspaceAnalyticsOut
    year_income: WorkspaceAnalyticsOut
    month_expense: WorkspaceAnalyticsOut
    all_expense: WorkspaceAnalyticsOut
    ledger_counts: WorkspaceLedgerCountsOut
    accounts: list[WorkspaceAccountOut]
    tags: list[WorkspaceTagOut]
    categories: list[WorkspaceCategoryOut]
    budgets: list[ReadBudgetOut]
    budget_usage: ReadBudgetUsageOut | None = None

# ---------------------------------------------------------------------------
# 净值历史 — 响应 schema
# ---------------------------------------------------------------------------

class NetWorthHistorySeriesItemOut(BaseModel):
    bucket: str
    net_worth: float
    assets: float
    liabilities: float


class NetWorthHistoryOut(BaseModel):
    series: list[NetWorthHistorySeriesItemOut]
    multi_currency: bool

ReviewFilter = Literal["unclassified", "unattached_card", "pending"]


def _review_clause(ledgers: list[Ledger], review: ReviewFilter, offset: int):
    from sqlalchemy import and_
    from ...models import UserAccountProjection
    from ...services.settlements import reimbursement_filter

    tx = ReadTxProjection
    if review == "pending":
        return reimbursement_filter("pending")
    clauses = []
    for ledger in ledgers:
        start, end, _ = _analytics_range(scope="month", period=None, tz_offset_minutes=offset,
            month_start_day=(ledger.month_start_day or 1) if review == "unattached_card" else 1)
        if review == "unclassified":
            condition = and_(tx.tx_type != "transfer", func.coalesce(tx.category_sync_id, "") == "",
                             func.coalesce(tx.category_name, "") == "", tx.settlement_origin_id.is_(None),
                             tx.financial_details["splits"].as_string().is_(None))
        else:
            cards = select(UserAccountProjection.sync_id).where(
                UserAccountProjection.user_id == ledger.user_id, UserAccountProjection.account_type == "credit_card",
            )
            condition = and_(tx.tx_type == "expense", tx.account_sync_id.in_(cards),
                             func.coalesce(tx.attachments_json, "").in_(("", "[]", "null")))
        clauses.append(and_(tx.ledger_id == ledger.id, tx.happened_at >= start, tx.happened_at < end, condition))
    return or_(*clauses) if clauses else sa_false()


def _filter_transactions(
    db: Session, query: Any, ledgers: list[Ledger], *, tx_type: str | None,
    account_name: str | None, account_sync_id: str | None, tx_sync_id: str | None,
    tag_sync_id: str | None, category_sync_id: str | None, include_children: bool,
    direct_only: bool, q: str | None, amount_min: float | None, amount_max: float | None,
    date_from: datetime | None, date_to: datetime | None, review: ReviewFilter | None, offset: int,
) -> Any:
    """Keep list, count and CSV on the same identity, text and time predicates."""
    if review:
        query = query.where(_review_clause(ledgers, review, offset))
    if tx_type:
        query = query.where(ReadTxProjection.tx_type == tx_type)
    if account_name:
        pattern = f"%{account_name}%"
        query = query.where(or_(
            ReadTxProjection.account_name.ilike(pattern),
            ReadTxProjection.from_account_name.ilike(pattern),
            ReadTxProjection.to_account_name.ilike(pattern),
        ))
    # tx 自身 sync_id 过滤(单条精确查找)
    if tx_sync_id:
        query = query.where(ReadTxProjection.sync_id == tx_sync_id)
    # Tag 精确过滤:优先走 read_tx_tag 关系表复合索引 (ledger_id, tag_sync_id, tx_sync_id)。
    if tag_sync_id:
        query = query.where(
            exists(
                select(1).where(
                    ReadTxTag.ledger_id == ReadTxProjection.ledger_id,
                    ReadTxTag.tx_sync_id == ReadTxProjection.sync_id,
                    ReadTxTag.tag_sync_id == tag_sync_id,
                )
            )
        )
    if category_sync_id:
        query = query.where(workspace_category_filter_clause(
            db, ledgers, category_sync_id,
            include_children=include_children, direct_only=direct_only,
        ))
    if account_sync_id:
        query = query.where(or_(
            ReadTxProjection.account_sync_id == account_sync_id,
            ReadTxProjection.from_account_sync_id == account_sync_id,
            ReadTxProjection.to_account_sync_id == account_sync_id,
        ))
    if q:
        query = query.where(tx_text_search_clause(db, q))
    # 金额范围 — 跟 mobile search_page 对齐,按 abs(amount) 过滤(expense 是
    # 正值存储,但用户视觉上看到的也是正数,直接比较 amount 即可。如果未来
    # 改成 signed 存储再调整)。
    if amount_min is not None:
        query = query.where(ReadTxProjection.amount >= amount_min)
    if amount_max is not None:
        query = query.where(ReadTxProjection.amount <= amount_max)
    # 日期范围 — happened_at 是 UTC 存储,前端传 ISO datetime 即可;
    # date_from 含,date_to 不含(独占,匹配 mobile "<endOfDay" 半开区间习惯)。
    if date_from is not None:
        query = query.where(ReadTxProjection.happened_at >= _to_utc(date_from))
    if date_to is not None:
        query = query.where(ReadTxProjection.happened_at < _to_utc(date_to))
    return query


@router.get("/workspace/transactions", response_model=WorkspaceTransactionPageOut)
def list_workspace_transactions(
    ledger_id: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    tx_type: str | None = Query(default=None),
    review: ReviewFilter | None = Query(default=None),
    review_offset: int = Query(default=0, ge=-720, le=840),
    account_name: str | None = Query(default=None),
    q: str | None = Query(default=None),
    group_reimbursements: bool = False,
    tx_sync_id: str | None = Query(default=None, description="按 tx 自身 syncId 精确过滤(用于 admin/integrity 跳到具体交易)"),
    tag_sync_id: str | None = Query(default=None, description="按 tag syncId 精确过滤,不走模糊搜索"),
    category_sync_id: str | None = Query(default=None, description="按 category syncId 过滤"),
    include_children: bool = Query(default=True, description="按一级分类过滤时是否展开二级子分类（默认 true）"),
    direct_only: bool = Query(default=False, description="仅看直接记在该分类上的交易，不展开子分类"),
    account_sync_id: str | None = Query(default=None, description="按 account syncId 精确过滤(含 from/to)"),
    amount_min: float | None = Query(default=None, description="金额下限(含)。按 abs(amount) 比较以兼容 expense 负值"),
    amount_max: float | None = Query(default=None, description="金额上限(含)"),
    date_from: datetime | None = Query(default=None, description="happened_at >= date_from"),
    date_to: datetime | None = Query(default=None, description="happened_at < date_to(独占,前端传当天 23:59:59 即可包含整天)"),
    limit: int = Query(default=20, ge=1, le=2000),
    offset: int = Query(default=0, ge=0),
    cursor: str | None = Query(default=None, description="游标分页 token(来自上一页 next_cursor),传此项可走索引跳过 OFFSET 扫描"),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WorkspaceTransactionPageOut:
    is_admin = _is_admin(current_user)

    # 账本筛选 → 内部 id 列表(已排除软删账本,issue #31)
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin,
        ledger_id=ledger_id, user_id=user_id,
    )
    if not ledgers:
        return WorkspaceTransactionPageOut(items=[], total=0, limit=limit, offset=offset)

    ledger_internal_ids = [l.id for l in ledgers]
    ledger_meta: dict[str, tuple[str, str]] = {
        l.id: (l.external_id, _resolve_ledger_name(db, ledger=l)) for l in ledgers
    }
    # 各账本的最新 change_id —— 客户端比对用(单次批量查询)
    change_id_by_ledger = _latest_change_ids_by_ledger(db, ledger_internal_ids)

    owner_map = _owner_map_for_ledgers(db, ledgers)

    # 组装 projection query:filter + sort + paginate 全交给 SQL + index
    query = select(ReadTxProjection).where(ReadTxProjection.ledger_id.in_(ledger_internal_ids))
    query = _filter_transactions(
        db, query, ledgers, tx_type=tx_type, account_name=account_name,
        account_sync_id=account_sync_id, tx_sync_id=tx_sync_id, tag_sync_id=tag_sync_id,
        category_sync_id=category_sync_id, include_children=include_children,
        direct_only=direct_only, q=q, amount_min=amount_min, amount_max=amount_max,
        date_from=date_from, date_to=date_to, review=review, offset=review_offset,
    )

    total_cache_key = (
        "workspace_tx_total", review, review_offset,
        tuple((l.id, l.month_start_day, _analytics_range(
            scope="month", period=None, tz_offset_minutes=review_offset,
            month_start_day=(l.month_start_day or 1) if review == "unattached_card" else 1,
        )[2]) for l in ledgers) if review else (),
        id(db.get_bind()),
        tuple(sorted(change_id_by_ledger.items())),
        tx_type or "",
        account_name or "",
        tx_sync_id or "",
        tag_sync_id or "",
        category_sync_id or "",
        include_children,
        direct_only,
        account_sync_id or "",
        q or "",
        amount_min,
        amount_max,
        date_from.isoformat() if date_from is not None else "",
        date_to.isoformat() if date_to is not None else "",
        group_reimbursements,
    )
    rows, total, visible_count, groups, next_cursor = transaction_page(
        db,
        query,
        grouped=group_reimbursements,
        offset=offset,
        limit=limit,
        cursor=cursor,
        total_cache_key=total_cache_key,
    )

    out_items = workspace_transaction_items(
        db, rows, ledgers, ledger_meta, change_id_by_ledger, owner_map,
    )
    visible = out_items[:visible_count]
    for row, item in zip(rows, visible):
        if indices := groups.get((row.ledger_id, row.sync_id)):
            # Copy before attaching the list, so the first member cannot reference itself.
            item.reimbursement_group = [item.model_copy(), *(out_items[index] for index in indices)]
    return WorkspaceTransactionPageOut(
        items=visible,
        total=total,
        limit=limit,
        offset=offset,
        next_cursor=next_cursor,
    )


# ---------------------------------------------------------------------------
# CSV 导出 — 跟 list_workspace_transactions 共用一组 filter,流式输出。
# 设计:.docs/web-csv-export-design.md
# ---------------------------------------------------------------------------


_CSV_HEADERS_BY_LANG: dict[str, list[str]] = {
    # 跟 mobile lib/pages/data/export_page.dart 的 12 列严格对齐(v30 加币种):
    # Type, Category, SubCategory, Amount, Currency, Account, FromAccount,
    # ToAccount, Note, Time, Tags, Attachments
    "zh-CN": ["类型", "分类", "二级分类", "金额", "币种", "账户", "转出账户",
              "转入账户", "备注", "时间", "标签", "附件"],
    "zh-TW": ["類型", "分類", "二級分類", "金額", "幣種", "帳戶", "轉出帳戶",
              "轉入帳戶", "備註", "時間", "標籤", "附件"],
    "en":    ["Type", "Category", "Subcategory", "Amount", "Currency",
              "Account", "From Account", "To Account", "Note", "Time",
              "Tags", "Attachments"],
}

_TX_TYPE_LABELS_BY_LANG: dict[str, dict[str, str]] = {
    "zh-CN": {"income": "收入", "expense": "支出", "transfer": "转账"},
    "zh-TW": {"income": "收入", "expense": "支出", "transfer": "轉帳"},
    "en":    {"income": "Income", "expense": "Expense", "transfer": "Transfer"},
}


def _normalize_lang(lang: str | None) -> str:
    """归一化 ?lang= 到 zh-CN / zh-TW / en,无效值落回 en(跟 web 默认一致)。"""
    if not lang:
        return "en"
    s = lang.strip().lower().replace("_", "-")
    if s.startswith("zh-tw") or s in {"zh-hant", "zh-hk", "zh-mo"}:
        return "zh-TW"
    if s.startswith("zh"):
        return "zh-CN"
    return "en"


@router.get("/workspace/transactions.csv")
def export_workspace_transactions_csv(
    tx_revisions: list[int] | None = Query(default=None),
    include_native: bool = Query(default=False),
    ledger_id: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    tx_type: str | None = Query(default=None),
    review: ReviewFilter | None = Query(default=None),
    review_offset: int = Query(default=0, ge=-720, le=840),
    account_name: str | None = Query(default=None),
    q: str | None = Query(default=None),
    tx_sync_id: str | None = Query(default=None),
    tx_ids: list[str] | None = Query(
        default=None,
        description="按 sync_id 集合导出(批量选中场景);传入则忽略其它过滤参数",
    ),
    tag_sync_id: str | None = Query(default=None),
    category_sync_id: str | None = Query(default=None),
    include_children: bool = Query(default=True),
    direct_only: bool = Query(default=False),
    account_sync_id: str | None = Query(default=None),
    amount_min: float | None = Query(default=None),
    amount_max: float | None = Query(default=None),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    tz_offset_minutes: int = Query(
        default=0,
        description="客户端本地时区偏移,正数 = 东半球;Time 列按这个折算",
    ),
    lang: str | None = Query(
        default=None,
        description="表头 + Type 列语言。zh-CN / zh-TW / en;默认 en",
    ),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """导出当前用户可见账本的 tx 明细为 CSV(UTF-8 BOM)。

    跟 mobile `lib/pages/data/export_page.dart` 严格对齐(11 列、本地化表头、
    parent/sub 分类拆列、单 Time 列、Type 本地化为 收入/支出/转账)。这样 web
    导出 → mobile 导入可以无损 round-trip。

    - 字段(11):type,category,subcategory,amount,account,from_account,
      to_account,note,time,tags,attachments
    - subcategory:level=2 时 category 写父类名、subcategory 写当前;level=1 时
      只写 category。父类名从账本所有者的分类树读取。
    - time:`  YYYY-MM-DD HH:mm:ss  `(前后各 2 空格,App 一致,Excel 列宽好看)
    - 流式 yield_per(500),50k+ 笔 server 内存稳定
    - 文件名:`beecount-<ledger>-<date_from>_<date_to>.csv`,中文走 RFC 5987
    """
    from urllib.parse import quote
    from sqlalchemy.orm import aliased
    from fastapi.responses import StreamingResponse

    is_admin = _is_admin(current_user)
    lang_key = _normalize_lang(lang)
    headers = _CSV_HEADERS_BY_LANG[lang_key]
    if include_native:
        headers = headers + {
            "zh-CN": ["本位币金额", "本位币"], "zh-TW": ["本位幣金額", "本位幣"],
            "en": ["Native Amount", "Base Currency"],
        }[lang_key]
    type_labels = _TX_TYPE_LABELS_BY_LANG[lang_key]

    # 账本筛选 — 跟 list_workspace_transactions 完全一致(含软删过滤,issue #31)
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin,
        ledger_id=ledger_id, user_id=user_id,
    )

    if ledgers:
        ledger_internal_ids = [l.id for l in ledgers]
        primary_name = _sanitize_filename(_resolve_ledger_name(db, ledger=ledgers[0]))
    else:
        ledger_internal_ids = []
        primary_name = "ledger"
    # v30 多币种:currency_code NULL 的历史行按其账本本位币兜底(导出自包含)
    ledger_currency_by_id = {l.id: (l.currency or "CNY") for l in ledgers}

    owner_by_ledger = {ledger.id: ledger.user_id for ledger in ledgers}
    hierarchies = load_owner_hierarchies(db, owner_by_ledger.values())
    query = select(ReadTxProjection)

    if ledger_internal_ids:
        query = query.where(ReadTxProjection.ledger_id.in_(ledger_internal_ids))
    else:
        query = query.where(false_literal())

    # tx_ids 模式:批量选中导出走 sync_id IN (...) 直接限定,忽略其它 filter
    # —— 用户已经显式选好了行,日期 / q 等参数再叠加只会让 CSV 比预期少几条
    # 这种反直觉行为。ledger 限定仍生效,跨 ledger 的 sync_id 不会越权。
    if tx_ids:
        cleaned_ids = [s for s in (s.strip() for s in tx_ids) if s]
        if cleaned_ids:
            query = query.where(ReadTxProjection.sync_id.in_(cleaned_ids))
        else:
            query = query.where(false_literal())
    else:
        query = _filter_transactions(
            db, query, ledgers, tx_type=tx_type, account_name=account_name,
            account_sync_id=account_sync_id, tx_sync_id=tx_sync_id, tag_sync_id=tag_sync_id,
            category_sync_id=category_sync_id, include_children=include_children,
            direct_only=direct_only, q=q, amount_min=amount_min, amount_max=amount_max,
            date_from=date_from, date_to=date_to, review=review, offset=review_offset,
        )

    # Only a bounded explicit selection is materialized. Validate the exact same
    # objects that will be serialized, before sending a 200 or any CSV bytes.
    selected = None
    if tx_revisions is not None:
        if not tx_ids or len(tx_ids) > 200 or len(tx_ids) != len(tx_revisions) or not ledger_id:
            raise HTTPException(status_code=422, detail="Invalid transaction selection")
        selected = list(db.scalars(query))
        expected = dict(zip(tx_ids, tx_revisions))
        if len(selected) != len(tx_ids) or any(
            expected.get(row.sync_id) != row.source_change_id for row in selected
        ):
            raise HTTPException(status_code=409, detail="REVISION_CONFLICT: selection changed")

    query = query.order_by(
        ReadTxProjection.happened_at.desc(),
        ReadTxProjection.tx_index.desc(),
    ).execution_options(stream_results=True)

    tz_delta = timedelta(minutes=tz_offset_minutes)

    def generate():
        # BOM 让 Excel 双击中文不乱码
        yield "\ufeff"
        yield ",".join(_csv_field(h) for h in headers) + "\n"
        rows = selected if selected is not None else db.scalars(query).yield_per(500)
        for tx in rows:
            is_transfer = tx.tx_type == "transfer"

            local_dt = _to_utc(tx.happened_at) + tz_delta
            tags_list = _tags_list(tx.tags_csv)
            attachment_names = _attachment_names(tx.attachments_json)

            category_col = ""
            sub_category_col = ""
            if not is_transfer:
                hierarchy = hierarchies.get(owner_by_ledger.get(tx.ledger_id))
                category, parent = (
                    hierarchy.resolve_tx_category(
                        category_sync_id=tx.category_sync_id,
                        category_name=tx.category_name,
                        category_kind=tx.category_kind or tx.tx_type,
                    )
                    if hierarchy is not None
                    else (None, None)
                )
                name = tx.category_name or (category.name if category else "")
                parent_name = parent.name if parent else None
                if not parent_name and category is not None and category.level == 2:
                    parent_name = category.parent_name
                if parent_name:
                    category_col, sub_category_col = parent_name, name
                else:
                    category_col = name

            type_label = type_labels.get(tx.tx_type or "", tx.tx_type or "")

            # mobile 用前后各 2 空格,Excel 列宽好看 — 完全一致
            time_str = (
                f"  {local_dt.strftime('%Y-%m-%d %H:%M:%S')}  "
            )

            # v30 多币种:currency_code 为 NULL 的历史行按账本本位币兜底
            # (与统计读取端同语义,导出自包含可回导)
            currency_col = (
                tx.currency_code
                or ledger_currency_by_id.get(tx.ledger_id)
                or "CNY"
            ).upper()

            extra = []
            if include_native:
                base = ledger_currency_by_id[tx.ledger_id].upper()
                native = tx.native_amount
                if native is None and currency_col == base:
                    native = tx.amount
                extra = [f"{native:.2f}" if native is not None else "", _csv_field(base)]
            yield ",".join([
                _csv_field(type_label),
                _csv_field(category_col),
                _csv_field(sub_category_col),
                f"{tx.amount:.2f}" if tx.amount is not None else "",
                _csv_field(currency_col),
                _csv_field(tx.account_name) if not is_transfer else "",
                _csv_field(tx.from_account_name) if is_transfer else "",
                _csv_field(tx.to_account_name) if is_transfer else "",
                _csv_field(tx.note),
                _csv_field(time_str),
                _csv_field(",".join(tags_list)),
                _csv_field(",".join(attachment_names)),
                *extra,
            ]) + "\n"

    if date_from is None and date_to is None:
        # 没设日期 → 用导出当下本地时间戳。多次下载文件名才能区分,且非日期
        # filter(category / account / q)也不会被误标成 "all"。
        local_now = datetime.now(timezone.utc) + tz_delta
        period_segment = local_now.strftime("%Y%m%d-%H%M%S")
    else:
        period_from = date_from.isoformat()[:10] if date_from else "all"
        period_to = date_to.isoformat()[:10] if date_to else "all"
        period_segment = f"{period_from}_{period_to}"
    filename = f"beecount-{primary_name}-{period_segment}.csv"
    ascii_filename = filename.encode("ascii", "replace").decode("ascii")

    return StreamingResponse(
        generate(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": (
                f'attachment; filename="{ascii_filename}"; '
                f"filename*=UTF-8''{quote(filename)}"
            ),
            "Cache-Control": "no-store",
        },
    )


def _attachment_names(raw: str | None) -> list[str]:
    """从 attachments_json 里挑 fileName(跟 mobile 导出用 fileName 一致)。"""
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(parsed, list):
        return []
    out: list[str] = []
    for item in parsed:
        if isinstance(item, dict):
            name = item.get("fileName") or item.get("file_name") or item.get("name")
            if name:
                out.append(str(name))
    return out


def false_literal():
    """SQL FALSE 字面量(用于"用户无任何账本可读"时的强制空结果)。"""
    from sqlalchemy import literal
    return literal(False)


@router.get("/workspace/accounts", response_model=list[WorkspaceAccountOut])
def list_workspace_accounts(
    ledger_id: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
    limit: int = Query(default=500, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[WorkspaceAccountOut]:
    is_admin = _is_admin(current_user)
    target_user_id = user_id if (is_admin and user_id) else current_user.id

    # --- 1. 从 snapshot 聚合账户（手机同步写入的数据，已排除软删账本 issue #31） ---
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin,
        ledger_id=ledger_id, user_id=user_id,
    )
    # 未指定 ledger_id 时聚合个人 user-global 账户余额,排除加入的他人共享账本
    # (与 App _kExcludeJoinedSharedLedgerSql 和 MCP 口径一致)。
    if not ledger_id:
        ledgers = [lg for lg in ledgers if lg.user_id == target_user_id]
    if not ledgers:
        return []
    ledger_internal_ids = [l.id for l in ledgers]

    # account 是 **user-global** 实体(Flutter 侧 Accounts 表没 ledger_id),但
    # projection 历史上 per-ledger 重复存(snapshot 每 ledger 各一份)。所以 tx
    # 聚合也要 **跨 ledger** 按 account_sync_id 累加,不能按 (ledger, account)
    # 分桶 —— 否则后面的 dedup(`best_by_key` 按 last_change_id 留一份 ledger
    # 下的 account)会跟 tx 聚合的 ledger 对不上,tx_count 永远 miss。
    # 用户可见 ledger 范围靠 `ledger_id IN ledger_internal_ids` 限定。
    from sqlalchemy import case as sa_case

    # Main account stats: income + expense,按 account_sync_id 聚合
    main_stats = db.execute(
        select(
            ReadTxProjection.account_sync_id,
            func.count().label("cnt"),
            func.coalesce(func.sum(sa_case(
                (ReadTxProjection.tx_type == "income", ReadTxProjection.amount),
                else_=0.0)), 0.0).label("income"),
            func.coalesce(func.sum(sa_case(
                (ReadTxProjection.tx_type == "expense", ReadTxProjection.amount),
                else_=0.0)), 0.0).label("expense"),
        ).where(
            ReadTxProjection.ledger_id.in_(ledger_internal_ids),
            ReadTxProjection.account_sync_id.is_not(None),
            ReadTxProjection.tx_type.in_(["income", "expense"]),
        ).group_by(ReadTxProjection.account_sync_id)
    ).all()

    # Transfer balance effects: from_account = minus, to_account = plus
    transfer_from = db.execute(
        select(
            ReadTxProjection.from_account_sync_id,
            func.count().label("cnt"),
            func.coalesce(func.sum(transfer_debit_column(
                ReadTxProjection.amount, ReadTxProjection.financial_details,
            )), 0.0).label("amt"),
        ).where(
            ReadTxProjection.ledger_id.in_(ledger_internal_ids),
            ReadTxProjection.tx_type == "transfer",
            ReadTxProjection.from_account_sync_id.is_not(None),
        ).group_by(ReadTxProjection.from_account_sync_id)
    ).all()
    transfer_to = db.execute(
        select(
            ReadTxProjection.to_account_sync_id,
            func.count().label("cnt"),
            func.coalesce(func.sum(ReadTxProjection.amount), 0.0).label("amt"),
        ).where(
            ReadTxProjection.ledger_id.in_(ledger_internal_ids),
            ReadTxProjection.tx_type == "transfer",
            ReadTxProjection.to_account_sync_id.is_not(None),
        ).group_by(ReadTxProjection.to_account_sync_id)
    ).all()

    # 合并成 per-account 的 dict(跨 ledger,key 只是 sync_id)
    stats: dict[str, dict[str, float | int]] = {}
    for acc, cnt, inc, exp in main_stats:
        stats[acc] = {"count": int(cnt), "income": float(inc),
                      "expense": float(exp), "balance": float(inc) - float(exp)}
    for acc, cnt, amt in transfer_from:
        bucket = stats.setdefault(acc,
                                   {"count": 0, "income": 0.0, "expense": 0.0, "balance": 0.0})
        bucket["count"] = int(bucket["count"]) + int(cnt)
        bucket["balance"] = float(bucket["balance"]) - float(amt)
    for acc, cnt, amt in transfer_to:
        bucket = stats.setdefault(acc,
                                   {"count": 0, "income": 0.0, "expense": 0.0, "balance": 0.0})
        bucket["count"] = int(bucket["count"]) + int(cnt)
        bucket["balance"] = float(bucket["balance"]) + float(amt)

    # user-global 重构:account 是 per-user 表,直接按 target_user_id 拉。
    target_email = db.scalar(select(User.email).where(User.id == target_user_id))

    # 用户级 last_change_id:该用户最近的 user-scope SyncChange.change_id(account)。
    # 给前端做缓存失效 key 用,跨账本统一。
    account_last_change_id = int(db.scalar(
        select(func.coalesce(func.max(SyncChange.change_id), 0))
        .where(
            SyncChange.user_id == target_user_id,
            SyncChange.scope == "user",
            SyncChange.entity_type == "account",
        )
    ) or 0)

    account_query = select(UserAccountProjection).where(
        UserAccountProjection.user_id == target_user_id
    )
    if q:
        account_query = account_query.where(UserAccountProjection.name.ilike(f"%{q}%"))

    all_accounts: list[WorkspaceAccountOut] = []
    for acct in db.scalars(account_query).all():
        name = (acct.name or "").strip()
        if not name:
            continue
        sync_id = acct.sync_id
        init_bal = float(acct.initial_balance or 0.0)
        bucket = stats.get(sync_id)
        # 尾差修整(issue #165):上面 4 路 SQLite REAL SUM + float 合并会产生
        # 分以下尾差(如 -7.275957614183426e-12 / 368.03000000000003),输出前
        # 按账户币种精度舍入并归一负零。
        income_total = round_currency_amount(
            float(bucket.get("income", 0.0)) if bucket else 0.0, acct.currency)
        expense_total = round_currency_amount(
            float(bucket.get("expense", 0.0)) if bucket else 0.0, acct.currency)
        tx_count = int(bucket.get("count", 0)) if bucket else 0
        movement = float(bucket.get("balance", 0.0)) if bucket else 0.0
        all_accounts.append(
            WorkspaceAccountOut(
                id=sync_id,
                name=name,
                account_type=acct.account_type,
                currency=acct.currency,
                initial_balance=init_bal,
                last_change_id=account_last_change_id,
                ledger_id="",            # user-global 不挂账本
                ledger_name="",
                created_by_user_id=target_user_id,
                created_by_email=target_email,
                note=acct.note,
                credit_limit=acct.credit_limit,
                billing_day=acct.billing_day,
                payment_due_day=acct.payment_due_day,
                billing_day_rule=acct.billing_day_rule,
                bank_name=acct.bank_name,
                brand_icon=acct.brand_icon,
                card_last_four=acct.card_last_four,
                hidden=acct.hidden,
                exclude_from_total=acct.exclude_from_total,
                tx_count=tx_count,
                income_total=income_total,
                expense_total=expense_total,
                balance=round_currency_amount(init_bal + movement, acct.currency),
            )
        )

    # Sort by name, then paginate
    all_accounts.sort(key=lambda a: (a.name or "").lower())
    return all_accounts[offset : offset + limit]


@router.get("/workspace/categories", response_model=list[WorkspaceCategoryOut])
def list_workspace_categories(
    ledger_id: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
    limit: int = Query(default=500, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[WorkspaceCategoryOut]:
    is_admin = _is_admin(current_user)

    # --- 1. 从 snapshot 聚合分类（手机同步写入的数据，已排除软删账本 issue #31） ---
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin,
        ledger_id=ledger_id, user_id=user_id,
    )
    if not ledgers:
        return []

    # user-global 重构:category 是 per-user 表。target_user 跟 accounts 一致。
    target_user_id = user_id if (is_admin and user_id) else current_user.id
    target_email = db.scalar(select(User.email).where(User.id == target_user_id))

    # 用户级 last_change_id:该用户最近的 user-scope SyncChange(category)。
    cat_last_change_id = int(db.scalar(
        select(func.coalesce(func.max(SyncChange.change_id), 0))
        .where(
            SyncChange.user_id == target_user_id,
            SyncChange.scope == "user",
            SyncChange.entity_type == "category",
        )
    ) or 0)

    cat_query = select(UserCategoryProjection).where(
        UserCategoryProjection.user_id == target_user_id
    )
    if q:
        cat_query = cat_query.where(UserCategoryProjection.name.ilike(f"%{q}%"))

    # A split replaces the main category. A row counts once per referenced ID.
    # Do not mix a collaborator's same-name dictionary into the owner's totals.
    from collections import defaultdict
    tx_count_by_sync_id: dict[str, int] = defaultdict(int)
    owner_ledgers = [ledger.id for ledger in ledgers if ledger.user_id == target_user_id]
    if owner_ledgers:
        tx = ReadTxProjection
        has_splits = tx.financial_details["splits"].as_string().is_not(None)
        regular = select(tx.category_sync_id, func.count()).where(
            tx.ledger_id.in_(owner_ledgers), tx.category_sync_id.is_not(None), ~has_splits,
        ).group_by(tx.category_sync_id)
        for category_id, count in db.execute(regular):
            tx_count_by_sync_id[category_id] += int(count)
        allocations = select(tx.financial_details).where(tx.ledger_id.in_(owner_ledgers), has_splits)
        for details in db.scalars(allocations.execution_options(yield_per=500)):
            for category_id in {part["category_id"] for part in details["splits"]}:
                tx_count_by_sync_id[category_id] += 1

    all_categories: list[WorkspaceCategoryOut] = []
    for cat in db.scalars(cat_query).all():
        name = (cat.name or "").strip()
        if not name:
            continue
        kind = cat.kind or "expense"
        sync_id = cat.sync_id
        all_categories.append(
            WorkspaceCategoryOut(
                id=sync_id,
                name=name,
                kind=kind,
                level=int(cat.level or 1),
                sort_order=int(cat.sort_order or 0),
                icon=cat.icon,
                icon_type=cat.icon_type,
                custom_icon_path=cat.custom_icon_path,
                icon_cloud_file_id=cat.icon_cloud_file_id,
                icon_cloud_sha256=cat.icon_cloud_sha256,
                parent_name=cat.parent_name,
                parent_sync_id=cat.parent_sync_id,
                last_change_id=cat_last_change_id,
                ledger_id="",
                ledger_name="",
                created_by_user_id=target_user_id,
                created_by_email=target_email,
                tx_count=tx_count_by_sync_id.get(sync_id, 0) if sync_id else 0,
            )
        )

    # Sort by kind, sort_order, name, then paginate
    all_categories.sort(key=lambda c: (c.kind or "", c.sort_order or 0, (c.name or "").lower()))
    return all_categories[offset : offset + limit]


@router.get("/workspace/tags", response_model=list[WorkspaceTagOut])
def list_workspace_tags(
    ledger_id: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
    limit: int = Query(default=500, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[WorkspaceTagOut]:
    is_admin = _is_admin(current_user)

    # --- 1. 从 snapshot 聚合标签（手机同步写入的数据，已排除软删账本 issue #31） ---
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin,
        ledger_id=ledger_id, user_id=user_id,
    )

    all_tags: list[WorkspaceTagOut] = []
    # user-global 重构:tag 是 per-user。即便用户无 ledger,标签仍可存在(协议层
    # 允许);但 tx 聚合需要 ledger 才有意义,所以 stats 阶段空集即可。
    ledger_internal_ids = [l.id for l in ledgers]

    target_user_id = user_id if (is_admin and user_id) else current_user.id
    target_email = db.scalar(select(User.email).where(User.id == target_user_id))

    tag_last_change_id = int(db.scalar(
        select(func.coalesce(func.max(SyncChange.change_id), 0))
        .where(
            SyncChange.user_id == target_user_id,
            SyncChange.scope == "user",
            SyncChange.entity_type == "tag",
        )
    ) or 0)

    tag_query = select(UserTagProjection).where(
        UserTagProjection.user_id == target_user_id
    )
    if q:
        tag_query = tag_query.where(UserTagProjection.name.ilike(f"%{q}%"))

    for tag in db.scalars(tag_query).all():
        name = (tag.name or "").strip()
        if not name:
            continue
        all_tags.append(
            WorkspaceTagOut(
                id=tag.sync_id,
                name=name,
                color=tag.color,
                last_change_id=tag_last_change_id,
                ledger_id="",
                ledger_name="",
                created_by_user_id=target_user_id,
                created_by_email=target_email,
            )
        )

    # 按 tag 聚合全量 tx:用 projection 扫一次(SQL select + index scan),
    # Python 侧按 tag_sync_ids_json / tags_csv 做匹配。projection scan 比
    # 原来 N 次 snapshot parse 快几个量级。
    tag_id_to_stats: dict[str, dict[str, float]] = {
        e.id: {"count": 0.0, "expense": 0.0, "income": 0.0}
        for e in all_tags
        if e.id
    }
    tag_name_to_id: dict[str, str] = {
        (e.name or "").strip().lower(): e.id
        for e in all_tags
        if e.name and e.id
    }
    # 1) 优先通过 read_tx_tag 关系表在 SQL 层按 tag_sync_id GROUP BY 聚合,避免把无标签交易拉回 Python。
    from sqlalchemy import case as sa_case

    if ledger_internal_ids and tag_id_to_stats:
        native_amt = func.coalesce(ReadTxProjection.native_amount, ReadTxProjection.amount)
        grouped_tag_rows = db.execute(
            select(
                ReadTxTag.tag_sync_id,
                func.count(),
                func.coalesce(
                    func.sum(sa_case((ReadTxProjection.tx_type == "expense", native_amt), else_=0.0)),
                    0.0,
                ),
                func.coalesce(
                    func.sum(sa_case((ReadTxProjection.tx_type == "income", native_amt), else_=0.0)),
                    0.0,
                ),
            )
            .join(
                ReadTxProjection,
                and_(
                    ReadTxTag.ledger_id == ReadTxProjection.ledger_id,
                    ReadTxTag.tx_sync_id == ReadTxProjection.sync_id,
                ),
            )
            .where(
                ReadTxTag.ledger_id.in_(ledger_internal_ids),
                ReadTxProjection.exclude_from_stats == sa_false(),
            )
            .group_by(ReadTxTag.tag_sync_id)
        ).all()
        for tid, cnt, exp_sum, inc_sum in grouped_tag_rows:
            slot = tag_id_to_stats.get(tid)
            if slot is not None:
                slot["count"] += float(cnt or 0)
                slot["expense"] += float(exp_sum or 0.0)
                slot["income"] += float(inc_sum or 0.0)

        # 2) 仅对无 tag_sync_ids_json 的历史纯 CSV 标签行做小范围兼容补算。
        legacy_rows = db.execute(
            select(
                ReadTxProjection.tx_type,
                native_amt,
                ReadTxProjection.tags_csv,
            ).where(
                ReadTxProjection.ledger_id.in_(ledger_internal_ids),
                ReadTxProjection.exclude_from_stats == sa_false(),
                ReadTxProjection.tag_sync_ids_json.is_(None),
                ReadTxProjection.tags_csv.is_not(None),
                ReadTxProjection.tags_csv != "",
            )
        ).all()
        for tx_type_val, amount, tags_csv in legacy_rows:
            matched_ids: set[str] = set()
            for part in str(tags_csv).split(","):
                key = part.strip().lower()
                if key and key in tag_name_to_id:
                    matched_ids.add(tag_name_to_id[key])
            amt = float(amount or 0.0)
            for tid in matched_ids:
                slot = tag_id_to_stats[tid]
                slot["count"] += 1.0
                if tx_type_val == "expense":
                    slot["expense"] += amt
                elif tx_type_val == "income":
                    slot["income"] += amt
    for e in all_tags:
        if e.id and e.id in tag_id_to_stats:
            s = tag_id_to_stats[e.id]
            e.tx_count = int(s["count"])
            e.expense_total = float(s["expense"])
            e.income_total = float(s["income"])

    all_tags.sort(key=lambda t: (t.name or "").lower())
    return all_tags[offset : offset + limit]


@router.get("/workspace/ledger-counts", response_model=WorkspaceLedgerCountsOut)
def workspace_ledger_counts(
    ledger_id: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    request: Request = None,  # type: ignore[assignment]
    response: Response = None,  # type: ignore[assignment]
) -> WorkspaceLedgerCountsOut | Response:
    """账本级全量记账统计：对齐 mobile `getCountsForLedger` (SQL:
    `COUNT(*) + julianday(now) - julianday(MIN(happened_at))`)。不限时间范围。
    首页 Hero 用来展示"记账笔数 / 记账天数"，与 analytics 的 scope=year 脱钩。"""
    is_admin = _is_admin(current_user)
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin,
        ledger_id=ledger_id, user_id=user_id,
    )
    ledger_internal_ids = [l.id for l in ledgers]
    if not ledger_internal_ids:
        return WorkspaceLedgerCountsOut(
            tx_count=0, days_since_first_tx=0, distinct_days=0, first_tx_at=None,
        )

    now_utc = datetime.now(timezone.utc)
    today_utc = now_utc.date()
    ledger_versions = tuple(sorted(_latest_change_ids_by_ledger(db, ledger_internal_ids).items()))
    cache_key = ("ledger_counts", id(db.get_bind()), today_utc.isoformat(), ledger_versions)
    etag = _make_etag(cache_key)
    not_modified = _check_etag(request, response, etag)
    if not_modified is not None:
        return not_modified

    def _compute() -> WorkspaceLedgerCountsOut:
        # COUNT + MIN + COUNT(DISTINCT date) 一次 SQL 完事,不再把全历史时间戳拉回 Python。
        is_pg = db.get_bind().dialect.name == "postgresql"
        day_expr = (
            func.date(func.timezone("UTC", ReadTxProjection.happened_at))
            if is_pg
            else func.substr(ReadTxProjection.happened_at, 1, 10)
        )
        row = db.execute(
            select(
                func.count(),
                func.min(ReadTxProjection.happened_at),
                func.count(func.distinct(day_expr)),
            ).where(ReadTxProjection.ledger_id.in_(ledger_internal_ids))
        ).one()
        tx_count = int(row[0] or 0)
        first_at = _to_utc(row[1]) if row[1] else None
        distinct_days = int(row[2] or 0)

        days_since_first_tx = 0
        if first_at is not None:
            first_day = first_at.astimezone(timezone.utc).date()
            days_since_first_tx = (today_utc - first_day).days + 1

        return WorkspaceLedgerCountsOut(
            tx_count=tx_count,
            days_since_first_tx=days_since_first_tx,
            distinct_days=distinct_days,
            first_tx_at=first_at,
        )

    return read_result_cache.get_or_compute(cache_key, _compute)


@router.get("/workspace/analytics", response_model=WorkspaceAnalyticsOut)
def workspace_analytics(
    scope: AnalyticsScope = Query(default="month"),
    metric: AnalyticsMetric = Query(default="expense"),
    period: str | None = Query(default=None),
    ledger_id: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    tz_offset_minutes: int = Query(default=0, ge=-720, le=840),
    natural_month: bool = Query(default=False),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    request: Request = None,  # type: ignore[assignment]
    response: Response = None,  # type: ignore[assignment]
) -> WorkspaceAnalyticsOut | Response:
    is_admin = _is_admin(current_user)
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin,
        ledger_id=ledger_id, user_id=user_id,
    )
    # 单账本视图用该账本的自定义起始日;多账本聚合维持自然月(各账本周期可能
    # 不同无法对齐)。natural_month=true 强制自然月(日历网格等按公历的消费方,D6)。
    month_start_day = (
        1
        if natural_month
        else ((ledgers[0].month_start_day or 1) if len(ledgers) == 1 else 1)
    )
    start_at, end_at, normalized_period = _analytics_range(
        scope=scope, period=period, tz_offset_minutes=tz_offset_minutes,
        month_start_day=month_start_day,
    )
    ledger_internal_ids = [l.id for l in ledgers]
    if ledger_internal_ids:
        ledger_versions = tuple(sorted(_latest_change_ids_by_ledger(db, ledger_internal_ids).items()))
        owner_cat_versions = tuple(
            sorted((uid, _user_scope_change_id(db, uid)) for uid in {l.user_id for l in ledgers})
        )
        analytics_cache_key = (
            "workspace_analytics",
            id(db.get_bind()),
            scope,
            metric,
            normalized_period,
            tz_offset_minutes,
            natural_month,
            month_start_day,
            ledger_versions,
            owner_cat_versions,
        )
        etag = _make_etag(analytics_cache_key)
        not_modified = _check_etag(request, response, etag)
        if not_modified is not None:
            return not_modified
        cached = read_result_cache.get(analytics_cache_key)
        if cached is not None:
            return cached
    else:
        analytics_cache_key = None

    transaction_count = 0
    income_total = 0.0
    expense_total = 0.0
    series_map: dict[str, dict[str, float]] = {}
    # (owner, tx_type, group_key) -> aggregated L1 parent bucket with direct + sub_categories
    category_buckets: dict[tuple[str | None, str, str], dict[str, Any]] = {}
    # bucket → L1 category name → expense 总额。仅 scope=year anomaly 归因用,其它 scope
    # 也写入(开销可忽略),只在 endpoint 末尾按 scope 决定是否用。
    category_by_bucket: dict[str, dict[str, float]] = {}
    distinct_days_set: set[str] = set()
    recorded_days: set[str] = set()
    recorded_count = 0
    first_tx_at: datetime | None = None
    last_tx_at: datetime | None = None

    if ledger_internal_ids:
        ledger_owner_by_id = {l.id: l.user_id for l in ledgers}
        hierarchies = load_owner_hierarchies(db, set(ledger_owner_by_id.values()))

        from sqlalchemy import case

        details = ReadTxProjection.financial_details
        from ...services.reporting import reporting_columns
        reportable, native, has_fee, kind, net_amount = reporting_columns()
        base_by_ledger = {l.id: (l.currency or "CNY").upper() for l in ledgers}
        tx_query = select(
            reportable,
            details,
            native,
            ReadTxProjection.currency_code,
            ReadTxProjection.native_amount,
            ReadTxProjection.ledger_id,
            kind,
            net_amount,
            ReadTxProjection.happened_at,
            case((has_fee, None), else_=ReadTxProjection.category_sync_id),
            case((has_fee, "手续费"), else_=ReadTxProjection.category_name),
            case((has_fee, "expense"), else_=ReadTxProjection.category_kind),
        ).where(
            ReadTxProjection.ledger_id.in_(ledger_internal_ids),
        )
        if start_at is not None:
            tx_query = tx_query.where(ReadTxProjection.happened_at >= start_at)
        if end_at is not None:
            tx_query = tx_query.where(ReadTxProjection.happened_at < end_at)

        # 用本地时区折算的日期算"记账天数",跟 _bucket_key 同步;否则东半球用户在
        # 本地 0-8 点记的笔会被算到前一天的 distinct_days,跟日历视图不一致。
        from datetime import timedelta as _td

        for (
            included,
            tx_details,
            gross_amount,
            tx_currency,
            tx_native,
            tx_ledger_id,
            tx_type_val,
            amount,
            happened_at_raw,
            cat_sync_id,
            cat_name,
            cat_kind,
        ) in db.execute(tx_query).all():
            if happened_at_raw is None:
                continue
            happened_at = _to_utc(happened_at_raw)
            # 日历和首页统计实际流水。排除、纯还款和未折算仍计入使用天数。
            local_day = (happened_at + _td(minutes=tz_offset_minutes)).date().isoformat()
            recorded_days.add(local_day)
            recorded_count += 1
            if not included and not (scope == "month" and natural_month):
                continue
            bucket = _bucket_key(scope, happened_at, tz_offset_minutes, month_start_day)
            slot = series_map.setdefault(bucket, {
                "expense": 0.0, "income": 0.0, "tx_count": 0, "pending_conversion_count": 0,
            })
            slot["tx_count"] += 1
            if not included:
                continue
            if (tx_currency and tx_native is None
                    and tx_currency.upper() != base_by_ledger[tx_ledger_id]
                    and tx_type_val != "transfer"):
                slot["pending_conversion_count"] += 1
                continue
            amt = float(amount or 0.0)
            transaction_count += 1
            distinct_days_set.add(local_day)
            if first_tx_at is None or happened_at < first_tx_at:
                first_tx_at = happened_at
            if last_tx_at is None or happened_at > last_tx_at:
                last_tx_at = happened_at
            if tx_type_val == "income":
                income_total += amt
                slot["income"] += amt
            elif tx_type_val == "expense":
                expense_total += amt
                slot["expense"] += amt
            else:
                continue

            owner_id = ledger_owner_by_id.get(tx_ledger_id)
            hierarchy = hierarchies.get(owner_id) if owner_id else None
            parts = (tx_details or {}).get("splits") if tx_type_val == "expense" else None
            postings = [(cat_sync_id, cat_name, amt)]
            if parts:
                amounts = allocated_amounts(parts, amt, float(gross_amount), tx_details.get("refund_category_id"))
                postings = [
                    (part["category_id"], part["category_name"], value)
                    for part, value in zip(parts, amounts)
                ]
            counted = set()
            for cat_sync_id, cat_name, amt in postings:
                resolved_cat, resolved_parent = (
                    hierarchy.resolve_tx_category(
                        category_sync_id=cat_sync_id,
                        category_name=cat_name,
                        category_kind=cat_kind or tx_type_val,
                    )
                    if hierarchy is not None
                    else (None, None)
                )
                if resolved_parent is not None and resolved_cat is not None:
                    top_id: str | None = resolved_parent.sync_id
                    top_name = (resolved_parent.name or "").strip() or "Uncategorized"
                    is_child = True
                    child_id: str | None = resolved_cat.sync_id
                    child_name = (resolved_cat.name or "").strip() or "Uncategorized"
                elif resolved_cat is not None:
                    top_id = resolved_cat.sync_id
                    top_name = (resolved_cat.name or "").strip() or "Uncategorized"
                    is_child = False
                    child_id = None
                    child_name = ""
                else:
                    top_id = (cat_sync_id or "").strip() or None
                    top_name = (cat_name or "").strip() or "Uncategorized"
                    is_child = False
                    child_id = None
                    child_name = ""

                group_key = (owner_id, tx_type_val, top_id or f"name:{top_name}")
                cat_bucket = category_buckets.setdefault(
                    group_key,
                    {
                        "category_id": top_id,
                        "category_name": top_name,
                        "total": 0.0,
                        "tx_count": 0,
                        "direct_total": 0.0,
                        "direct_tx_count": 0,
                        "subs": {},
                    },
                )
                cat_bucket["total"] += amt
                if group_key not in counted:
                    cat_bucket["tx_count"] += 1
                    counted.add(group_key)
                if is_child:
                    sub_key = child_id or f"name:{child_name}"
                    sub_slot = cat_bucket["subs"].setdefault(
                        sub_key,
                        {
                            "category_id": child_id,
                            "category_name": child_name,
                            "total": 0.0,
                            "tx_count": 0,
                        },
                    )
                    sub_slot["total"] += amt
                    sub_slot["tx_count"] += 1
                else:
                    cat_bucket["direct_total"] += amt
                    cat_bucket["direct_tx_count"] += 1

                if tx_type_val == "expense":
                    # 同步累加 per-bucket 一级分类 → anomaly 归因输入
                    bucket_cat = category_by_bucket.setdefault(bucket, {})
                    bucket_cat[top_name] = bucket_cat.get(top_name, 0.0) + amt

    series = [
        WorkspaceAnalyticsSeriesItemOut(
            bucket=bucket,
            tx_count=int(slot["tx_count"]),
            pending_conversion_count=int(slot["pending_conversion_count"]),
            expense=slot["expense"],
            income=slot["income"],
            balance=slot["income"] - slot["expense"],
        )
        for bucket, slot in sorted(series_map.items(), key=lambda x: x[0])
    ]

    category_ranks: list[WorkspaceAnalyticsCategoryRankOut] = []
    if metric != "balance":
        metric_key = "income" if metric == "income" else "expense"
        for (_, bucket_kind, _), values in category_buckets.items():
            if bucket_kind != metric_key or float(values["total"]) <= 0:
                continue
            sub_ranks = [
                WorkspaceAnalyticsSubCategoryRankOut(
                    category_id=sub["category_id"],
                    category_name=sub["category_name"],
                    total=float(sub["total"]),
                    tx_count=int(sub["tx_count"]),
                )
                for sub in values["subs"].values()
                if float(sub["total"]) > 0
            ]
            sub_ranks.sort(key=lambda row: (-row.total, row.category_name))
            category_ranks.append(
                WorkspaceAnalyticsCategoryRankOut(
                    category_id=values["category_id"],
                    category_name=values["category_name"],
                    total=float(values["total"]),
                    tx_count=int(values["tx_count"]),
                    direct_total=float(values["direct_total"]),
                    direct_tx_count=int(values["direct_tx_count"]),
                    sub_categories=sub_ranks,
                )
            )
        category_ranks.sort(key=lambda row: (-row.total, row.category_name))

    # 异常月份归因 — 仅 scope=year 算(month/all 没意义,month 只 1 个 bucket,
    # all 跨年 baseline 抖动太大)。详见
    # .docs/dashboard-anomaly-budget/plan.md §2.1。
    anomaly_months: list[WorkspaceAnalyticsAnomalyMonthOut] = []
    if scope == "year":
        anomaly_months = _compute_anomaly_months(series, category_by_bucket)

    result = WorkspaceAnalyticsOut(
        summary=WorkspaceAnalyticsSummaryOut(
            transaction_count=transaction_count,
            recorded_days=len(recorded_days),
            recorded_count=recorded_count,
            income_total=income_total,
            expense_total=expense_total,
            balance=income_total - expense_total,
            distinct_days=len(distinct_days_set),
            first_tx_at=first_tx_at,
            last_tx_at=last_tx_at,
        ),
        series=series,
        category_ranks=category_ranks,
        anomaly_months=anomaly_months,
        range=WorkspaceAnalyticsRangeOut(
            scope=scope,
            metric=metric,
            period=normalized_period,
            start_at=start_at,
            end_at=end_at - timedelta(seconds=1) if end_at is not None else None,
        ),
    )
    if analytics_cache_key is not None:
        read_result_cache.set(analytics_cache_key, result)
    return result


# ---------------------------------------------------------------------------
# 异常月份归因(scope=year)
# ---------------------------------------------------------------------------

# 异常判定阈值。同时满足两条才算异常:
#   1. expense > baseline × 1.2 — 高于基线 20%+
#   2. expense - baseline > ¥200 — 绝对差避免低消费月的"高 N%"假阳性
# 详见 .docs/dashboard-anomaly-budget/plan.md §2.1。
_ANOMALY_DEVIATION_MULT = 1.2
_ANOMALY_DEVIATION_ABS = 200.0
# 最少 3 个已发生月份才算 baseline(中位数,1-2 个月样本太小不稳)
_ANOMALY_MIN_MONTHS = 3
# 每个异常月份最多归因到 top N 个分类(避免列表过长)
_ANOMALY_TOP_ATTRIBUTIONS = 2


def _compute_anomaly_months(
    series: list[WorkspaceAnalyticsSeriesItemOut],
    category_by_bucket: dict[str, dict[str, float]],
) -> list[WorkspaceAnalyticsAnomalyMonthOut]:
    """从年度 series + per-bucket category 数据算异常月份 + 归因。

    算法:
      1. baseline = median(已发生月份的 expense),已发生月份 < 3 时返回空
      2. 异常判定:expense > baseline × 1.2 AND expense - baseline > ¥200
      3. 归因:对该月每个 category,算 (该月 category 总额) - (其他月份该
         category 的中位数),取 diff 最大的 top 2 作主因
      4. category 在其他月份从来没出现过(median_others=0)→ 算"本月独有",
         multiplier 返回 None
    """
    # 已发生月份(expense > 0)— 没记账的月不算 baseline
    occurred = [s for s in series if s.expense > 0]
    if len(occurred) < _ANOMALY_MIN_MONTHS:
        return []

    baseline = _stats.median(s.expense for s in occurred)

    out: list[WorkspaceAnalyticsAnomalyMonthOut] = []
    other_buckets_cache: dict[str, list[str]] = {}

    def _others_for(bucket: str) -> list[str]:
        cached = other_buckets_cache.get(bucket)
        if cached is not None:
            return cached
        result = [o.bucket for o in occurred if o.bucket != bucket]
        other_buckets_cache[bucket] = result
        return result

    for s in occurred:
        if s.expense <= baseline * _ANOMALY_DEVIATION_MULT:
            continue
        if s.expense - baseline <= _ANOMALY_DEVIATION_ABS:
            continue

        # 归因:每个 category 算 diff
        attributions_raw: list[
            tuple[float, WorkspaceAnalyticsAnomalyAttributionOut]
        ] = []
        this_month_cats = category_by_bucket.get(s.bucket, {})
        other_bucket_keys = _others_for(s.bucket)
        for cat_name, cat_amount in this_month_cats.items():
            others = [
                category_by_bucket.get(b, {}).get(cat_name, 0.0)
                for b in other_bucket_keys
            ]
            median_others = _stats.median(others) if others else 0.0
            diff = cat_amount - median_others
            if diff <= 0:
                # 该 category 不算异常因素(本月没比平时多)
                continue
            multiplier = (
                cat_amount / median_others if median_others > 0 else None
            )
            attributions_raw.append((
                diff,
                WorkspaceAnalyticsAnomalyAttributionOut(
                    category_name=cat_name,
                    amount=cat_amount,
                    median_others=median_others,
                    multiplier=multiplier,
                ),
            ))
        attributions_raw.sort(key=lambda x: -x[0])
        top_attributions = [a for _, a in attributions_raw[:_ANOMALY_TOP_ATTRIBUTIONS]]

        deviation_pct = (
            (s.expense - baseline) / baseline if baseline > 0 else 0.0
        )
        out.append(WorkspaceAnalyticsAnomalyMonthOut(
            bucket=s.bucket,
            expense=s.expense,
            baseline=baseline,
            deviation_pct=deviation_pct,
            top_attributions=top_attributions,
        ))

    # 按超出 baseline 的绝对值降序(最异常的排前面)
    out.sort(key=lambda a: -(a.expense - a.baseline))
    return out


# ---------------------------------------------------------------------------
# 净值历史端点
# ---------------------------------------------------------------------------

@router.get("/workspace/net-worth-history", response_model=NetWorthHistoryOut)
def workspace_net_worth_history(
    ledger_id: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    tz_offset_minutes: int = Query(default=0, ge=-720, le=840),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> NetWorthHistoryOut:
    is_admin = _is_admin(current_user)
    target_user_id = user_id if (is_admin and user_id) else current_user.id
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin,
        ledger_id=ledger_id, user_id=user_id,
    )
    if not ledger_id:
        ledgers = [lg for lg in ledgers if lg.user_id == target_user_id]
    ledger_internal_ids = [l.id for l in ledgers]
    if not ledger_internal_ids:
        return NetWorthHistoryOut(series=[], multi_currency=False)

    accts = db.execute(
        select(
            UserAccountProjection.sync_id,
            UserAccountProjection.account_type,
            UserAccountProjection.currency,
            UserAccountProjection.initial_balance,
        ).where(
            UserAccountProjection.user_id == target_user_id,
            # 不计入总资产(BeeCount #651)的账户整条排除,其流水也因不在 bal 中被跳过。
            UserAccountProjection.exclude_from_total.is_(False),
        )
    ).all()
    init_by_acc = {a.sync_id: float(a.initial_balance or 0.0) for a in accts}
    is_liab = {a.sync_id: (a.account_type in ("credit_card", "loan")) for a in accts}
    acc_currency = {a.sync_id: (a.currency or "CNY").strip().upper() or "CNY" for a in accts}
    currencies = {(a.currency or "CNY").strip().upper() or "CNY" for a in accts if a.sync_id in init_by_acc}
    multi_currency = len(currencies) > 1

    # 主币种(base):用户设的 primary_currency;没设则单币种用唯一币种、多币种留空
    # (留空时下方 rates_to_base 为空 → 全部账户剔除 → series 为空,由前端引导设主币种)。
    base = (
        db.execute(
            select(UserProfile.primary_currency).where(
                UserProfile.user_id == target_user_id
            )
        ).scalar()
        or ""
    ).strip().upper()
    if not base and len(currencies) == 1:
        # 没设主币种且单币种:回退到该唯一币种(折算率 1)。多币种未设主币种则 base
        # 为空 → rates_to_base 为空 → series 各点折算后为 0,前端据 needsBase 出引导卡。
        base = next(iter(currencies))

    # 各币种 → base 汇率,净值序列折算到主币种(与净资产卡同口径):base 自身 1.0;
    # 自动缓存 payload 是「1 base = x quote」取倒数;手动 override「1 quote = rate base」
    # 覆盖自动。缺汇率的币种在 _net 内整条剔除,绝不按 1.0 裸加。
    rates_to_base: dict[str, float] = {}
    if base:
        rates_to_base[base] = 1.0
        cache_payload = db.execute(
            select(ExchangeRateCache.payload_json).where(
                ExchangeRateCache.base_currency == base
            )
        ).scalar()
        if isinstance(cache_payload, dict):
            for q, x in cache_payload.items():
                try:
                    xf = float(x)
                except (TypeError, ValueError):
                    continue
                if xf > 0:
                    rates_to_base[q.upper()] = 1.0 / xf
        for ov in db.execute(
            select(
                UserExchangeRateProjection.quote_currency,
                UserExchangeRateProjection.rate,
            ).where(
                UserExchangeRateProjection.user_id == target_user_id,
                UserExchangeRateProjection.base_currency == base,
            )
        ).all():
            try:
                r = float(ov.rate)
            except (TypeError, ValueError):
                continue
            if r > 0:
                rates_to_base[ov.quote_currency.upper()] = r

    # 在 SQL 层按 (year_month, account_sync_id) 聚合每月净变动额,避免拉取全历史数万笔明细进 Python。
    from sqlalchemy import case as sa_case

    is_pg = db.get_bind().dialect.name == "postgresql"
    if is_pg:
        ym_expr = func.to_char(
            ReadTxProjection.happened_at + sa_text(f"INTERVAL '{int(tz_offset_minutes)} minutes'"),
            "YYYY-MM",
        )
    else:
        sign = "+" if tz_offset_minutes >= 0 else ""
        ym_expr = func.strftime(
            "%Y-%m",
            func.datetime(ReadTxProjection.happened_at, f"{sign}{int(tz_offset_minutes)} minutes"),
        )

    monthly_deltas: dict[str, dict[str, float]] = {}

    def _add_delta(ym: str | None, acc_id: str | None, delta: float) -> None:
        if not ym or not acc_id or acc_id not in init_by_acc:
            return
        bucket_map = monthly_deltas.setdefault(ym, {})
        bucket_map[acc_id] = bucket_map.get(acc_id, 0.0) + delta

    # 1) income / expense 月度净变动
    main_monthly = db.execute(
        select(
            ym_expr.label("ym"),
            ReadTxProjection.account_sync_id,
            func.coalesce(
                func.sum(
                    sa_case(
                        (ReadTxProjection.tx_type == "income", ReadTxProjection.amount),
                        (ReadTxProjection.tx_type == "expense", -ReadTxProjection.amount),
                        else_=0.0,
                    )
                ),
                0.0,
            ),
        )
        .where(
            ReadTxProjection.ledger_id.in_(ledger_internal_ids),
            ReadTxProjection.happened_at.is_not(None),
            ReadTxProjection.tx_type.in_(("income", "expense")),
            ReadTxProjection.account_sync_id.is_not(None),
        )
        .group_by(ym_expr, ReadTxProjection.account_sync_id)
    ).all()
    for ym, acc_id, delta in main_monthly:
        _add_delta(ym, acc_id, float(delta or 0.0))

    # 2) transfer 转出账户(含手续费)月度扣减
    from_acc_expr = func.coalesce(ReadTxProjection.from_account_sync_id, ReadTxProjection.account_sync_id)
    transfer_out_monthly = db.execute(
        select(
            ym_expr.label("ym"),
            from_acc_expr.label("acc_id"),
            func.coalesce(
                func.sum(transfer_debit_column(ReadTxProjection.amount, ReadTxProjection.financial_details)),
                0.0,
            ),
        )
        .where(
            ReadTxProjection.ledger_id.in_(ledger_internal_ids),
            ReadTxProjection.happened_at.is_not(None),
            ReadTxProjection.tx_type == "transfer",
            from_acc_expr.is_not(None),
        )
        .group_by(ym_expr, from_acc_expr)
    ).all()
    for ym, acc_id, debit in transfer_out_monthly:
        _add_delta(ym, acc_id, -float(debit or 0.0))

    # 3) transfer 转入账户月度增加
    transfer_in_monthly = db.execute(
        select(
            ym_expr.label("ym"),
            ReadTxProjection.to_account_sync_id,
            func.coalesce(func.sum(ReadTxProjection.amount), 0.0),
        )
        .where(
            ReadTxProjection.ledger_id.in_(ledger_internal_ids),
            ReadTxProjection.happened_at.is_not(None),
            ReadTxProjection.tx_type == "transfer",
            ReadTxProjection.to_account_sync_id.is_not(None),
        )
        .group_by(ym_expr, ReadTxProjection.to_account_sync_id)
    ).all()
    for ym, acc_id, credit in transfer_in_monthly:
        _add_delta(ym, acc_id, float(credit or 0.0))

    # 把存在交易(即便未命中资产账户)的起止月也纳入序列,与原逻辑保持一致。
    first_tx_ym_row = db.execute(
        select(func.min(ym_expr), func.max(ym_expr)).where(
            ReadTxProjection.ledger_id.in_(ledger_internal_ids),
            ReadTxProjection.happened_at.is_not(None),
        )
    ).one()
    min_ym, max_ym = first_tx_ym_row[0], first_tx_ym_row[1]
    if min_ym:
        monthly_deltas.setdefault(min_ym, {})
    if max_ym:
        monthly_deltas.setdefault(max_ym, {})

    bal = dict(init_by_acc)

    def _net():
        # 折算到主币种:各账户余额 × 该币种汇率;缺汇率(或无 base)的账户整条剔除,
        # 与净资产卡同口径,绝不按 1.0 裸加。
        assets = 0.0
        liab = 0.0
        for k, v in bal.items():
            rate = rates_to_base.get(acc_currency.get(k, base))
            if rate is None:
                continue
            vb = v * rate
            # 负债类账户(credit_card / loan)余额 <= 0 计入负债,溢缴/超额还本致余额 > 0
            # 时按正资产计入,不冲抵其他负债账户欠款(与 MCP capability_tools / asset_history 同口径)。
            if is_liab.get(k, False) and vb <= 0:
                liab += vb
            else:
                assets += vb
        return assets, liab

    series: list[NetWorthHistorySeriesItemOut] = []
    for ym in sorted(monthly_deltas.keys()):
        for acc_id, delta in monthly_deltas[ym].items():
            bal[acc_id] += delta
        a, l = _net()
        series.append(NetWorthHistorySeriesItemOut(
            bucket=ym, net_worth=a + l, assets=a, liabilities=l,
        ))
    if not series and init_by_acc:
        a, l = _net()
        series.append(NetWorthHistorySeriesItemOut(
            bucket=datetime.now(timezone.utc).strftime("%Y-%m"),
            net_worth=a + l, assets=a, liabilities=l,
        ))

    # 补齐稀疏 series 为连续月序列:缺月沿用上月末值(净值存量,无交易即持平)。
    if series:
        sparse = {s.bucket: s for s in series}

        def _month_range(start_ym: str, end_ym: str):
            sy, sm = (int(x) for x in start_ym.split("-"))
            ey, em = (int(x) for x in end_ym.split("-"))
            y, m = sy, sm
            while (y, m) <= (ey, em):
                yield f"{y:04d}-{m:02d}"
                m += 1
                if m > 12:
                    m, y = 1, y + 1

        first_ym = series[0].bucket
        now_ym = (datetime.now(timezone.utc) + timedelta(minutes=tz_offset_minutes)).strftime("%Y-%m")
        end_ym = max(series[-1].bucket, now_ym)
        filled: list[NetWorthHistorySeriesItemOut] = []
        prev: NetWorthHistorySeriesItemOut | None = None
        for ym in _month_range(first_ym, end_ym):
            if ym in sparse:
                prev = sparse[ym]
                filled.append(prev)
            elif prev is not None:
                filled.append(NetWorthHistorySeriesItemOut(
                    bucket=ym, net_worth=prev.net_worth,
                    assets=prev.assets, liabilities=prev.liabilities))
        series = filled

    return NetWorthHistoryOut(series=series, multi_currency=multi_currency)


@router.get("/workspace/overview", response_model=WorkspaceOverviewOut)
def workspace_overview(
    request: Request,
    response: Response,
    ledger_id: str | None = Query(default=None),
    period: str | None = Query(default=None),
    tz_offset_minutes: int = Query(default=0, ge=-720, le=840),
    time_zone: str | None = Query(default=None, max_length=100),
    include_recurring: bool = Query(default=False),
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WorkspaceOverviewOut | Response:
    """首页聚合读端点:将 /app/overview 的 11 个并发读请求合并为 1 次 HTTP 调用，
    并按 latest_change_id + UTC 日期输出强一致 ETag / 304 与进程内 LRU 缓存。"""
    from .ledgers import list_budgets, list_budgets_usage

    is_admin = _is_admin(current_user)
    ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin, ledger_id=ledger_id,
    )
    ledger_internal_ids = [l.id for l in ledgers]
    user_ledgers = _visible_workspace_ledgers(
        db, current_user=current_user, is_admin=is_admin, ledger_id=None,
    )
    personal_ledger_ids = [lg.id for lg in user_ledgers if lg.user_id == current_user.id]
    all_version_ids = sorted(set(ledger_internal_ids) | set(personal_ledger_ids))
    ledger_versions = tuple(sorted(_latest_change_ids_by_ledger(db, all_version_ids).items()))
    owner_uids = sorted({current_user.id, *(l.user_id for l in ledgers)})
    user_versions = tuple((uid, _user_scope_change_id(db, uid)) for uid in owner_uids)
    today_utc = datetime.now(timezone.utc).date().isoformat()
    cache_key = (
        "workspace_overview",
        id(db.get_bind()),
        current_user.id,
        ledger_id or "",
        period or "",
        tz_offset_minutes,
        time_zone or "",
        include_recurring,
        today_utc,
        ledger_versions,
        user_versions,
    )
    etag = _make_etag(cache_key)
    not_modified = _check_etag(request, response, etag)
    if not_modified is not None:
        return not_modified

    def _compute() -> WorkspaceOverviewOut:
        year_expense = workspace_analytics(
            request=None, response=None,  # type: ignore[arg-type]
            scope="year", metric="expense", period=None,
            ledger_id=ledger_id, user_id=None,
            tz_offset_minutes=tz_offset_minutes, natural_month=False,
            _scopes=_scopes, current_user=current_user, db=db,
        )
        year_income = workspace_analytics(
            request=None, response=None,  # type: ignore[arg-type]
            scope="year", metric="income", period=None,
            ledger_id=ledger_id, user_id=None,
            tz_offset_minutes=tz_offset_minutes, natural_month=False,
            _scopes=_scopes, current_user=current_user, db=db,
        )
        month_expense = workspace_analytics(
            request=None, response=None,  # type: ignore[arg-type]
            scope="month", metric="expense", period=period,
            ledger_id=ledger_id, user_id=None,
            tz_offset_minutes=tz_offset_minutes, natural_month=False,
            _scopes=_scopes, current_user=current_user, db=db,
        )
        all_expense = workspace_analytics(
            request=None, response=None,  # type: ignore[arg-type]
            scope="all", metric="expense", period=None,
            ledger_id=ledger_id, user_id=None,
            tz_offset_minutes=tz_offset_minutes, natural_month=False,
            _scopes=_scopes, current_user=current_user, db=db,
        )
        counts = workspace_ledger_counts(
            request=None, response=None,  # type: ignore[arg-type]
            ledger_id=ledger_id, user_id=None,
            _scopes=_scopes, current_user=current_user, db=db,
        )

        merged_accounts: list[WorkspaceAccountOut] = []
        tags: list[WorkspaceTagOut] = []
        categories: list[WorkspaceCategoryOut] = []
        budgets: list[ReadBudgetOut] = []
        budget_usage: ReadBudgetUsageOut | None = None

        if ledger_id and ledgers:
            ledger_accounts = list_workspace_accounts(
                ledger_id=ledger_id, user_id=None, q=None, limit=500, offset=0,
                _scopes=_scopes, current_user=current_user, db=db,
            )
            global_accounts = list_workspace_accounts(
                ledger_id=None, user_id=None, q=None, limit=500, offset=0,
                _scopes=_scopes, current_user=current_user, db=db,
            )
            global_by_id = {a.id: a for a in global_accounts}
            for row in ledger_accounts:
                full = global_by_id.get(row.id)
                if full is not None:
                    merged_accounts.append(
                        row.model_copy(update={"balance": full.balance, "currency": full.currency})
                    )
            tags = list_workspace_tags(
                ledger_id=ledger_id, user_id=None, q=None, limit=500, offset=0,
                _scopes=_scopes, current_user=current_user, db=db,
            )
            target_ledger = ledgers[0]
            if target_ledger.user_id == current_user.id:
                categories = list_workspace_categories(
                    ledger_id=ledger_id, user_id=None, q=None, limit=500, offset=0,
                    _scopes=_scopes, current_user=current_user, db=db,
                )
            else:
                # 共享账本:直接返回 Owner 的分类视图,免去前端再额外请求 shared-resources。
                owner_cats = db.scalars(
                    select(UserCategoryProjection)
                    .where(UserCategoryProjection.user_id == target_ledger.user_id)
                    .order_by(UserCategoryProjection.sort_order.asc(), UserCategoryProjection.name.asc())
                ).all()
                categories = [
                    WorkspaceCategoryOut(
                        id=c.sync_id,
                        name=(c.name or "").strip() or c.sync_id,
                        kind=c.kind,
                        level=c.level,
                        sort_order=c.sort_order,
                        icon=c.icon,
                        icon_type=c.icon_type,
                        custom_icon_path=c.custom_icon_path,
                        icon_cloud_file_id=c.icon_cloud_file_id,
                        icon_cloud_sha256=c.icon_cloud_sha256,
                        parent_name=c.parent_name,
                        parent_sync_id=c.parent_sync_id,
                        last_change_id=c.source_change_id or 0,
                        ledger_id=target_ledger.external_id,
                        ledger_name="",
                    )
                    for c in owner_cats
                ]
            budgets = list_budgets(
                ledger_external_id=ledger_id,
                _scopes=_scopes, current_user=current_user, db=db,
            )
            budget_usage = list_budgets_usage(
                ledger_external_id=ledger_id,
                include_recurring=include_recurring,
                tz_offset_minutes=tz_offset_minutes,
                time_zone=time_zone,
                _scopes=_scopes, current_user=current_user, db=db,
            )

        return WorkspaceOverviewOut(
            year_expense=cast("WorkspaceAnalyticsOut", year_expense),
            year_income=cast("WorkspaceAnalyticsOut", year_income),
            month_expense=cast("WorkspaceAnalyticsOut", month_expense),
            all_expense=cast("WorkspaceAnalyticsOut", all_expense),
            ledger_counts=cast("WorkspaceLedgerCountsOut", counts),
            accounts=merged_accounts,
            tags=tags,
            categories=categories,
            budgets=budgets,
            budget_usage=budget_usage,
        )

    return read_result_cache.get_or_compute(cache_key, _compute)
