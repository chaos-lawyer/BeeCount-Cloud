"""Read one IMAPS folder without changing flags or fetching new arrivals mid-poll."""

import base64
import imaplib
import re
import ssl
from collections.abc import Iterator
from contextlib import contextmanager, suppress

from .parser import MAX_STATEMENT_BYTES


class MailboxAuthError(Exception):
    """The server rejected the supplied login."""


class _Transport(imaplib.IMAP4_SSL):
    def read(self, size: int) -> bytes:
        # imaplib normally allocates the literal before returning control to us.
        if size > MAX_STATEMENT_BYTES:
            raise OSError("Oversized IMAP literal")
        return super().read(size)

    def _log(self, line: str) -> None:
        # Do not retain LOGIN or response text in imaplib's debug command ring.
        pass


@contextmanager
def _safe() -> Iterator[None]:
    try:
        yield
    except (imaplib.IMAP4.error, OSError, ValueError, TypeError, IndexError):
        # imaplib includes raw replies in exceptions. Only expose a stable error.
        raise OSError("IMAP transport or protocol failure") from None


def _quoted(text: str) -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _folder_name(folder: str) -> str:
    # IMAP modified UTF-7. Printable ASCII stays literal, except '&'.
    def encode(match: re.Match[str]) -> str:
        text = match.group()
        if text == "&":
            return "&-"
        data = base64.b64encode(text.encode("utf-16-be"), altchars=b"+,")
        return "&" + data.decode("ascii").rstrip("=") + "-"

    return _quoted(re.sub(r"&|[^ -~]+", encode, folder))


def _number(data: bytes) -> int:
    if not re.fullmatch(rb"[1-9][0-9]{0,9}", data) or int(data) > 0xFFFFFFFF:
        raise ValueError
    return int(data)


def _ok(response: tuple) -> list:
    status, data = response
    if status != "OK" or not data:
        raise ValueError
    return data


class Mailbox:
    def __init__(self, client: imaplib.IMAP4_SSL):
        self._client = client
        self.validity = _number(client.response("UIDVALIDITY")[1][-1])
        self.uidnext = _number(client.response("UIDNEXT")[1][-1])

    def uids(self, after: int) -> list[int]:
        # An IMAP sequence range is inclusive *in both directions*.
        if after >= self.uidnext - 1:
            return []
        with _safe():
            span = f"{max(after, 0) + 1}:{self.uidnext - 1}"
            rows = _ok(self._client.uid("SEARCH", "UID", span))
            found = {_number(uid) for row in rows for uid in bytes.split(row)}
            return sorted(uid for uid in found if after < uid < self.uidnext)

    def _fetch(self, uid: int, query: str) -> tuple[bytes, list[bytes]] | None:
        parts = _ok(self._client.uid("FETCH", str(uid), query))
        if parts == [None]:  # tagged OK, no FETCH response: expunged
            return None
        # The server may put UID after a literal, in imaplib's trailing bytes.
        header = b" ".join(p[0] if isinstance(p, tuple) else p for p in parts)
        if re.findall(rb"\bUID (\d+)\b", header, re.I) != [str(uid).encode("ascii")]:
            raise ValueError
        return header, [p[1] for p in parts if isinstance(p, tuple)]

    def fetch(self, uid: int) -> bytes | None:
        with _safe():
            if not isinstance(uid, int) or not 0 < uid < self.uidnext:
                raise ValueError
            meta = self._fetch(uid, "(UID RFC822.SIZE)")
            if meta is None:
                return None
            (raw_size,) = re.findall(rb"\bRFC822\.SIZE (\d+)\b", meta[0], re.I)
            size = int(raw_size)
            if size > MAX_STATEMENT_BYTES:
                return None
            if size == 0:
                return b""
            data = self._fetch(uid, f"(UID BODY.PEEK[]<0.{size}>)")
            if data is None:
                return None
            header, (body,) = data
            if len(body) != size or not re.search(rb"\bBODY\[\](?:<0>)? \{\d+\}", header, re.I):
                raise ValueError
            return body


@contextmanager
def open_mailbox(host: str, username: str, password: str, folder: str) -> Iterator[Mailbox]:
    with _safe():
        if any(
            not item or re.search(r"[\r\n\x00]", item)
            for item in (host, username, password, folder)
        ):
            raise ValueError
        client = _Transport(host, 993, ssl_context=ssl.create_default_context(), timeout=20)
    try:
        with _safe():
            client.debug = 0
            try:
                _ok(client.login(_quoted(username), password))
            except imaplib.IMAP4.abort:
                raise
            except imaplib.IMAP4.error as exc:
                if (
                    str(exc).startswith("LOGIN command error: BAD")
                    or "UNAVAILABLE" in client.untagged_responses
                ):
                    raise
                raise MailboxAuthError("IMAP login rejected") from None
            _ok(client.select(_folder_name(folder), readonly=True))
            box = Mailbox(client)
        yield box
    finally:
        try:
            client.logout()
        except (imaplib.IMAP4.error, OSError):
            with suppress(OSError):
                client.shutdown()
