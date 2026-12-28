"""Synthetic statements only. Archive entries and passwords never touch disk."""

import base64
import stat
import struct
import zipfile
from email.message import EmailMessage
from io import BytesIO

import pytest
import pyzipper
from mcp.server.fastmcp.exceptions import ToolError
from openpyxl import Workbook
from test_mcp_statements import call as call
from test_statement_parser import _BOCOM, _CEB, _CMB, _email
from test_statement_reconciliation import ROOT, _pull
from test_statement_reconciliation import api as api

from src.services.reconciliation.parser import MAX_STATEMENT_BYTES, ParseError, parse_statement
from src.services.reconciliation.uploads import parse_upload

CSV = (
    "日期时间,收支,金额,交易对方,商品说明,支付方式,备注,订单号\n"
    "2031-01-02 10:20:01,支出,12.34,文具店,钢笔,招商银行(1234),测试笔,TX-001\n"
    "2031-01-03 11:06:45,收入,7.99,工作室,稿费,零钱,测试收入,TX-002\n"
).encode()


def workbook():
    out = BytesIO()
    book = Workbook()
    for row in CSV.decode().splitlines():
        book.active.append(row.split(","))
    book.save(out)
    book.close()
    return out.getvalue()


def archive(*files, password=None):
    out = BytesIO()
    with pyzipper.AESZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:
        if password:
            z.setpassword(password.encode())
            z.setencryption(pyzipper.WZ_AES, nbits=256)
        for name, data in files:
            z.writestr(name, data)
    return out.getvalue()


def envelope(*files):
    msg = EmailMessage()
    msg.set_content('<a href="https://example.invalid/unused">download</a>', subtype="html")
    for name, data in files:
        msg.add_attachment(data, maintype="application", subtype="octet-stream", filename=name)
    return msg.as_bytes()


def reject(raw, name, code="INVALID_STATEMENT", password=None):
    with pytest.raises(ParseError) as caught:
        parse_upload(raw, name, password)
    assert str(caught.value) == code
    assert caught.value.__context__ is None


@pytest.mark.parametrize("body", [_BOCOM, _CEB, _CMB], ids=["bocom", "ceb", "cmb"])
def test_bank_templates_still_use_the_original_parser(body):
    raw = _email(body)
    assert parse_upload(raw, "original.EML") == parse_statement(raw)


def test_bank_logo_attachment_is_not_mistaken_for_a_table():
    msg = EmailMessage()
    msg.set_content(_CEB, subtype="html")
    msg.add_attachment(b"logo", maintype="image", subtype="png", filename="logo.png")
    assert parse_upload(msg.as_bytes(), "test.eml") == parse_statement(_email(_CEB))


@pytest.mark.parametrize("ext", ["CSV", "XLSX"])
def test_table_upload_uses_the_same_facts_directly_in_zip_or_in_mail(ext):
    name = f"合成明细.{ext}"
    data = CSV if ext == "CSV" else workbook()
    expected = parse_upload(data, name)
    assert expected["verified"] and len(expected["lines"]) == 2
    packed = archive((name, data))
    assert parse_upload(packed, "file.ZIP") == expected
    for mail in (envelope((name, data)), envelope(("附件.zip", packed))):
        assert parse_upload(mail, "mail.eml") == expected
        with pytest.raises(ParseError):
            parse_statement(mail)  # Automated mail intake must not import tables.


@pytest.mark.parametrize("attached", [False, True])
def test_zip_password_is_required_explicitly_and_errors_are_sanitized(attached, caplog):
    secret = " 密码-test "
    raw = archive(("synthetic.csv", CSV), password=secret)
    if attached:
        raw = envelope(("protected.zip", raw))
    filename = "test.eml" if attached else "test.zip"
    reject(raw, filename, "STATEMENT_PASSWORD_REQUIRED")
    reject(raw, filename, "INVALID_STATEMENT_PASSWORD", "incorrect-sentinel")
    assert parse_upload(raw, filename, secret) == parse_upload(CSV, "test.csv")
    assert secret not in caplog.text and "incorrect-sentinel" not in caplog.text


@pytest.mark.parametrize(
    "name",
    [
        "../table.csv",
        "/table.csv",
        "sub/file.csv",
        r"..\table.csv",
        "C:table.csv",
        "data.txt",
        "nested.zip",
    ],
)
def test_archive_requires_one_plain_table_filename(name):
    reject(archive((name, CSV)), "data.zip")


