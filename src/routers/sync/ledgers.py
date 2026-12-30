"""GET /sync/ledgers —— 列出 caller 可访问的账本元信息。

每条返回 ledger_id / path / updated_at / size(粗略估算,按 tx 数量乘
固定系数)。mobile 启动时用来做账本差异比对。
"""
from __future__ import annotations

from ...ledger_access import membership_query
from ...ledger_lifecycle import visible_ledger
from ._shared import (
    SCOPE_APP_WRITE,
    SCOPE_WEB_READ,
    Any,
    Depends,
    Ledger,
    ReadTxProjection,
    Session,
    SyncChange,
    SyncLedgerOut,
    User,
    cast,
    func,
    get_current_user,
    get_db,
    require_any_scopes,
    router,
    select,
)


@router.get("/ledgers", response_model=list[SyncLedgerOut])
def list_ledgers(
    _scopes: set[str] = Depends(require_any_scopes(SCOPE_APP_WRITE, SCOPE_WEB_READ)),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[SyncLedgerOut]:
    """方案 B 后:用户可见账本元数据。size 估算从 tx 行数外推(不再 byte 精确)。"""
    # One round trip. Use (ledger_id, change_id) to read just the newest event
    # for each visible book, without grouping the entire transaction history.
    updated = (
        select(SyncChange.updated_at)
        .where(SyncChange.ledger_id == Ledger.id)
        .order_by(SyncChange.change_id.desc())
        .limit(1)
        .correlate(Ledger)
        .scalar_subquery()
    )
    count = (
        select(func.count())
        .select_from(ReadTxProjection)
        .where(ReadTxProjection.ledger_id == Ledger.id)
        .correlate(Ledger)
        .scalar_subquery()
    )
    query = membership_query(current_user.id).where(visible_ledger()).add_columns(updated, count)
    return [
        SyncLedgerOut(
            ledger_id=ledger.external_id,
            path=ledger.external_id,
            updated_at=latest or ledger.created_at,
            size=512 + tx_count * 300,
            metadata={"source": "lazy_rebuild"},
            role=cast(Any, role),
            category_preferences=ledger.category_preferences,
        )
        for ledger, role, latest, tx_count in db.execute(query)
    ]
