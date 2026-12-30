"""Read the supported CNY credit-card statement templates. No email I/O or HTML rendering."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta
from email import policy
from email.errors import MessageError
from email.message import EmailMessage, Message
from email.parser import BytesParser
from email.policy import EmailPolicy
from typing import Any

from lxml import etree

MAX_STATEMENT_BYTES = 5 * 1024 * 1024
_BANKS = {"bocom": "交通银行", "cmb": "招商银行", "ceb": "光大银行"}
_PERIOD = re.compile(r"([0-9]{4}/[0-9]{1,2}/[0-9]{1,2})[-至~—]([0-9]{4}/[0-9]{1,2}/[0-9]{1,2})")
_MONEY = re.compile(r"([+-]?)([0-9]{1,12}|[0-9]{1,3}(?:,[0-9]{3}){1,3})\.([0-9]{2})")
_CNY = re.compile(r"^(?:[¥￥]|CNY|RMB)")
_PRIVACY = re.compile(
    r"(?:[0-9*＊]{4}[ -]?){2,}[0-9*＊]*|[0-9][0-9 -]{5,}[0-9]|"
    r"(?:尾号|末四位|卡号|账号|账户号)[:： ]*[0-9*＊]{4,}|[0-9]{4}(?=\s*(?:付款)?尾号)"
)
Line = dict[str, Any]


class ParseError(ValueError):
    """Only stable, non-sensitive error codes may leave this module."""


def _one(values: Iterable[Any]) -> Any:
    results = list(values)
    if len(results) != 1:
        raise ParseError("UNSUPPORTED_TEMPLATE")
    return results[0]


def _mime_parts(raw: bytes) -> Iterable[tuple[Message, bool]]:
    """Yield bounded leaf parts and whether they are inside a forwarded original."""
    if not raw or len(raw) > MAX_STATEMENT_BYTES:
        raise ParseError("INVALID_EMAIL_SIZE")
    count = 0

    def part_factory(*, policy: EmailPolicy[EmailMessage] = policy.default) -> EmailMessage:
        nonlocal count
        count += 1
        if count > 64:
            raise ParseError("MIME_LIMIT")
        return EmailMessage(policy=policy)

    root = BytesParser(_class=part_factory, policy=policy.default).parsebytes(raw)
    pending: list[tuple[Message, int, bool]] = [(root, 0, False)]
    while pending:
        part, depth, forwarded = pending.pop()
        if depth > 8:
            raise ParseError("MIME_LIMIT")
        content_type = part.get_content_type()
        if part.is_multipart():
            if content_type == "multipart/encrypted":
                raise ParseError("UNSUPPORTED_ATTACHMENT")
            children = part.get_payload()
            if not isinstance(children, list):
                raise ParseError("INVALID_MIME")
            for child in children:
                if not isinstance(child, Message):
                    raise ParseError("INVALID_MIME")
                pending.append((child, depth + 1, forwarded or content_type == "message/rfc822"))
        else:
            yield part, forwarded


def _body(raw: bytes) -> str:
    bodies: list[Message] = []
    originals: list[Message] = []
    for part, forwarded in _mime_parts(raw):
        content_type = part.get_content_type()
        if content_type == "text/html" and part.get_content_disposition() != "attachment":
            (originals if forwarded else bodies).append(part)
        elif content_type not in {"text/plain", "text/html"} and not content_type.startswith(
            "image/"
        ):
            raise ParseError("UNSUPPORTED_ATTACHMENT")
    if not originals and not bodies:
        raise ParseError("HTML_REQUIRED")
    # A preserved original takes precedence over a forwarding user's cover message.
    html = _one(originals or bodies)
    charset = (html.get_content_charset() or "utf-8").lower().replace("_", "-")
    if charset not in {"gbk", "gb2312", "gb18030", "utf-8", "utf8", "us-ascii"}:
        raise ParseError("UNSUPPORTED_CHARSET")
    data = html.get_payload(decode=True)
    if not isinstance(data, bytes) or not data or len(data) > MAX_STATEMENT_BYTES or html.defects:
        raise ParseError("INVALID_MIME")
    try:
        return data.decode("gb18030" if charset.startswith("gb") else charset)
    except UnicodeError:
        raise ParseError("INVALID_CHARSET") from None


@dataclass
class _Row:
    number: int
    table: Any
    cells: list[str]
    markers: set[str]


def _rows(body: str) -> list[_Row]:
    if body.count("<") > 200_000:
        raise ParseError("HTML_LIMIT")
    parser = etree.HTMLParser(no_network=True, remove_comments=True, huge_tree=False)
    html = etree.HTML(body, parser)
    if html is None:
        raise ParseError("INVALID_HTML")
    etree.strip_elements(html, "script", "style", "noscript", with_tail=False)
    rows = []
    for number, tr in enumerate(html.iter("tr"), 1):
        if number > 10000:
            raise ParseError("ROW_LIMIT")
        # Skip layout rows wrapping other tables. Each transaction must appear exactly once.
        if tr.find(".//table") is not None:
            continue
        cells = [" ".join("".join(td.itertext()).split()) for td in tr if td.tag in ("td", "th")]
        if len(cells) > 64:
            raise ParseError("COLUMN_LIMIT")
        markers = {img.get("data-code") for img in tr.iter("img") if img.get("data-code")}
        if any(cells) or markers:
            rows.append(_Row(number, next(tr.iterancestors("table"), None), cells, markers))
    return rows


def _compact(text: str) -> str:
    return "".join(text.split())


def _minor(raw: str) -> int:
    match = _MONEY.fullmatch(_compact(raw))
    if not match:
        raise ParseError("INVALID_AMOUNT")
    sign, whole, fraction = match.groups()
    return (-1 if sign == "-" else 1) * (int(whole.replace(",", "")) * 100 + int(fraction))


def _yuan(raw: str) -> int:
    text = _compact(raw)
    if not _CNY.match(text):
        raise ParseError("UNSUPPORTED_CURRENCY")
    return _minor(_CNY.sub("", text))


@dataclass(frozen=True)
class _Period:
    start: date
    end: date

    @classmethod
    def read(cls, rows: list[_Row]) -> _Period:
        match = _one(
            m for row in rows for cell in row.cells if (m := _PERIOD.fullmatch(_compact(cell)))
        )
        try:
            start, end = (date(*map(int, value.split("/"))) for value in match.groups())
        except ValueError:
            raise ParseError("INVALID_PERIOD") from None
        if start.year < 1900 or end.year >= 9999 or not 0 < (end - start).days <= 62:
            raise ParseError("INVALID_PERIOD")
        return cls(start, end)

    def resolve(self, text: str, posted: date | None = None) -> date:
        match = re.fullmatch(r"([0-9]{2})/?([0-9]{2})", _compact(text))
        if not match:
            raise ParseError("INVALID_DATE")
        month, day = map(int, match.groups())
        # Posting belongs to the statement. A transaction can predate its opening.
        lower = posted - timedelta(days=90) if posted else self.start
        upper = posted if posted else self.end
        for year in range(lower.year, upper.year + 1):
            try:
                value = date(year, month, day)
            except ValueError:
                continue
            if lower <= value <= upper:
                return value
        raise ParseError("DATE_OUT_OF_RANGE")

    def line(
        self,
        row: _Row,
        occurred: str,
        posted: str,
        last4: str,
        description: str,
        amount: int,
        kind: str,
        **extra: Any,
    ) -> Line:
        posted_date = self.resolve(posted)
        tx_date = self.resolve(occurred, posted_date) if occurred else None
        if not re.fullmatch(r"[0-9]{4}", last4) or not description or len(description) > 1024:
            raise ParseError("INVALID_LINE")
        safe = _PRIVACY.sub("[已隐藏]", description)
        return {
            "source_row": row.number,
            "date": tx_date.isoformat() if tx_date else None,
            "posted": posted_date.isoformat(),
            "last4": last4,
            "description": safe,
            "note": safe,
            "amount_minor": amount,
            "kind": kind,
            "included": kind != "reference",
            **extra,
        }

    def result(
        self, code: str, lines: list[Line], opening: int, closing: int, balanced: bool = True
    ) -> dict:
        if not lines or not any(line["included"] for line in lines):
            raise ParseError("NO_TRANSACTIONS")
        computed = opening + sum(s["amount_minor"] for s in lines if s["included"])
        return {
            "bank": _BANKS[code],
            "bank_code": code,
            "parser_version": f"{code}-1",
            "period_start": self.start.isoformat(),
            "period_end": self.end.isoformat(),
            "currency": "CNY",
            "opening_minor": opening,
            "closing_minor": closing,
            "computed_minor": computed,
            "verified": balanced
            and computed == closing
            and all(line["kind"] != "unknown" and line["amount_minor"] != 0 for line in lines),
            "lines": lines,
        }


def _credit_kind(text: str) -> str:
    if "还款" in text:
        return "repayment"
    if "退款" in text or "退货" in text:
        return "refund"
    if "返还" in text or "调账" in text:
        return "adjustment"
    return "unknown"


def _debit_kind(text: str) -> str:
    if "调整" in text or "调账" in text:
        return "adjustment"
    if "利息" in text:
        return "interest"
    if "分期" in text:
        return "installment"
    return "expense"


def _details(rows: list[_Row], header: _Row) -> Iterable[_Row]:
    if header.table is None:
        raise ParseError("UNSUPPORTED_TEMPLATE")
    return (row for row in rows if row.table is header.table and row.number > header.number)


def _bocom(rows: list[_Row], period: _Period) -> dict:
    summary = _one(row for row in rows if len(row.cells) == 11 and _CNY.match(row.cells[0]))
    closing, opening, credits, spending, fees, interest = map(_yuan, summary.cells[::2])
    for row in rows:
        if len(row.cells) == 11 and row.cells[0].startswith("$"):
            if any(_minor(c.removeprefix("$")) for c in row.cells[::2]):
                raise ParseError("UNSUPPORTED_CURRENCY")
    headers = [
        row
        for row in rows
        if len(row.cells) == 7
        and "交易日期" in _compact(row.cells[1])
        and "入账金额" in _compact(row.cells[6])
    ]
    if not 1 <= len(headers) <= 2:
        raise ParseError("UNSUPPORTED_TEMPLATE")
    tables = {h.table for h in headers}
    if any(len(row.cells) == 7 and row.table not in tables for row in rows):
        raise ParseError("INVALID_GROUP")
    lines = []
    for header in headers:
        titles = [
            _compact(row.cells[0])
            for row in rows
            if row.number < header.number and len(row.cells) == 1 and row.cells[0].endswith("明细")
        ]
        if not titles or not titles[-1].startswith(("还款", "消费")):
            raise ParseError("INVALID_GROUP")
        credit = titles[-1].startswith("还款")
        for row in _details(rows, header):
            if len(row.cells) != 7:
                raise ParseError("INVALID_LINE")
            _, tx, posted, card, desc, original, booked = row.cells
            amount = _yuan(booked)
            currency = _compact(original)[:3]
            if not re.fullmatch("[A-Z]{3}", currency) or amount < 0:
                raise ParseError("INVALID_AMOUNT")
            text = _compact(desc)
            if credit:
                kind = _credit_kind(text)
            elif text.startswith(("消费商户分期", "消费扫码分期", "消费好商贷", "转账现金分期")):
                kind = "reference"
            else:
                kind = _debit_kind(text)
            sign = -1 if credit else 1
            lines.append(
                period.line(
                    row,
                    tx,
                    posted,
                    card,
                    desc,
                    sign * amount,
                    kind,
                    original_amount_minor=sign * _minor(_compact(original)[3:]),
                    original_currency=currency,
                )
            )
    debits = sum(s["amount_minor"] for s in lines if s["included"] and s["amount_minor"] > 0)
    paid = -sum(s["amount_minor"] for s in lines if s["amount_minor"] < 0)
    return period.result(
        "bocom", lines, opening, closing, debits == spending + fees + interest and paid == credits
    )


def _cmb(rows: list[_Row], period: _Period) -> dict:
    summary = _one(row for row in rows if len(row.cells) == 7 and _CNY.match(row.cells[1]))
    closing, opening, repaid, spending, refunded, interest = map(_yuan, summary.cells[1:])
    main = _one(row for row in rows if "bqyhje_img" in row.markers)
    if len(main.cells) != 5:
        raise ParseError("UNSUPPORTED_TEMPLATE")
    billed = _yuan(main.cells[2])
    header = _one(row for row in rows if "rmbbt_img" in row.markers)
    groups = {
        "还款": "repayment",
        "分期": "installment",
        "退款": "refund",
        "消费": "expense",
        "利息": "interest",
        "调整": "adjustment",
        "费用": "adjustment",
    }
    kind = None
    lines = []
    for row in rows:
        if row.number <= header.number:
            continue
        if len(row.cells) == 3 and not row.cells[0] and not row.cells[2]:
            kind = groups.get(row.cells[1])
        if len(row.cells) != 8:
            if any(_CNY.match(cell) for cell in row.cells):
                raise ParseError("INVALID_LINE")
            continue
        if not kind:
            raise ParseError("INVALID_GROUP")
        _, tx, posted, desc, booked, card, _region, original = row.cells
        amount = _yuan(booked)
        if (amount < 0) != (kind in ("repayment", "refund")):
            raise ParseError("INVALID_DIRECTION")
        actual = "interest" if kind == "installment" and "利息" in desc else kind
        lines.append(
            period.line(
                row,
                tx,
                posted,
                card,
                desc,
                amount,
                actual,
                original_amount_minor=_minor(original),
                original_currency=None,
            )
        )
    balanced = (
        billed == closing
        and repaid == -sum(s["amount_minor"] for s in lines if s["kind"] == "repayment")
        and refunded == -sum(s["amount_minor"] for s in lines if s["kind"] == "refund")
        and spending + interest == sum(s["amount_minor"] for s in lines if s["amount_minor"] > 0)
    )
    return period.result("cmb", lines, opening, closing, balanced)


def _ceb(rows: list[_Row], period: _Period) -> dict:
    def balance(prefix: str) -> int:
        field = _one(cell for row in rows for cell in row.cells if cell.startswith(prefix))
        return _minor(re.split("[:：]", field)[-1])

    opening = balance("上期欠款余额")
    closing = balance("本期欠款余额")
    header = _one(
        row
        for row in rows
        if len(row.cells) == 5 and "记账日" in row.cells[1] and "RMB" in row.cells[-1]
    )
    lines = []
    for row in _details(rows, header):
        if len(row.cells) != 5:
            raise ParseError("INVALID_LINE")
        tx, posted, card, desc, booked = row.cells
        amount = _minor(booked)
        kind = _credit_kind(desc) if amount < 0 else _debit_kind(desc)
        lines.append(period.line(row, tx, posted, card, desc, amount, kind))
    result = period.result("ceb", lines, opening, closing)
    # Keep the signed closing balance for reconciliation. A separately printed
    # payment amount can veto a suggestion, but must never change that balance.
    due = []
    for row in rows:
        for index, cell in enumerate(row.cells):
            label = re.fullmatch(r"(?:人民币)?本期应还款(?:额|金额)[:：]?(.*)", _compact(cell))
            if label:
                raw = label[1] or next((v for v in row.cells[index + 1:] if v), "")
                try:
                    due.append(_minor(_CNY.sub("", _compact(raw))))
                except ParseError:
                    due.append(None)
    if due:
        result["due_minor"] = due[0] if len(due) == 1 else None
    return result


def parse_statement(raw: bytes) -> dict:
    """Decode a single supplied original. Sender authentication belongs to the mail source."""
    try:
        rows = _rows(_body(raw))
        text = "".join(cell for row in rows for cell in row.cells)
        bank = _one(code for code, name in _BANKS.items() if f"{name}信用卡" in text)
        return {"bocom": _bocom, "cmb": _cmb, "ceb": _ceb}[bank](rows, _Period.read(rows))
    except ParseError:
        raise
    except (
        ValueError,
        TypeError,
        LookupError,
        AttributeError,
        OverflowError,
        RecursionError,
        MessageError,
        etree.LxmlError,
    ):
        raise ParseError("INVALID_EMAIL") from None
