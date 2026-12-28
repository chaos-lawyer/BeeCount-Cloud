"""Strict CNY statements from Alipay, WeChat Pay and explicit cash-flow tables."""

from __future__ import annotations

import csv
import hashlib
import io
import re
import unicodedata
import zipfile
from collections.abc import Generator, Iterator
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from .parser import _PRIVACY, MAX_STATEMENT_BYTES, Line, ParseError

_NAMES = {"alipay": "支付宝", "wechat": "微信支付", "generic": "通用收支"}
_MAX_ROWS, _MAX_COLS = 10_000, 64
_MAX_EXPANDED = 20 * 1024 * 1024
_BEIJING = timezone(timedelta(hours=8))
_Row = tuple[int, list[str]]


def _compact(value: str) -> str:
    return "".join(value.casefold().split())


def _cell(value: str) -> str:
    if len(value) > 4096 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", value):
        raise ParseError("INVALID_CELL")
    return unicodedata.normalize("NFKC", value).strip().strip("\ufeff").strip()


def _csv(raw: bytes) -> Generator[_Row, None, None]:
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeError:
        if raw.startswith(b"\xef\xbb\xbf"):
            raise ParseError("INVALID_CHARSET") from None
        text = raw.decode("gb18030")
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    for row in reader:
        yield reader.line_num, row


def _excel_cell(cell: Any) -> str:
    value = cell.value
    if value is None:
        return ""
    if cell.data_type in {"f", "e", "b"}:
        raise ParseError("INVALID_CELL")
    if isinstance(value, datetime):
        if value.time() == time.min and not re.search("[hs]", cell.number_format, re.I):
            return value.date().isoformat()
        return value.isoformat()
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, (int, float)):
        # Excel does not retain long numeric IDs accurately. Treat them as missing
        # rather than hashing a rounded order number or guessing a card suffix.
        if abs(value) >= 10**15:
            return ""
        return str(int(value)) if value == int(value) else str(value)
    if not isinstance(value, str):
        raise ParseError("INVALID_CELL")
    return value


def _xlsx(raw: bytes) -> Generator[_Row, None, None]:
    from openpyxl import load_workbook

    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        parts = archive.infolist()
        if (
            len(parts) > 128
            or len(set(archive.namelist())) != len(parts)
            or sum(part.file_size for part in parts) > _MAX_EXPANDED
        ):
            raise ParseError("WORKBOOK_LIMIT")
        for part in parts:
            if (
                part.flag_bits & 1
                or part.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                or part.filename.lower().endswith(".bin")
            ):
                raise ParseError("INVALID_WORKBOOK")
            if part.filename.endswith((".xml", ".rels")):
                xml = archive.read(part).replace(b"\0", b"")
                if b"<!DOCTYPE" in xml or b"<!ENTITY" in xml:
                    raise ParseError("INVALID_WORKBOOK")

    book = load_workbook(io.BytesIO(raw), read_only=True, data_only=False, keep_links=False)
    try:
        if len(book.worksheets) != 1 or len(book.sheetnames) != 1:
            raise ParseError("AMBIGUOUS_SHEETS")
        sheet = book.worksheets[0]
        if (sheet.max_row or 0) > _MAX_ROWS or (sheet.max_column or 0) > _MAX_COLS:
            raise ParseError("WORKBOOK_LIMIT")
        # Do not let a false worksheet dimension hide rows or formula cells.
        sheet.reset_dimensions()
        for number, row in enumerate(sheet.iter_rows(), 1):
            if len(row) > _MAX_COLS or number > _MAX_ROWS:
                raise ParseError("WORKBOOK_LIMIT")
            yield number, [_excel_cell(cell) for cell in row]
    finally:
        book.close()


