"""Exercise real imaplib commands and reply decoding with an in-memory socket."""

import imaplib
import io
import ssl
import traceback
from unittest.mock import Mock

import pytest

from src.services.reconciliation.imap_client import MailboxAuthError, open_mailbox
from src.services.reconciliation.parser import MAX_STATEMENT_BYTES

CAPABILITY = b"* OK ready\r\n* CAPABILITY IMAP4rev1\r\nA0 OK ready\r\n"
LOGIN = CAPABILITY + b"A1 OK logged in\r\n"
EXAMINE = LOGIN + (
    b"* 4 EXISTS\r\n* OK [UIDVALIDITY 101] valid\r\n"
    b"* OK [UIDNEXT 42] next\r\nA2 OK [READ-ONLY] examined\r\n"
)
ACCOUNT = ("example.test", "tester@example.test", "synthetic-pass", "INBOX")


@pytest.fixture
def server(monkeypatch):
    def install(reply):
        socket = Mock()
        socket.makefile.return_value = io.BytesIO(reply + b"* BYE bye\r\n")

        def connect(client, timeout):
            assert (client.host, client.port) == ("example.test", 993)
            assert 0 < timeout <= 30
            assert client.ssl_context.verify_mode == ssl.CERT_REQUIRED
            assert client.ssl_context.check_hostname
            return socket

        monkeypatch.setattr(imaplib, "Int2AP", lambda n: b"A")
        monkeypatch.setattr(imaplib.IMAP4_SSL, "_create_socket", connect)
        return socket

    return install


def test_read_only_uid_search_and_bounded_partial_fetch(server, capsys):
    raw = b"Subject: private\r\n\r\n\xff\r\n"
    size = str(len(raw)).encode()
    socket = server(
        EXAMINE
        + b"* SEARCH 42 41 6 8 41 4\r\nA3 OK found\r\n"
        + b"* 2 FETCH (UID 8 RFC822.SIZE "
        + size
        + b")\r\nA4 OK size\r\n"
        + b"* 2 FETCH (BODY[]<0> {"
        + size
        + b"}\r\n"
        + raw
        + b" UID 8)\r\nA5 OK body\r\n"
    )
    with open_mailbox(*ACCOUNT[:3], '收件箱/信用卡账单 & "QA"') as box:
        assert (box.validity, box.uidnext) == (101, 42)
        assert box.uids(41) == box.uids(45) == []
        assert box.uids(6) == [8, 41]
        assert box.fetch(8) == raw
    commands = [call.args[0].split(b" ", 1)[1] for call in socket.sendall.call_args_list]
    assert commands[0] == b"CAPABILITY\r\n"
    assert commands[1].startswith(b"LOGIN ")
    assert commands[2:] == [
        b'EXAMINE "&ZTZO9nux-/&T+F1KFNhjSZTVQ- &- \\"QA\\""\r\n',
        b"UID SEARCH UID 7:41\r\n",
        b"UID FETCH 8 (UID RFC822.SIZE)\r\n",
        b"UID FETCH 8 (UID BODY.PEEK[]<0." + size + b">)\r\n",
        b"LOGOUT\r\n",
    ]
    socket.close.assert_called_once()
    assert capsys.readouterr() == ("", "")


def test_empty_expunged_and_oversized(server):
    socket = server(
        EXAMINE
        + b"* SEARCH\r\nA3 OK empty\r\n"
        + b"A4 OK missing\r\n"
        + f"* 1 FETCH (UID 9 RFC822.SIZE {MAX_STATEMENT_BYTES + 1})\r\nA5 OK size\r\n".encode()
        + b"* 1 FETCH (UID 10 RFC822.SIZE 17)\r\nA6 OK size\r\nA7 OK removed\r\n"
    )
    with open_mailbox(*ACCOUNT) as box:
        assert box.uids(0) == []
        assert box.fetch(8) is None
        assert box.fetch(9) is None
        assert box.fetch(10) is None
    assert sum(b"BODY.PEEK" in call.args[0] for call in socket.sendall.call_args_list) == 1


@pytest.mark.parametrize(
    "response, expected",
    [
        (CAPABILITY + b"A1 NO [AUTHENTICATIONFAILED] private\r\n", MailboxAuthError),
        (CAPABILITY + b"A1 NO [UNAVAILABLE] private\r\n", OSError),
        (CAPABILITY + b"A1 BAD private\r\n", OSError),
        (CAPABILITY + b"* BYE private\r\n", OSError),
        (LOGIN + b"A2 NO private\r\n", OSError),
        (LOGIN + b"* 0 EXISTS\r\nA2 OK private\r\n", OSError),
        (EXAMINE + b"A3 NO private\r\n", OSError),
        (EXAMINE + b"* 1 FETCH (UID 11 RFC822.SIZE 5)\r\nA3 OK private\r\n", OSError),
        (
            EXAMINE + b"* 1 FETCH (UID 8 RFC822.SIZE 7)\r\nA3 OK size\r\n"
            b"* 1 FETCH (UID 8 BODY[]<0> {6}\r\nsecret)\r\nA4 OK private\r\n",
            OSError,
        ),
        (
            EXAMINE + b"* 1 FETCH (UID 8 RFC822.SIZE 7)\r\nA3 OK size\r\n"
            b"* 1 FETCH (UID 8 BODY[]<0> {5242881}\r\n",
            OSError,
        ),
    ],
)
def test_mail_failures_are_distinct_and_sanitized(server, response, expected):
    socket = server(response)
    with pytest.raises(expected) as error:
        with open_mailbox(*ACCOUNT) as box:
            box.fetch(8)
    rendered = "".join(traceback.format_exception(error.value))
    assert "private" not in rendered and ACCOUNT[2] not in rendered
    socket.close.assert_called_once()


def test_network_failure_is_retryable(monkeypatch):
    def fail(client, timeout):
        raise TimeoutError("private")

    monkeypatch.setattr(imaplib.IMAP4_SSL, "_create_socket", fail)
    with pytest.raises(OSError, match="^IMAP transport or protocol failure$"):
        with open_mailbox(*ACCOUNT):
            pytest.fail("connection should not succeed")