def test_rejects_multiple_files_symlinks_and_disguised_archives():
    reject(archive(), "data.zip")
    reject(archive(("a.csv", CSV), ("b.xlsx", CSV)), "data.zip")
    reject(archive(("a.csv", CSV), ("notice.txt", b"note")), "data.zip")
    reject(archive(("a.csv", archive(("inner.csv", CSV)))), "data.zip")
    reject(archive(("a.xlsx", archive(("inner.csv", CSV)))), "data.zip")
    out = BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        link = zipfile.ZipInfo("link.csv")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        z.writestr(link, CSV)
    reject(out.getvalue(), "data.zip")


def test_rejects_oversize_content_and_unreliable_archive_lengths():
    large = b" " * (MAX_STATEMENT_BYTES + 1)
    reject(large, "data.csv")
    reject(archive(("big.csv", large)), "data.zip")
    reject(archive(("tiny.csv", b"x" * 100_000)), "data.zip")
    # A valid table prefix and matching checksum must not hide truncated rows.
    data = bytearray(archive(("fake.csv", CSV + CSV)))
    header = data.index(b"PK\x01\x02")
    struct.pack_into("<I", data, header + 16, zipfile.crc32(CSV))
    struct.pack_into("<I", data, header + 24, len(CSV))
    reject(bytes(data), "data.zip")
    reject(b"PK\x03\x04" + b"PK\x05\x06", "bad.zip")


def test_rejects_ambiguous_mail_excess_depth_and_links_without_attachments():
    reject(envelope(), "mail.eml")
    reject(envelope(("a.csv", CSV), ("b.csv", CSV)), "mail.eml")
    reject(envelope(("a.csv", CSV), ("a.pdf", b"other")), "mail.eml")
    reject(b"", "mail.eml")
    reject(b"Content-Type: message/rfc822\r\n\r\n" * 9 + envelope(("a.csv", CSV)), "mail.eml")
    reject(envelope(*[(f"{n}.csv", CSV) for n in range(64)]), "mail.eml")
    reject(CSV, "unsupported.xls")
    reject(b"not a table", "table.csv")


@pytest.mark.parametrize("kind", ["eml", "csv", "xlsx", "zip"])
def test_mcp_manual_formats_and_exact_transaction_time_bounds(call, api, kind):
    raw = {
        "csv": CSV,
        "xlsx": workbook(),
        "zip": archive(("test.csv", CSV)),
        "eml": envelope(("test.csv", CSV)),
    }[kind]
    args = {} if kind == "eml" else {"file_type": kind}
    result = call("upload_statement", content_base64=base64.b64encode(raw).decode(), **args)
    assert result["verified"] and result["total"] == 2
    bounds = {
        "statement_id": result["id"],
        "date_from": "2031-01-02",
        "time_from": "10:20:01",
        "date_to": "2031-01-03",
        "time_to": "11:06:44",
    }
    page = call("get_statement", **bounds)
    assert page["filtered_total"] == 1
    (line,) = page["lines"]
    assert line["time"] == "10:20:01" and line["binding_key"]
    assert call("get_statement", **dict(bounds, time_from="10:20:02"))["filtered_total"] == 0
    assert call("get_statement", **dict(bounds, time_to="11:06:45"))["filtered_total"] == 2
    with pytest.raises(ToolError, match="DATE_FILTER_REQUIRES_STATEMENT_LINES"):
        call("get_statement", **bounds, ledger_only=True)
    with pytest.raises(ToolError, match="INVALID_DATE_RANGE"):
        call("get_statement", **bounds, date_field="posted")
    with pytest.raises(ToolError):
        call("get_statement", **dict(bounds, time_to="24:00:00"))
    assert not _pull(api[0])


def test_mcp_defers_protected_upload_to_web_and_keeps_secrets_out_of_logs(call, api, caplog):
    client = api[0]
    secret = "synthetic-only-sentinel"
    raw = archive(("test.csv", CSV), password=secret)
    with pytest.raises(ToolError, match="STATEMENT_PASSWORD_REQUIRED.*BeeCount Web"):
        call("upload_statement", file_type="zip", content_base64=base64.b64encode(raw).decode())
    assert not call("list_statements")["items"]
    files = {"file": ("private.zip", raw, "application/zip")}
    for password, status in (("incorrect-sentinel", 422), (secret, 200)):
        result = client.post(ROOT + "/uploads", files=files, data={"password": password})
        assert result.status_code == status
        assert password not in str(result.request.url) + result.text + caplog.text
    assert len(call("list_statements")["items"]) == 1
    assert not _pull(client)