_ALIASES = {
    "date": "日期时间 日期 交易日期 交易时间 交易创建时间 发生时间 记账日期 datetime date timestamp transactiondate transactiontime happenedat",
    "time": "时间 时刻 time",
    "direction": "收/支 收支 收支类型 收支方向 收入/支出 direction flow type income/expense",
    "amount": "金额 金额(元) 交易金额 交易金额(元) 金额(人民币) amount amount(cny) amountcny",
    "currency": "币种 货币 货币代码 currency currencycode",
    "party": "交易对方 对方 商户 商家 商户名称 counterparty merchant payee",
    "item": "商品 商品说明 商品名称 摘要 说明 交易说明 description product item productdescription",
    "note": "备注 附言 note notes memo remark remarks",
    "method": "收/付款方式 收付款方式 付款方式 支付方式 支付渠道 账户 paymentmethod paymentchannel payment account",
    "status": "当前状态 交易状态 状态 支付状态 status transactionstatus",
    "category": "交易分类 交易类型 分类 类别 类型 category transactiontype",
    "order": "交易订单号 交易单号 交易号 订单号 订单编号 订单id orderid orderno ordernumber transactionid",
    # Merchant order numbers are not a unique platform identifier. Redact only.
    "merchant_order": "商家订单号 商户单号 商户订单号 merchantorderid merchantorderno",
}
_COLUMNS = {alias: field for field, aliases in _ALIASES.items() for alias in aliases.split()}
_FOOTER = re.compile(
    r"^(?:[-=*─]{3,}.*|(?:合计|总计|共计|共\d+笔(?:记录|交易)?|已?收入|已?支出|中性交易|不计收支|未分类|交易总笔数|交易笔数|"
    r"导出时间|导出日期|说明|温馨提示|\*?注|备注)(?:[:(\d].*)?|\d+[.、].*|endofreport)$",
    re.I,
)


def _header(cells: list[str], preamble: set[str]) -> tuple[str, dict[str, int]] | None:
    labels = [_compact(c).replace("_", "").replace("-", "") for c in cells]
    known = [(_COLUMNS[c], i) for i, c in enumerate(labels) if c in _COLUMNS]
    at = dict(known)
    if not {"direction", "amount"} <= at.keys() or not {"date", "time"} & at.keys():
        return None
    if len(known) != len(at) or not {"party", "item", "note"} & at.keys():
        raise ParseError("AMBIGUOUS_HEADER")
    if "date" not in at:
        at["date"] = at.pop("time")
    tags = set(labels)
    sources = preamble.copy()
    if (
        tags & {"交易订单号", "收/付款方式"}
        or {"交易分类", "商品说明", "交易时间"} <= tags
        or {"交易创建时间", "交易号", "交易来源地"} <= tags
    ):
        sources.add("alipay")
    if tags & {"交易单号", "当前状态"} or {"交易类型", "商品", "交易时间"} <= tags:
        sources.add("wechat")
    if len(sources) > 1:
        raise ParseError("AMBIGUOUS_HEADER")
    return next(iter(sources), "generic"), at


_DATE = re.compile(
    r"([0-9]{4})([-/.])([0-9]{1,2})\2([0-9]{1,2})"
    r"(?:[ T]([0-9]{1,2}:[0-9]{2}(?::[0-9]{2}(?:\.0{1,6})?)?)(Z|[+-][0-9]{2}:[0-9]{2})?)?"
)
_MONEY = re.compile(
    r"([+-]?)(?:¥|CNY|RMB)?([0-9]{1,12}|[0-9]{1,3}(?:,[0-9]{3}){1,3})(?:\.([0-9]{1,2}))?元?",
    re.I,
)


def _when(day: str, clock: str) -> tuple[str, str | None]:
    raw = day.replace("年", "-").replace("月", "-").replace("日", "")
    match = _DATE.fullmatch(f"{raw} {clock}" if clock else raw)
    if not match:
        raise ParseError("INVALID_DATE")
    year, _, month, number, value, offset = match.groups()
    local_day = date(int(year), int(month), int(number))
    if not 1900 <= local_day.year <= 9998:
        raise ParseError("INVALID_DATE")
    if not value:
        return local_day.isoformat(), None
    if offset and offset != "Z" and int(offset[-2:]) >= 60:
        raise ParseError("INVALID_DATE")
    if value[1] == ":":
        value = "0" + value
    t = time.fromisoformat(value + (offset or ""))
    stamp = datetime.combine(local_day, t)
    if t.tzinfo is not None:
        stamp = stamp.astimezone(_BEIJING)
    return stamp.date().isoformat(), stamp.time().isoformat()


