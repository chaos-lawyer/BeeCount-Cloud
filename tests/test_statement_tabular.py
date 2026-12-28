"""Synthetic tables only. No private mail fixtures are read here."""

import csv
import hashlib
import io
import json
import zipfile
from datetime import date, datetime, time

import pytest
from openpyxl import Workbook

from src.services.reconciliation.parser import MAX_STATEMENT_BYTES, ParseError
from src.services.reconciliation.tabular import parse_tabular

_ALI = "交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额（元）,收/付款方式,交易状态,交易订单号,商家订单号,备注".split(
    ","
)
_WX = (
    "交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注".split(
        ","
    )
)
_HEADER = "日期时间,收支,金额,交易对方,商品说明,支付方式,备注,订单号".split(",")
_ROW = ["2031-03-01 14:05:17", "支出", "12.03", "示例商店", "水杯", "零钱", "示例备注", "DEMO-0001"]


def _csv(*rows, encoding="utf-8-sig"):
    buf = io.StringIO()
    csv.writer(buf).writerows(rows)
    return buf.getvalue().encode(encoding)


def _xlsx(*rows, other_sheet=False):
    book = Workbook()
    for row in rows:
        book.active.append(row)
    if other_sheet:
        book.create_sheet("more")
    buf = io.BytesIO()
    book.save(buf)
    book.close()
    return buf.getvalue()


@pytest.mark.parametrize("encoding", ["utf-8-sig", "utf-8", "gb18030"])
def test_alipay_metadata_hashes_and_privacy(encoding):
    code = "QA-PLATFORM-ONE"
    data = _csv(
        ["支付宝交易记录明细查询"],
        ["姓名：小明", "账号：private@example.test"],
        ["---------------------------------交易记录明细列表------------------------------------"],
        [*_ALI, "姓名", ""],
        [
            "2031/03/02 9:02",
            "日用百货",
            "示例商户",
            "private@example.test",
            "杯子,QA-PLATFORM-ONE",
            "支出",
            "1,234.01",
            "小明的招商银行信用卡（尾号0012）",
            "交易成功",
            code + "\t",
            "PRIVATE-STORE",
            "卡号 6222 1111 2222 0012 PRIVATE-STORE",
            "小明",
            "",
        ],
        [
            "2031/03/03 03:04:05",
            "退款",
            "示例商户",
            "xx",
            "杯子",
            "收入",
            "¥5.05",
            "招商银行储蓄卡（0012）",
            "退款成功",
            code,
            "PRIVATE-STORE",
            "private@example.test",
        ],
        ["-----------------------------------"],
        ["共2笔记录"],
        ["收入：1笔"],
        encoding=encoding,
    )
    result = parse_tabular(data, ".csv")
    assert result["format"] == "table"
    assert result["bank_code"] == "alipay" and result["bank"] == "支付宝"
    assert result["verified"] and result["currency"] == "CNY"
    assert result["period_start"] == "2031-03-02" and result["period_end"] == "2031-03-03"
    assert result["income_minor"] == 505 and result["expense_minor"] == 123401
    assert all(
        result[name] is None for name in ("opening_minor", "closing_minor", "computed_minor")
    )
    first, second = result["lines"]
    assert first["source_row"] == 5
    assert first["date"] == first["posted"] == "2031-03-02" and first["time"] == "09:02:00"
    assert first["amount_minor"] == 123401 and first["kind"] == "expense"
    assert second["amount_minor"] == -505 and second["kind"] == "refund"
    for line in result["lines"]:
        assert line["last4"] == "0012" and line["binding_key"] == "招商银行(0012)"
        assert line["external_id"] == hashlib.sha256(code.encode()).hexdigest()
    public = json.dumps(result, ensure_ascii=False)
    for private in ["小明", "private@example.test", "6222", "PRIVATE-STORE", code]:
        assert private not in public


