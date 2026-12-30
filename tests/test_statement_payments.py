"""Exercise private payment statements through REST, MCP and the transaction sync stream."""

import base64
from email.message import EmailMessage
from io import BytesIO

import pytest
import pyzipper
from openpyxl import Workbook
from sqlalchemy import select
from test_mcp_statements import call as call
from test_statement_reconciliation import (
    CREATE,
    IGNORE,
    ROOT,
    _auth,
    _bound,
    _commit,
    _draft,
    _error,
    _mobile_tx,
    _ok,
    _preview,
    _pull,
)
from test_statement_reconciliation import api as api

from src.models import StatementLine, UserCategoryProjection
from src.security import SCOPE_APP_WRITE

ALIPAY = (
    "支付宝交易明细列表\n"
    "交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额(元),收/付款方式,交易状态,交易订单号,商家订单号,备注\n"
    "2031-01-02 08:05:42,餐饮,水果铺,/,苹果,支出,12.34,光大银行(0033),交易成功,order-a,merchant-b,早餐\n"
)
HEADER = "日期时间,收支,金额,交易对方,商品说明,支付方式,备注,订单号\n"
INCOME = "2031-01-02 22:15:09,收入,120.02,书店,稿费,余额,原备注,payment-x\n"
EXPENSE = "2031-01-02 09:05:01,支出,4.00,车站,车票,余额,车票,payment-y\n"


def _file(c, text=ALIPAY):
    return _ok(c.post(ROOT + "/uploads", files={"file": ("test.csv", text.encode())}))


def _bind(c, summary, bindings=None):
    path = ROOT + "/statements/" + summary["id"]
    body = {
        "version": summary["version"],
        "ledger_id": "mine",
        "bindings": bindings or {"光大银行(0033)": "card"},
    }
    return path, _ok(c.put(path + "/bindings", json=body))


def _save(c, path, s, draft):
    return _draft(c, path, s["version"], {s["lines"][0]["id"]: draft})


def _confirm(c, path, s, draft, key):
    plan, body = _preview(c, path, _save(c, path, s, draft))
    result = _ok(_commit(c, path, body, key))
    assert _ok(_commit(c, path, body, key)) == result
    return plan, result


def test_wallet_matches_by_china_day_not_time_and_keeps_ledger_identity(api):
    c, _, _ = api
    _mobile_tx(c, "previous", 1, 12.34, "水果铺", utc_time="15:59:59")
    _mobile_tx(c, "same", 1, 12.34, "水果铺", utc_time="16:00:00")
    _mobile_tx(c, "next", 2, 12.34, "水果铺", utc_time="16:00:00")
    before = _pull(c)
    path, detail = _bind(c, _file(c, ALIPAY.replace("08:05:42", "23:59:59")))
    (line,) = detail["lines"]
    assert line["time"] == "23:59:59" and line["match"] == "exact"
    (tx,) = line["candidates"]
    assert (tx["id"], tx["date"], tx["time"]) == ("same", "2031-01-02", "00:00")
    # Explicit search can still find other dates for manual corrections.
    manual = _ok(c.post(path + "/transactions/search", json={"q": "水果铺"}))
    assert {row["id"] for row in manual} == {"previous", "same", "next"}
    link = {"action": "link", "tx_id": tx["id"], "revision": tx["revision"]}
    _confirm(c, path, detail, link, "same-day")
    assert _ok(c.get(path))["lines"][0]["result"]["tx_id"] == "same"
    assert _pull(c) == before


@pytest.mark.parametrize(
    "clock,expected",
    [
        (" 08:05:42", ["z-near", "a-far", "b-other-merchant"]),
        ("", ["a-far", "z-near", "b-other-merchant"]),
    ],
)
def test_wallet_time_only_breaks_equal_amount_and_merchant_ties(api, clock, expected):
    c, _, _ = api
    _mobile_tx(c, "a-far", 2, 12.34, "水果铺", utc_time="00:05:20")
    _mobile_tx(c, "z-near", 2, 12.34, "水果铺", utc_time="00:05:43")
    _mobile_tx(c, "b-other-merchant", 2, 12.34, "车票", utc_time="00:05:42")
    before = _pull(c)
    _, detail = _bind(c, _file(c, ALIPAY.replace(" 08:05:42", clock)))
    (line,) = detail["lines"]
    assert line["match"] == "multiple" and line["result"] is None
    assert [item["id"] for item in line["candidates"]] == expected
    assert _pull(c) == before