def _amount(raw: str) -> int:
    match = _MONEY.fullmatch(re.sub(r"^(¥|CNY|RMB) +", r"\1", raw, flags=re.I))
    if not match:
        raise ParseError("INVALID_AMOUNT")
    sign, whole, fraction = match.groups()
    amount = int(whole.replace(",", "")) * 100 + int((fraction or "").ljust(2, "0"))
    return -amount if sign == "-" else amount


_REFERENCE = {
    "不计收支",
    "不计入收支",
    "不计",
    "中性交易",
    "中性",
    "其他",
    "/",
    "-",
    "neutral",
    "excluded",
}
_INCOME = {"收入", "收", "入账", "收入款", "income", "credit", "in"}
_EXPENSE = {"支出", "支", "付款", "消费", "expense", "debit", "out"}
_REFUND = {"退款", "退货退款", "refund", "refunded"}
_INACTIVE = re.compile(
    r"^(?:(?:交易|订单|支付|付款|收款|退款|转账)?(?:已)?(?:关闭|取消|失败|撤销|过期|作废|退回|拒绝)|"
    r"未支付|等待付款|等待对方付款|待支付|待付款|待收款|(?:交易|支付|退款)?处理中|"
    r"pending|cancelled|canceled|closed|failed|void)$"
)
_SUCCESS = re.compile(
    r"^(?:交易成功|交易完成|支付成功|付款成功|收款成功|充值成功|提现成功|转账成功|转账完成|还款成功|"
    r"已支付|已付款|已收款|已转账|对方已收钱|已收钱|已存入零钱(?:通)?|已转入零钱(?:通)?|已转入银行卡|"
    r"已入账|已到账|已领取|已完成|已成功|成功|正常|已到账零钱|已入账零钱|已到帐|已到账银行卡|"
    r"(?:已|已部分|部分|已全额|全额)?退款(?:成功|已到账|完成)?(?:\(¥?[0-9,.]+\))?|"
    r"success|successful|completed|paid|settled|refunded)$"
)
_TRANSFER = re.compile(
    r"转账|提现|还款|信用卡还贷|理财|(?:余额宝|零钱通|银行卡|账户|余额|零钱)(?:转入|转出)|"
    r"(?:账户|余额|零钱|钱包)充值|^充值$|(?:^|\W)(?:transfer|withdrawal|repayment|top[ -]?up)(?:\W|$)",
    re.I,
)
_REFUND_LABEL = re.compile(r"退款|退货|退费|\brefund(?:ed)?\b", re.I)


def _kind(fields: dict[str, str]) -> str:
    direction = _compact(fields["direction"])
    status = _compact(fields.get("status", ""))
    if _INACTIVE.fullmatch(status) or direction in _REFERENCE:
        return "reference"
    labels = (
        direction,
        fields.get("category", ""),
        fields.get("item", "") or fields.get("note", ""),
    )
    if any(_TRANSFER.search(label) for label in labels):
        return "reference"
    if status not in {"", "/", "-"} and not _SUCCESS.fullmatch(status):
        raise ParseError("UNKNOWN_STATUS")
    if direction in _EXPENSE:
        # The original purchase can say 已退款. Only the separate inflow is a refund.
        return "expense"
    if direction in _REFUND:
        return "refund"
    if direction in _INCOME:
        return "refund" if any(_REFUND_LABEL.search(s) for s in (*labels, status)) else "income"
    raise ParseError("UNKNOWN_DIRECTION")