def test_wechat_excel_csv_parity_classification_and_order():
    rows = [
        ["微信支付账单明细"],
        ["微信昵称：[示例用户]"],
        ["共4笔记录"],
        _WX,
        [
            datetime(2031, 3, 2, 12, 2, 3),
            "商户消费",
            "测试商店",
            "测试商品",
            "支出",
            12.05,
            "零钱",
            "已退款(￥12.05)",
            "WX1",
            "SHOP",
            "/",
        ],
        [
            datetime(2031, 3, 2, 12, 2, 4),
            "商户消费-退款",
            "测试商店",
            "测试商品",
            "收入",
            12.05,
            "零钱",
            "退款成功",
            "WX2",
            "SHOP",
            "退款备注",
        ],
        [
            datetime(2031, 3, 2, 13, 0, 1),
            "二维码收款",
            "示例商户",
            "服务",
            "收入",
            2.00,
            "零钱通",
            "已存入零钱",
            "WX3",
            "SHOP",
            "/",
        ],
        [
            datetime(2031, 3, 2, 13, 0, 2),
            "转账",
            "示例商户",
            "转账",
            "支出",
            45.07,
            "零钱",
            "对方已收钱",
            "WX4",
            "SHOP",
            "/",
        ],
    ]
    excel = parse_tabular(_xlsx(*rows), ".xlsx")
    assert excel == parse_tabular(_csv(*rows), ".csv")
    assert excel["bank"] == "微信支付" and excel["bank_code"] == "wechat"
    assert excel["income_minor"] == 1405 and excel["expense_minor"] == 1205
    assert [line["kind"] for line in excel["lines"]] == ["expense", "refund", "income", "reference"]
    assert [line["included"] for line in excel["lines"]] == [True, True, True, False]
    assert excel["lines"][1]["note"] == "退款备注"
    assert excel["lines"][2]["last4"] == ""
    assert excel["lines"][2]["binding_key"] == "零钱通"


def test_generic_same_amount_multiple_real_entries_and_no_merchant_fallback():
    rows = [
        _HEADER + ["商户订单号"],
        [*_ROW, "ONE"],
        [*_ROW[:-1], "DEMO-0002", "ONE"],
        [*_ROW[:-1], "", "ONE"],
        [*_ROW[:-1], "", "ONE"],
    ]
    parsed = parse_tabular(_csv(*rows), ".csv")
    assert parsed["bank_code"] == "generic" and parsed["bank"] == "通用收支"
    assert parsed["expense_minor"] == 4 * 1203 and parsed["income_minor"] == 0
    a, b, c, d = parsed["lines"]
    assert a["external_id"] != b["external_id"]
    assert "external_id" not in c and "external_id" not in d
    assert len({line["source_row"] for line in parsed["lines"]}) == 4
    with pytest.raises(ParseError, match="DUPLICATE_ORDER"):
        parse_tabular(_csv(_HEADER, _ROW, _ROW), ".csv")


def test_generic_english_header_separate_time_and_beijing_dates():
    header = [
        "Date",
        "Time",
        "Direction",
        "Amount",
        "Currency",
        "Counterparty",
        "Description",
        "Payment Method",
        "Note",
        "Order ID",
        "Status",
    ]
    rows = [
        header,
        [
            date(2031, 1, 1),
            time(6, 2, 3),
            "income",
            4.10,
            "CNY",
            "Shop",
            "work",
            "Cash",
            "memo",
            "qa-test",
            "success",
        ],
        [
            date(2031, 1, 2),
            None,
            "expense",
            1.22,
            "RMB",
            "Shop",
            "food",
            None,
            "memo",
            "qa2",
            "paid",
        ],
    ]
    excel = parse_tabular(_xlsx(*rows), ".xlsx")
    assert excel == parse_tabular(_csv(*rows), ".csv")
    income, expense = excel["lines"]
    assert (
        income["kind"] == "income"
        and income["amount_minor"] == -410
        and income["time"] == "06:02:03"
    )
    assert expense["binding_key"] == "未指定账户" and expense["time"] is None
    raw = _csv(
        ["datetime", "direction", "amount", "description", "payment_method", "order_id"],
        ["2030-12-31T17:00:01Z", "expense", "0.01", "a", "wallet", "qa"],
    )
    entry = parse_tabular(raw, ".csv")["lines"][0]
    assert entry["date"] == "2031-01-01" and entry["time"] == "01:00:01"


