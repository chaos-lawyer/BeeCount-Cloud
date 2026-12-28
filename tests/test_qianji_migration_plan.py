import json

import pytest

from src.services.financial_amounts import Settlement, expense_paid, transfer_amounts
from src.services.import_data.qianji import (
    plan_qianji_ledger,
    read_remaining_export,
    read_review_export,
    summarize_qianji_plan,
)


def qianji_record(key, kind, money, **overrides):
    return {
        "key": key,
        "type": kind,
        "money": money,
        "currency": "CNY",
        "date": "2026-03-01 12:00:00",
        "asset": 1,
        **overrides,
    }


def raw_export(records):
    return json.dumps(records).encode("utf-8")


def review_file(ledger, records):
    return {
        ledger: {
            "此轮暂缓笔数": len(records),
            "暂缓交易": [{"钱迹原始记录": row} for row in records],
        },
    }


def test_transfer_amounts_preserve_fee_and_coupon():
    assert expense_paid(10000, 100) == 9900
    fee = transfer_amounts(100000, fee=100)
    assert (fee.debit, fee.credit, fee.fee) == (100100, 100000, 100)
    coupon = transfer_amounts(100000, discount=400)
    assert (coupon.debit, coupon.credit, coupon.discount) == (99600, 100000, 400)
    with pytest.raises(ValueError):
        expense_paid(100, 101)


def test_review_and_original_export_produce_same_plan_and_preserve_source():
    original = qianji_record("original", "Reimburse", 100, coupon=5)
    refund = qianji_record(
        "refund",
        "Refund",
        30,
        asset=2,
        sourceid="original",
        date="2026-04-01 12:00:00",
    )
    receipt = qianji_record(
        "receipt",
        "Reimburse record",
        90,
        asset=3,
        sourceid="original",
        date="2026-05-01 12:00:00",
    )
    zero = qianji_record(
        "zero",
        "Reimburse record",
        0,
        sourceid="original",
        date="2026-06-01 12:00:00",
    )
    remaining = [receipt, zero, original, refund]
    already_imported = qianji_record("first-pass", "Spend", 10)

    from_review = read_review_export(raw_export(review_file("账本", remaining)))["账本"]
    from_original = read_remaining_export(raw_export([already_imported, *remaining]))
    assert from_review == from_original
    plan = {entry.source.key: entry for entry in plan_qianji_ledger(from_review)}
    assert plan["original"].debit == 9500
    assert plan["original"].source.raw == original
    assert plan["refund"].settlement == Settlement(3000, 0, 6500)
    assert plan["refund"].credit_account == 2
    assert plan["receipt"].settlement == Settlement(6500, 2500, 0)
    assert plan["receipt"].credit == 9000
    assert plan["zero"].disposition == "history"
    assert plan["zero"].settlement == Settlement(0, 0, 0)
    assert summarize_qianji_plan(list(plan.values()))["excess_adjustment_groups"] == 1


def test_missing_target_or_origin_is_preserved_without_auto_linking():
    rows = [
        qianji_record("repayment", "Repayment", 1000, **{"from": 4, "coupon": 4}),
        qianji_record("refund", "Refund", 10, sourceid="in-another-ledger"),
        qianji_record("loan", "Lent Out", 25, asset=7, **{"from": 1}),
        qianji_record("fee", "Transfer", 1001, **{"from": 4, "target": 5, "fee": 1}),
    ]
    records = read_remaining_export(raw_export(rows))
    plan = {entry.source.key: entry for entry in plan_qianji_ledger(records)}
    repayment = plan["repayment"]
    assert repayment.disposition == "clearing"
    assert (repayment.debit_account, repayment.credit_account) == (4, None)
    assert (repayment.debit, repayment.credit) == (99600, 100000)
    assert plan["refund"].disposition == "ready"
    assert plan["refund"].settlement is None
    assert plan["loan"].credit_account == 7
    assert plan["fee"].debit == 100100
    assert plan["fee"].credit == 100000
    assert summarize_qianji_plan(list(plan.values()))["unlinked_adjustments"] == 1


def test_duplicate_ids_and_subcent_amounts_fail_explicitly():
    row = qianji_record("duplicate", "Spend", 10)
    with pytest.raises(ValueError, match="duplicate source ID"):
        read_remaining_export(raw_export([row, row]))
    with pytest.raises(ValueError, match="exact to cents"):
        read_remaining_export(raw_export([qianji_record("subcent", "Spend", 0.001)]))