# Only known channel names survive, never a raw account field or cardholder name.
_BANK = re.compile(
    r"(?:中国)?(工商银行|农业银行|建设银行|邮政储蓄银行|邮储银行|招商银行|交通银行|中信银行|"
    r"光大银行|华夏银行|民生银行|广发银行|平安银行|兴业银行|浦发银行|上海浦东发展银行|浙商银行|"
    r"渤海银行|恒丰银行|宁波银行|南京银行|上海银行|北京银行|江苏银行|网商银行|微众银行|"
    r"杭州银行|长沙银行|广州银行|成都银行|中国银行)"
)
_CHANNEL = re.compile(
    r"零钱通|零钱|余额宝|余额|花呗|亲属卡|信用卡|储蓄卡|借记卡|银行卡|数字人民币|现金|"
    r"微信支付|支付宝|白条|\b(?:cash|credit card|debit card|bank card|wallet|bank)\b",
    re.I,
)
_CARD_NUMBER = re.compile(r"(?<![0-9])(?:[0-9]{8,15}|[0-9]{0,8}[*xX•]{2,})?([0-9]{4})(?![0-9*])")
_PII = re.compile(
    r"[\w.+-]+@[\w.-]+|(?:姓名|户名|用户名|支付宝账号|微信号|订单号|交易号|交易单号|账号|卡号)\s*:?\s*[^\s,;]+",
    re.I,
)


def _binding(value: str) -> tuple[str, str]:
    compact = re.sub(r"(?<=[0-9*])[ -]+(?=[0-9*])", "", value)
    compact = re.sub(r"(?<![0-9])1[0-9]{2}[*xX]{4}[0-9]{4}(?![0-9])", "", compact)
    compact = compact.replace("支付宝余额", "余额").replace("微信支付零钱", "零钱")
    banks = _BANK.findall(compact)
    channels = _CHANNEL.findall(compact)
    is_card = banks or re.search(r"卡|尾号|末四位|card|bank", compact, re.I)
    tails = _CARD_NUMBER.findall(compact) if is_card or _CARD_NUMBER.fullmatch(compact) else []
    if len(tails) > 1 or len(set(banks)) > 1:
        raise ParseError("AMBIGUOUS_ACCOUNT")
    tail = tails[0] if tails else ""
    if banks:
        channel = banks[0]
    elif channels:
        channel = channels[0]
    else:
        channel = "银行卡" if tail else "未指定账户"
    return (f"{channel}({tail})" if tail else channel), tail


def _line(number: int, fields: dict[str, str]) -> Line:
    if _compact(fields.get("currency", "cny")) not in {"cny", "rmb", "人民币", "元", "¥"}:
        raise ParseError("UNSUPPORTED_CURRENCY")
    day, clock = _when(fields["date"], fields.get("time", ""))
    kind = _kind(fields)
    amount = _amount(fields["amount"])
    if kind != "reference" and (not amount or (amount < 0 and kind != "expense")):
        raise ParseError("INVALID_AMOUNT")
    inflow = kind in {"income", "refund"} or _compact(fields["direction"]) in _INCOME
    key, tail = _binding(fields.get("method", ""))
    identifiers = [fields.get(field, "") for field in ("order", "merchant_order")]

    def safe(field: str) -> str:
        value = fields.get(field, "")
        if value in {"", "/", "-", "--"}:
            return ""
        for code in identifiers:
            if code and code not in {"/", "-"}:
                value = value.replace(code, "[已隐藏]")
        return " ".join(_PRIVACY.sub("[已隐藏]", _PII.sub("[已隐藏]", value)).split())

    party, item, note = map(safe, ("party", "item", "note"))
    description = " / ".join(dict.fromkeys(filter(None, (party, item)))) or note
    if not description:
        description = safe("category") or ("其他" if kind == "reference" else "")
    if not description or max(len(note), len(description)) > 1024:
        raise ParseError("INVALID_LINE")
    result: Line = {
        "source_row": number,
        "date": day,
        "posted": day,
        "time": clock,
        "binding_key": key,
        "last4": tail,
        "description": description,
        "note": note or description,
        "amount_minor": -abs(amount) if inflow else abs(amount),
        "kind": kind,
        "included": kind != "reference",
    }
    order = identifiers[0]
    if (
        order.casefold() not in {"", "无", "null", "n/a"}
        and "*" not in order
        and not re.fullmatch(r"[-/*—_]+|0+|[+-]?[0-9.]+[Ee][+-]?[0-9]+", order)
    ):
        if len(order) > 256:
            raise ParseError("INVALID_ORDER_ID")
        result["external_id"] = hashlib.sha256(order.encode()).hexdigest()
    return result