@pytest.mark.parametrize(
    ("flow", "category", "status"),
    [
        ("收入", "提现", "提现成功"),
        ("支出", "信用卡还款", "还款成功"),
        ("收入", "转账", "已存入零钱"),
        ("支出", "余额充值", "交易成功"),
        ("不计收支", "退款", "退款成功"),
        ("中性交易", "消费", "交易完成"),
        ("支出", "消费", "交易关闭"),
        ("收入", "其他", "已取消"),
        ("支出", "消费", "支付失败"),
        ("收入", "收入", "待收款"),
        ("收入", "Withdrawal", "Completed"),
        ("支出", "Transfer", "Success"),
    ],
)
def test_non_booking_rows_are_retained_but_not_counted(flow, category, status):
    header = [*_HEADER, "交易分类", "交易状态"]
    excluded = [_ROW[0], flow, "0.77", *_ROW[3:], category, status]
    raw = _csv(header, [*_ROW, "消费", "交易成功"], excluded)
    result = parse_tabular(raw, ".csv")
    assert result["expense_minor"] == 1203 and result["income_minor"] == 0
    assert result["lines"][1]["kind"] == "reference"
    assert not result["lines"][1]["included"]
    with pytest.raises(ParseError, match="NO_TRANSACTIONS"):
        parse_tabular(_csv(header, excluded), ".csv")


@pytest.mark.parametrize(
    ("header", "bad"),
    [
        (_HEADER, ["2031-02-29", *_ROW[1:]]),
        (_HEADER, ["2031-03-01 24:01:00", *_ROW[1:]]),
        (_HEADER, [_ROW[0], "待定", *_ROW[2:]]),
        (_HEADER, [*_ROW[:2], "12.001", *_ROW[3:]]),
        (_HEADER, [*_ROW[:2], "USD 1.25", *_ROW[3:]]),
        (_HEADER, [*_ROW[:2], "0.00", *_ROW[3:]]),
        (_HEADER, [*_ROW[:2], "1,23.00", *_ROW[3:]]),
        (_HEADER, [*_ROW, "extra"]),
        (_HEADER, [*_ROW[:5], "招商银行(1234)+建设银行(5678)", *_ROW[6:]]),
        ([*_HEADER, "交易状态"], [*_ROW, "无法判断"]),
        ([*_HEADER, "币种"], [*_ROW, "USD"]),
        ([*_HEADER, "交易金额"], [*_ROW, 2]),
        (_HEADER, _HEADER),
    ],
)
def test_invalid_or_ambiguous_row_fails_whole_statement(header, bad):
    with pytest.raises(ParseError):
        parse_tabular(_csv(header, [*_ROW[:-1], "ord-A"], bad), ".csv")


@pytest.mark.parametrize(
    ("raw", "extension"),
    [
        (b"", ".csv"),
        (b"unknown,template\n1,2", ".csv"),
        (b"bad\xff", ".csv"),
        (_csv(_HEADER), ".csv"),
        (_csv(_HEADER, _ROW), ".xls"),
        (b"not-excel", ".xlsx"),
        (b"X" * (MAX_STATEMENT_BYTES + 1), ".csv"),
        (_csv(["日期", "金额", "商品"], ["2031-01-01", "4", "shop"]), ".csv"),
        (_csv(_HEADER, _ROW, ["------------------"], _ROW), ".csv"),
        (_csv(_HEADER, _ROW, ["2033-04-01", *_ROW[1:-1], "ord-B"]), ".csv"),
    ],
)
def test_unknown_empty_or_unbounded_table_is_rejected(raw, extension):
    with pytest.raises(ParseError):
        parse_tabular(raw, extension)


