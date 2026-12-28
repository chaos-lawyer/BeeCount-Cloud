"""Small synthetic HTML messages. No account, date or amount comes from a real email."""

from email.message import EmailMessage

import pytest

from src.services.reconciliation.parser import MAX_STATEMENT_BYTES, ParseError, parse_statement


def _row(*cells: str) -> str:
    return "<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>"


def _table(*rows: str) -> str:
    return "<table>" + "".join(rows) + "</table>"


def _email(body: str, *, gbk: bool = False) -> bytes:
    msg = EmailMessage()
    # The reporting period comes from the document, never the delivery date.
    msg["Date"] = "Thu, 1 Apr 2032 09:00:00 +0800"
    if gbk:
        body = body.replace("¥", "&yen;")
    msg.set_content(
        f"<html><body>{body}</body></html>",
        subtype="html",
        charset="gbk" if gbk else "utf-8",
        cte="base64" if gbk else "quoted-printable",
    )
    if not gbk:
        msg.make_mixed()
    return msg.as_bytes()


_PERIOD = "2030/12/19 - 2031/01/18"
_HEADER = _row("", "交易 日期", "记账 日期", "卡末四位", "交易说明", "交易金额", "入账 金额")
_CREDIT = _row("", "12/21", "12/22", "0012", "信用卡还款 2222 付款尾号", "CNY 7.00", "CNY 7.00")
_CHARGE = _row("", "12/29", "01/02", "0012", "消费 虚构书店", "CNY 3.36", "CNY 3.36")
_BOCOM = _table(
    _row("交通银行信用卡"),
    _row("账单周期", _PERIOD),
    _row("¥1,004.95", "", "¥1,004.00", "", "¥8.00", "", "¥8.95", "", "¥0.00", "", "¥0.00"),
    _row("还款、退货、费用返还明细"),
    _row(
        _table(_HEADER, _CREDIT, _row("", "01/05", "01/05", "0012", "退货", "CNY 1.00", "CNY 1.00"))
    ),
    _row("消费、取现、其他费用明细"),
    _row("已转分期的商户分期不计入本期账单总额"),
    _row(
        _table(
            _HEADER,
            _CHARGE,
            _CHARGE,
            _row("", "01/04", "01/05", "0012", "消费 商户分期-测试", "CNY 42.00", "CNY 42.00"),
            _row(
                "",
                "01/04",
                "01/05",
                "0012",
                "分期付款 退货分期调整-商户分期",
                "CNY 2.23",
                "CNY 2.23",
            ),
        )
    ),
    _row("分期剩余本金", "￥39.77"),
)

_CMB = _table(
    _row("招商银行信用卡"),
    _row("", '<img data-code="zdzq_img">', _PERIOD, "", "¥5,000.00"),
    _row("", '<img data-code="bqyhje_img">', "¥9.98", "", "¥1.00"),
    _row("", "¥9.98", "¥25.00", "¥22.00", "¥8.00", "¥1.02", "¥0.00"),
    _row('<img data-code="rmbbt_img" src="https://invalid.example/track">'),
    _row("", "还款", ""),
    _row(_table(_row("", "", "1220", "代扣还款", "¥-22.00", "0023", "", "-22.00"))),
    _row("", "分期", ""),
    _row("", "1228", "1228", "测试分期本金", "¥2.00", "0023", "", "2.00"),
    _row("", "1228", "1228", "测试分期利息", "¥0.03", "0023", "", "0.03"),
    _row("", "退款", ""),
    _row("", "0104", "0105", "测试退款", "¥-1.02", "0034", "CN", "-1.02"),
    _row("", "消费", ""),
    _row("", "1217", "1219", "书店<script>not rendered</script>", "¥5.97", "0034", "US", "0.81"),
)

_CEB = _table(
    _row("光大银行信用卡"),
    _row("账单周期", _PERIOD, "人民币本期应还款额", "￥0.00"),
    _row("上期欠款余额 Last Balance：89.83"),
    _row(
        _table(
            _row("交易日", "记账日", "卡号末四位", "交易说明", "金额 Amount(RMB)"),
            _row("12/24", "12/24", "0033", "还款", "-102.39"),
            _row("12/30", "01/01", "0033", "退款", "-1.51"),
            _row("01/02", "01/02", "0033", "消费 模拟商户 1234 5678 9012 3456", "4.07"),
        )
    ),
    _row("本期欠款余额 Current Balance：-10.00"),
)


def test_bocom_groups_balance_and_reference_duplicates_preserved():
    statement = parse_statement(_email(_BOCOM, gbk=True))
    assert statement["bank_code"] == "bocom"
    assert statement["verified"]
    assert statement["computed_minor"] == statement["closing_minor"] == 100495
    assert statement["period_start"] == "2030-12-19"
    assert statement["period_end"] == "2031-01-18"
    lines = statement["lines"]
    assert [s["kind"] for s in lines] == [
        "repayment",
        "refund",
        "expense",
        "expense",
        "reference",
        "adjustment",
    ]
    assert [s["amount_minor"] for s in lines] == [-700, -100, 336, 336, 4200, 223]
    assert len({s["source_row"] for s in lines}) == 6
    assert all(s["last4"] == "0012" for s in lines)
    assert "2222" not in lines[0]["note"]
    assert lines[2]["date"] == "2030-12-29" and lines[2]["posted"] == "2031-01-02"
    assert not lines[4]["included"]