def test_other_channel_on_next_day_does_not_reuse_a_confirmed_purchase(api):
    c, _, _ = api
    _confirm(c, *_bound(c), CREATE, "bank")
    path, wallet = _bind(c, _file(c, ALIPAY.replace("2031-01-02", "2031-01-03")))
    assert wallet["lines"][0]["candidates"] == []
    _confirm(c, path, wallet, CREATE, "next")
    assert len({row["entity_sync_id"] for row in _pull(c)}) == 2


def test_same_day_wallet_lines_with_distinct_orders_cannot_share_a_ledger_entry(api):
    c, _, _ = api
    _mobile_tx(c, "only", 2, 12.34, "水果铺")
    second = ALIPAY.splitlines()[-1].replace("08:05:42", "23:59:59").replace("order-a", "order-b")
    path, detail = _bind(c, _file(c, ALIPAY + second + "\n"))
    first, later = detail["lines"]
    assert first["match"] == later["match"] == "multiple"
    (tx,) = first["candidates"]
    link = {"action": "link", "tx_id": tx["id"], "revision": tx["revision"]}
    both = _draft(c, path, detail["version"], {first["id"]: link, later["id"]: link})
    _error(c.post(path + "/preview", json=both), 409, "ALREADY_LINKED")


def test_existing_platform_order_remains_claimed_if_export_changes_its_date(api):
    c, _, _ = api
    _confirm(c, *_bind(c, _file(c)), CREATE, "original")
    path, detail = _bind(c, _file(c, ALIPAY.replace("2031-01-02", "2031-01-03")))
    (line,) = detail["lines"]
    assert line["duplicate_order"] and not line["candidates"]
    _error(c.post(path + "/preview", json=_save(c, path, detail, CREATE)), 409, "ALREADY_LINKED")
    assert len(_pull(c)) == 1


@pytest.mark.parametrize("bank_first", [True, False])
def test_link_card_charge_across_sources_in_either_order(api, bank_first):
    c, _, _ = api
    bank = _bound(c)
    wallet = _bind(c, _file(c))
    assert wallet[1]["bank_code"] == "alipay"
    first, second = (bank, wallet) if bank_first else (wallet, bank)
    _confirm(c, *first, CREATE, "first")
    path = second[0]
    s = _ok(c.get(path))
    line = s["lines"][0]
    assert line["match"] == "different"
    (tx,) = line["candidates"]
    assert tx["reason"] == "reconciled" and not tx["editable"]
    link = {"action": "link", "tx_id": tx["id"], "revision": tx["revision"]}
    for draft, code in (
        (CREATE, "POSSIBLE_DUPLICATE"),
        ({**link, "action": "update", "write_note": True}, "ALREADY_LINKED"),
    ):
        _error(c.post(path + "/preview", json=_save(c, path, s, draft)), 409, code)
        s = _ok(c.get(path))
    plan, receipt = _confirm(c, path, s, link, "link")
    assert plan["impacts"] == {} and receipt["change_id"] is None
    assert _ok(c.get(path))["lines"][0]["result"]["tx_id"] == tx["id"]
    assert len(_pull(c)) == 1


def test_overlapping_orders_release_on_reopen_and_no_double_link(api):
    c, sessions, _ = api
    first = _file(c)
    path, s = _bind(c, first)
    assert _file(c)["duplicate"]
    assert "order-a" not in str(s) and "external_id" not in str(s)
    # Two independently exported subsets of the very same day are valid.
    second = _file(c, ALIPAY.replace("早餐", "另一个备注"))
    assert second["status"] == "unbound"
    again, other = _bind(c, second)
    _, old_body = _preview(c, again, _save(c, again, other, {**CREATE, "reason": "其他订单"}))
    _, done = _confirm(c, path, s, CREATE, "original")
    _error(_commit(c, again, old_body, "stale"), 409, "ALREADY_LINKED")
    detail = _ok(c.get(again))
    assert detail["lines"][0]["duplicate_order"]
    _error(
        c.post(again + "/preview", json=_save(c, again, detail, {**CREATE, "reason": "仍要新增"})),
        409,
        "ALREADY_LINKED",
    )
    with sessions() as db:
        claims = list(
            db.scalars(
                select(StatementLine.order_claim).where(StatementLine.order_claim.is_not(None))
            )
        )
        assert len(claims) == 1 and len(claims[0]) == 64
    alt, distinct = _bind(c, _file(c, ALIPAY.replace("order-a", "different")))
    (tx,) = distinct["lines"][0]["candidates"]
    assert tx["reason"] == "claimed"
    link = {"action": "link", "tx_id": tx["id"], "revision": tx["revision"]}
    _error(c.post(alt + "/preview", json=_save(c, alt, distinct, link)), 409, "ALREADY_LINKED")
    _ok(
        c.post(
            path + "/reopen", json={"line_ids": [s["lines"][0]["id"]], "version": done["version"]}
        )
    )
    detail = _ok(c.get(again))
    assert not detail["lines"][0].get("duplicate_order")
    _confirm(c, again, detail, link, "link")
    _confirm(c, path, _ok(c.get(path)), IGNORE, "ignore")
    assert len(_pull(c)) == 1