def _parse(rows: Iterator[_Row]) -> dict:
    sources: set[str] = set()
    header = None
    footer = False
    lines: list[Line] = []
    for number, raw in rows:
        if number > _MAX_ROWS or len(raw) > _MAX_COLS:
            raise ParseError("TABLE_LIMIT")
        cells = [_cell(c) for c in raw]
        if not any(cells):
            continue
        if not header:
            if number > 64:
                raise ParseError("UNSUPPORTED_TEMPLATE")
            header = _header(cells, sources)
            if header:
                width = len(cells)
                while not cells[width - 1]:
                    width -= 1
            else:
                title = _compact(cells[0])
                if title.startswith(("支付宝", "alipay")):
                    sources.add("alipay")
                if title.startswith(("微信支付", "wechatpay")):
                    sources.add("wechat")
            continue
        nonempty = [c for c in cells if c]
        if len(nonempty) == 1 and _FOOTER.fullmatch(_compact(nonempty[0])):
            footer = True
            continue
        if footer or any(cells[width:]) or any(c.startswith("=") for c in cells):
            raise ParseError("INVALID_ROW")
        code, columns = header
        values = {name: cells[i] if i < len(cells) else "" for name, i in columns.items()}
        lines.append(_line(number, values))
    if not header:
        raise ParseError("UNSUPPORTED_TEMPLATE")
    code = header[0]
    active = [line for line in lines if line["included"]]
    if not active:
        raise ParseError("NO_TRANSACTIONS")
    seen = set()
    for line in active:
        if "external_id" in line:
            key = line["external_id"], line["amount_minor"] > 0
            if key in seen:
                raise ParseError("DUPLICATE_ORDER")
            seen.add(key)
    if len({line["binding_key"] for line in active}) > 100:
        raise ParseError("ACCOUNT_LIMIT")
    days = [line["date"] for line in lines]
    start, end = min(days), max(days)
    if (date.fromisoformat(end) - date.fromisoformat(start)).days > 366:
        raise ParseError("PERIOD_LIMIT")
    return {
        "format": "table",
        "bank_code": code,
        "bank": _NAMES[code],
        "parser_version": f"{code}-1",
        "period_start": start,
        "period_end": end,
        "currency": "CNY",
        "opening_minor": None,
        "closing_minor": None,
        "computed_minor": None,
        "verified": True,
        "income_minor": -sum(line["amount_minor"] for line in active if line["amount_minor"] < 0),
        "expense_minor": sum(line["amount_minor"] for line in active if line["amount_minor"] > 0),
        "lines": lines,
    }


def parse_tabular(raw: bytes, extension: str) -> dict:
    if not raw or len(raw) > MAX_STATEMENT_BYTES:
        raise ParseError("INVALID_TABLE_SIZE")
    if extension not in (".csv", ".xlsx"):
        raise ParseError("UNSUPPORTED_TEMPLATE")
    rows = _csv(raw) if extension == ".csv" else _xlsx(raw)
    try:
        return _parse(rows)
    except Exception as exc:
        # Library exceptions can embed private cells. Leave the exception handler
        # before raising, so even __context__ does not retain decoded input.
        code = str(exc) if isinstance(exc, ParseError) else "INVALID_TABLE"
    finally:
        rows.close()
    raise ParseError(code)