def test_cmb_cross_period_missing_date_dual_card_and_booked_amount():
    statement = parse_statement(_email(_CMB))
    assert statement["verified"] and statement["bank"] == "招商银行"
    assert statement["computed_minor"] == 998
    lines = statement["lines"]
    assert [s["kind"] for s in lines] == [
        "repayment",
        "installment",
        "interest",
        "refund",
        "expense",
    ]
    assert {s["last4"] for s in lines} == {"0023", "0034"}
    assert lines[0]["date"] is None and lines[0]["posted"] == "2030-12-20"
    assert lines[-1]["date"] == "2030-12-17" and lines[-1]["posted"] == "2030-12-19"
    assert lines[-1]["amount_minor"] == 597 and lines[-1]["original_amount_minor"] == 81
    assert lines[-1]["original_currency"] is None
    assert lines[-1]["note"] == "书店"


def test_ceb_uses_signed_balance_not_minimum_due():
    statement = parse_statement(_email(_CEB))
    assert statement["verified"] and statement["bank_code"] == "ceb"
    assert statement["closing_minor"] == statement["computed_minor"] == -1000
    assert [s["kind"] for s in statement["lines"]] == ["repayment", "refund", "expense"]
    assert "3456" not in statement["lines"][-1]["note"]


def test_nested_original_ignores_forwarding_cover_and_alternative_plain_text():
    cover = EmailMessage()
    cover.set_content("The text alternative is not a statement.")
    cover.add_alternative(_CMB, subtype="html")
    attached = EmailMessage()
    attached.set_content(_CEB, subtype="html")
    cover.add_attachment(attached)
    assert parse_statement(cover.as_bytes())["bank_code"] == "ceb"
    cover.add_attachment(attached)
    with pytest.raises(ParseError, match="^UNSUPPORTED_TEMPLATE$"):
        parse_statement(cover.as_bytes())


@pytest.mark.parametrize(
    "html",
    [
        _BOCOM.replace(_CHARGE, "", 1),
        _BOCOM.replace("¥8.00", "¥7.99").replace("¥8.95", "¥8.94"),  # net unchanged, groups differ
        _CMB.replace("¥9.98", "¥8.98", 1),
        _CEB.replace("退款", "未分类贷项"),
        _CEB.replace("-10.00", "-10.01"),
    ],
)
def test_mismatched_totals_or_unknown_direction_block_writes(html):
    assert not parse_statement(_email(html))["verified"]


@pytest.mark.parametrize(
    ("raw", "code"),
    [
        (b"header only", "HTML_REQUIRED"),
        (b"x" * (MAX_STATEMENT_BYTES + 1), "INVALID_EMAIL_SIZE"),
        (_email("<p>confidential</p>"), "UNSUPPORTED_TEMPLATE"),
        (_email(_CEB).replace(b'charset="utf-8"', b'charset="fake"'), "UNSUPPORTED_CHARSET"),
        (_email(_CEB.replace("01/01", "02/01")), "DATE_OUT_OF_RANGE"),
        (_email(_CEB.replace("12/30", "12/32")), "DATE_OUT_OF_RANGE"),
        (_email(_CEB.replace("4.07", "4.0701")), "INVALID_AMOUNT"),
        (_email(_CMB.replace("¥-22.00", "¥22.00")), "INVALID_DIRECTION"),
        (_email(_CMB.replace("¥5.97", "$5.97")), "UNSUPPORTED_CURRENCY"),
        (_email(_BOCOM.replace("CNY 3.36", "USD 3.36")), "UNSUPPORTED_CURRENCY"),
        (_email(_BOCOM.replace("入账 金额", "未知")), "UNSUPPORTED_TEMPLATE"),
        (_email(_CEB.replace("0033", "1234567890123456")), "INVALID_LINE"),
        (_email(_CEB.replace("2031/01/18", "2030/01/18")), "INVALID_PERIOD"),
    ],
)
def test_failure_codes_do_not_expose_message_or_amounts(raw, code):
    with pytest.raises(ParseError) as error:
        parse_statement(raw)
    assert str(error.value) == code


def test_wrong_charset_does_not_fall_back_to_replacement_characters():
    raw = b"Content-Type: text/html; charset=utf-8\r\n\r\n\xffsecret"
    with pytest.raises(ParseError, match="^INVALID_CHARSET$"):
        parse_statement(raw)


def test_unsupported_attachment_is_not_silently_discarded():
    email = EmailMessage()
    email.set_content(_CEB, subtype="html")
    email.add_attachment(b"mock", maintype="application", subtype="zip")
    with pytest.raises(ParseError, match="^UNSUPPORTED_ATTACHMENT$"):
        parse_statement(email.as_bytes())


@pytest.mark.parametrize("nested", [False, True])
def test_mime_safety_limits(nested):
    raw = b"Content-Type: text/html\r\n\r\n"
    if nested:
        raw = b"Content-Type: message/rfc822\r\n\r\n" * 9 + raw
    else:
        raw = (
            b'Content-Type: multipart/mixed; boundary="XYZ"\r\n\r\n'
            + (b"--XYZ\r\n" + raw + b"<body/>\r\n") * 65
            + b"--XYZ--\r\n"
        )
    with pytest.raises(ParseError, match="^MIME_LIMIT$"):
        parse_statement(raw)


def test_empty_activity_is_not_treated_as_a_balanced_statement():
    empty = _CMB.split(_row("", "还款", ""))[0] + "</table>"
    with pytest.raises(ParseError, match="^NO_TRANSACTIONS$"):
        parse_statement(_email(empty))