def test_table_income_correction_category_balance_and_datetime(api):
    c, sessions, _ = api
    with sessions.begin() as db:
        db.add(
            UserCategoryProjection(user_id="owner", sync_id="income", name="稿费", kind="income")
        )
    s = _file(c, HEADER + INCOME + EXPENSE)
    assert (s["bank_code"], s["expense_minor"], s["income_minor"]) == ("generic", 400, 12002)
    path = ROOT + "/statements/" + s["id"]
    for key in ["foreign", "absent"]:
        _error(
            c.put(
                path + "/bindings",
                json={"version": s["version"], "ledger_id": "mine", "bindings": {"余额": key}},
            ),
            422,
            "INVALID_BINDINGS",
        )
    assert c.get(path, headers=_auth("other")).status_code == 404
    path, detail = _bind(c, s, {"余额": "bank"})
    _error(c.post(path + "/preview", json=_save(c, path, detail, CREATE)), 422, "INVALID_CATEGORY")
    draft = {"action": "create", "category_id": "income", "draft_note": "校对稿费"}
    plan, _ = _confirm(c, path, _ok(c.get(path)), draft, "income")
    assert plan["impacts"] == {"bank": 12002}
    assert plan["items"][0]["after"]["time"] == "22:15:09"
    payload = _pull(c)[0]["payload"]
    assert payload["type"] == "income" and payload["note"] == "校对稿费"
    assert "14:15:09" in payload["happenedAt"]
    # A correction after reopening should reverse the old positive amount.
    _ok(
        c.post(
            path + "/reopen",
            json={"line_ids": [detail["lines"][0]["id"]], "version": _ok(c.get(path))["version"]},
        )
    )
    corrected = _file(c, HEADER + INCOME.replace("120.02", "125.00"))
    other, check = _bind(c, corrected, {"余额": "bank"})
    (tx,) = check["lines"][0]["candidates"]
    assert tx["editable"] and tx["reason"] == "amount"
    change = {
        "action": "update",
        "fields": ["amount"],
        "tx_id": tx["id"],
        "revision": tx["revision"],
    }
    plan, _ = _confirm(c, other, check, change, "correct")
    assert plan["impacts"] == {"bank": 498}
    assert _pull(c)[-1]["payload"]["amount"] == 125


def test_mcp_wechat_excel_upload_time_window_and_confirmation(api, call):
    c, _, notify = api
    wb = Workbook()
    sheet = wb.active
    sheet.append(["微信支付账单明细"])
    sheet.append(
        [
            "交易时间",
            "交易类型",
            "交易对方",
            "商品",
            "收/支",
            "金额(元)",
            "支付方式",
            "当前状态",
            "交易单号",
            "商户单号",
            "备注",
        ]
    )
    for i, clock in enumerate(["10:20:30", "10:20:31"]):
        sheet.append(
            [
                "2031-01-02 " + clock,
                "商户消费",
                "商户",
                "车票",
                "支出",
                "¥4.00",
                "零钱",
                "支付成功",
                "T-" + str(i),
                "/",
                "/",
            ]
        )
    buf = BytesIO()
    wb.save(buf)
    result = call(
        "upload_statement",
        content_base64=base64.b64encode(buf.getvalue()).decode(),
        file_type="xlsx",
    )
    assert result["bank_code"] == "wechat" and result["expense_minor"] == 800
    notify.assert_awaited_once_with("owner", {"type": "statement_inbox_change"})
    sid = result["id"]
    path = ROOT + "/statements/" + sid
    page = call("get_statement", statement_id=sid, date_from="2031-01-02", time_from="10:20:31")
    assert page["filtered_total"] == 1 and page["lines"][0]["time"] == "10:20:31"
    assert [t["time"] for t in _ok(c.get(path, params={"order": "desc"}))["lines"]] == [
        "10:20:31",
        "10:20:30",
    ]
    for params in [
        {"time_from": "10:20:30"},
        {"date_to": "2031-01-02", "time_to": "24:00:00"},
        {
            "date_from": "2031-01-02",
            "date_to": "2031-01-02",
            "time_from": "11:30:59",
            "time_to": "11:30:58",
        },
        {"date_to": "2031-01-02", "date_field": "posted", "time_to": "10:20:30"},
    ]:
        assert c.get(path, params=params).status_code == 422
    bound = call(
        "bind_statement_accounts",
        statement_id=sid,
        version=result["version"],
        ledger_id="mine",
        bindings={"零钱": "bank"},
    )
    line = page["lines"][0]["id"]
    edited = call(
        "save_statement_drafts",
        statement_id=sid,
        version=bound["version"],
        drafts={line: {**CREATE, "draft_note": "通勤"}},
    )
    selection = dict(statement_id=sid, version=edited["version"], line_ids=[line])
    preview = call("preview_statement", **selection)
    assert not _pull(c)
    assert (
        call(
            "commit_statement",
            **selection,
            preview_id=preview["preview_id"],
            confirm=True,
            idempotency_key="mcp",
        )["processed"]
        == 1
    )
    assert _pull(c)[0]["payload"]["note"] == "通勤"


