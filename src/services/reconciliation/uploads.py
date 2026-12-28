"""Manual statement files only. Automatic IMAP intake keeps its bank-only parser."""

import re
import stat
import struct
from io import BytesIO
from pathlib import PurePath
from zipfile import ZIP_DEFLATED, ZIP_STORED, is_zipfile

import pyzipper

from .parser import MAX_STATEMENT_BYTES, ParseError, _mime_parts, parse_statement
from .tabular import parse_tabular

_TABLES = {".csv", ".xlsx"}
_INVALID = "INVALID_STATEMENT"
_REQUIRED = "STATEMENT_PASSWORD_REQUIRED"
_BAD_PASSWORD = "INVALID_STATEMENT_PASSWORD"


def _extension(name: str) -> str:
    # Archive entries must be plain filenames, including on Windows.
    if not name or re.search(r"[/\\:\x00-\x1f]", name):
        raise ParseError(_INVALID)
    return PurePath(name).suffix.lower()


def _attachment(raw: bytes) -> tuple[bytes, str] | None:
    files = []
    for part, _ in _mime_parts(raw):
        name = part.get_filename()
        content_type = part.get_content_type()
        if part.get_content_disposition() == "attachment" or (
            not content_type.startswith("image/")
            and (name or content_type not in {"text/plain", "text/html"})
        ):
            files.append((part, name))
    # Leave bank HTML, forwarding covers and logo attachments to the existing
    # parser unless a tabular file has actually been supplied.
    if not any((name or "").lower().endswith((".csv", ".xlsx", ".zip")) for _, name in files):
        return None
    if len(files) != 1:
        raise ParseError(_INVALID)
    part, name = files[0]
    extension = _extension(name or "")
    if extension not in _TABLES | {".zip"}:
        raise ParseError(_INVALID)
    data = part.get_payload(decode=True)
    if part.defects or not isinstance(data, bytes) or not 0 < len(data) <= MAX_STATEMENT_BYTES:
        raise ParseError(_INVALID)
    return data, extension


def _unpack(raw: bytes, password: str | None) -> tuple[bytes, str]:
    # Bound the central directory *before* pyzipper builds a ZipInfo per entry.
    # A single small file does not need ZIP64, split volumes or an executable prefix.
    end = raw.rfind(b"PK\x05\x06")
    if end < 0 or not raw.startswith(b"PK\x03\x04"):
        raise ParseError(_INVALID)
    disk, start, here, total, size, offset, comment = struct.unpack_from("<4H2IH", raw, end + 4)
    if (
        (disk, start, here, total) != (0, 0, 1, 1)
        or size > 65536
        or offset + size != end
        or end + 22 + comment != len(raw)
        or raw[end - 20 : end - 16] == b"PK\x06\x07"
    ):
        raise ParseError(_INVALID)

    with pyzipper.AESZipFile(BytesIO(raw)) as archive:
        (entry,) = archive.infolist()
        extension = _extension(entry.orig_filename)
        if (
            extension not in _TABLES
            or entry.header_offset != 0
            or entry.external_attr & 0x10
            or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)
            or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
            or not 0 < entry.compress_size <= len(raw)
            or not 0 < entry.file_size <= min(MAX_STATEMENT_BYTES, 200 * entry.compress_size)
        ):
            raise ParseError(_INVALID)
        encrypted = bool(entry.flag_bits & 1)
        if encrypted and not password:
            raise ParseError(_REQUIRED)
        pwd = password.encode("utf-8") if encrypted and password else None
        # ZipExtFile truncates output at the declared size. Allow one extra byte
        # to detect understated sizes without ever doing an unbounded read.
        expected = entry.file_size
        entry.file_size += 1
        try:
            with archive.open(entry, pwd=pwd) as stream:
                data = stream.read(expected + 1)
        except RuntimeError as error:
            if encrypted and str(error).startswith("Bad password"):
                raise ParseError(_BAD_PASSWORD) from None
            raise
        if len(data) != expected:
            raise ParseError(_INVALID)
        return data, extension


def parse_upload(raw: bytes, filename: str, password: str | None = None) -> dict:
    """Stage one supplied statement. Never fetch links, write files or try other passwords."""
    if not 0 < len(raw) <= MAX_STATEMENT_BYTES:
        raise ParseError(_INVALID)
    code = _INVALID
    try:
        extension = _extension(filename)
        if extension == ".eml":
            attachment = _attachment(raw)
            if attachment is None:
                return parse_statement(raw)
            raw, extension = attachment
        if extension == ".zip":
            raw, extension = _unpack(raw, password)
        if extension not in _TABLES or (extension == ".csv" and is_zipfile(BytesIO(raw))):
            raise ParseError(_INVALID)
        return parse_tabular(raw, extension)
    except ParseError as error:
        if str(error) in {_REQUIRED, _BAD_PASSWORD}:
            code = str(error)
    except Exception:
        # MIME, ZIP and spreadsheet library errors may contain private filenames
        # or imported content. Raise outside the handler to drop the exception chain.
        pass
    raise ParseError(code)