def test_xlsx_rejects_ambiguous_sheets_formulas_and_extreme_dimensions():
    for data in (
        _xlsx(_HEADER, _ROW, other_sheet=True),
        _xlsx(["=1+1"], _HEADER, _ROW),
        _xlsx(_HEADER, [*_ROW[:2], "=2+2", *_ROW[3:]]),
        _xlsx(_HEADER, [*_ROW[:-2], "=A1", _ROW[-1]]),
        _xlsx(_HEADER, _ROW, [""] * 64 + ["x"]),
    ):
        with pytest.raises(ParseError):
            parse_tabular(data, ".xlsx")
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("oversized.xml", b"x" * (21 * 1024 * 1024))
    with pytest.raises(ParseError, match="WORKBOOK_LIMIT"):
        parse_tabular(archive.getvalue(), ".xlsx")


def test_accounts_and_row_limits():
    many = [[*_ROW[:5], f"招商银行({i:04})", _ROW[6], ""] for i in range(101)]
    with pytest.raises(ParseError, match="ACCOUNT_LIMIT"):
        parse_tabular(_csv(_HEADER, *many), ".csv")
    with pytest.raises(ParseError, match="TABLE_LIMIT"):
        parse_tabular(_csv(_HEADER, _ROW) + b"\n" * 10000, ".csv")


def test_legacy_platform_title_and_trailing_summary_are_not_transactions():
    header = "交易号,商户订单号,交易创建时间,交易来源地,类型,交易对方,商品名称,金额（元）,收/支,交易状态,备注".split(
        ","
    )
    row = [
        "AA1",
        "B",
        "2030-12-01 08:00:03",
        "示例",
        "消费",
        "食品店",
        "茶叶",
        "6.6",
        "支出",
        "交易成功",
        "-",
    ]
    parsed = parse_tabular(
        _csv(header, row, ["----------------"], ["共 1 笔记录"], ["已支出：1笔"], ["*注：示例"]),
        ".csv",
    )
    assert parsed["bank_code"] == "alipay" and parsed["expense_minor"] == 660
    assert parsed["lines"][0]["binding_key"] == "未指定账户"


def test_unreliable_order_number_is_never_claimed_as_an_identity():
    rows = [
        _HEADER,
        [*_ROW[:-1], "1.23456E+20"],
        [*_ROW[:-1], "****"],
        [*_ROW[:-1], 100000000000000001],
    ]
    parsed = parse_tabular(_xlsx(*rows), ".xlsx")
    assert all("external_id" not in line for line in parsed["lines"])


def test_parser_does_not_expose_library_errors_or_sensitive_cells():
    for data in (b"\xef\xbb\xbfprivate\xff", _csv(_HEADER, ["private-name", *_ROW[1:]])):
        with pytest.raises(ParseError) as error:
            parse_tabular(data, ".csv")
        assert error.value.__context__ is None and "private" not in str(error.value)


def test_note_only_templates_never_treat_withdrawal_as_income():
    raw = _csv(
        ["日期", "收支", "金额", "备注"],
        ["2031-01-01", "支出", "11.99", "书店"],
        ["2031-01-03", "收入", "100", "钱包提现"],
    )
    result = parse_tabular(raw, ".csv")
    assert result["expense_minor"] == 1199 and result["income_minor"] == 0
    assert result["lines"][1]["kind"] == "reference"


@pytest.mark.parametrize(
    ("method", "key", "tail"),
    [
        ("招商银行信用卡(6222 **** **** 0012)", "招商银行(0012)", "0012"),
        ("建设银行借记卡 6222 1111 2222 3456", "建设银行(3456)", "3456"),
        ("用户2023的余额宝", "余额宝", ""),
        ("亲属卡(138****1234)", "亲属卡", ""),
        ("示例姓名 私人账号 13811112222", "未指定账户", ""),
    ],
)
def test_payment_channels_do_not_infer_phone_or_name_as_card(method, key, tail):
    parsed = parse_tabular(_csv(_HEADER, [*_ROW[:5], method, *_ROW[6:]]), ".csv")
    line = parsed["lines"][0]
    assert line["binding_key"] == key and line["last4"] == tail