def test_password_retry_via_multipart_and_mail_attachment(api):
    c, _, notify = api
    buf = BytesIO()
    with pyzipper.AESZipFile(buf, "w", encryption=pyzipper.WZ_AES) as f:
        f.setpassword(b"demo-example")
        f.writestr("statement.csv", ALIPAY.encode("gb18030"))
    msg = EmailMessage()
    msg.set_content("Synthetic export")
    msg.add_attachment(buf.getvalue(), maintype="application", subtype="zip", filename="demo.zip")
    files = {"file": ("payment.eml", msg.as_bytes())}
    for data, code in [
        ({}, "STATEMENT_PASSWORD_REQUIRED"),
        ({"password": "wrong"}, "INVALID_STATEMENT_PASSWORD"),
    ]:
        _error(c.post(ROOT + "/uploads", files=files, data=data), 422, code)
    assert not _ok(c.get(ROOT + "/statements"))
    uploaded = _ok(c.post(ROOT + "/uploads", files=files, data={"password": "demo-example"}))
    assert "demo-example" not in str(uploaded)
    assert _file(c)["id"] == uploaded["id"]
    notify.assert_awaited_once_with("owner", {"type": "statement_inbox_change"})


def test_wallet_refund_shares_the_order_number_and_notifies_only_the_owner(api):
    c, _, _ = api
    phone = _auth(scopes=[SCOPE_APP_WRITE])
    path, s = _bind(c, _file(c))
    _confirm(c, path, s, CREATE, "purchase")
    original = _ok(c.get(path))["lines"][0]["result"]["tx_id"]
    raw = ALIPAY.replace(",支出,12.34,", ",收入,5.00,").replace("交易成功", "退款成功")
    refund_path, refund = _bind(c, _file(c, raw))
    line = refund["lines"][0]
    assert line["kind"] == "refund" and not line.get("duplicate_order")
    assert _ok(c.get(ROOT + "/inbox", headers=phone)) == {"statement_ids": [refund["id"]]}
    assert _ok(c.get(ROOT + "/inbox", headers=_auth("other", scopes=[SCOPE_APP_WRITE]))) == {
        "statement_ids": []
    }
    _error(
        c.post(refund_path + "/preview", json=_save(c, refund_path, refund, CREATE)),
        422,
        "INVALID_ORIGINAL",
    )
    preview, _ = _confirm(
        c,
        refund_path,
        _ok(c.get(refund_path)),
        {"action": "create", "original_id": original},
        "refund",
    )
    assert preview["impacts"] == {"card": 500}
    assert _pull(c)[-1]["payload"]["financialDetails"]["original_transaction_id"] == original
    assert _ok(c.get(ROOT + "/inbox", headers=phone)) == {"statement_ids": []}


def test_order_identity_does_not_leak_another_owners_review(api):
    c, _, _ = api
    path, s = _bind(c, _file(c))
    _confirm(c, path, s, CREATE, "owner")
    other = _auth("other")
    result = _ok(
        c.post(ROOT + "/uploads", files={"file": ("test.csv", ALIPAY.encode())}, headers=other)
    )
    assert not result["duplicate"] and result["id"] != s["id"]
    row = _ok(c.get(ROOT + "/statements/" + result["id"], headers=other))["lines"][0]
    assert not row.get("duplicate_order") and not row["candidates"]


def test_new_link_in_another_source_invalidates_preview_even_without_a_sync_edit(api):
    c, _, _ = api
    _mobile_tx(c, "paid", 2, 12.34, "水果铺")
    path, wallet = _bind(c, _file(c))
    (candidate,) = wallet["lines"][0]["candidates"]
    assert candidate["reason"] == "exact"
    link = {"action": "link", "tx_id": "paid", "revision": candidate["revision"]}
    _, old = _preview(c, path, _save(c, path, wallet, link))
    _confirm(c, *_bound(c), link, "bank")
    _error(_commit(c, path, old, "wallet"), 409, "PREVIEW_CHANGED")
    assert len(_pull(c)) == 1
