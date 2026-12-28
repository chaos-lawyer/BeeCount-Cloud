"""Synthetic assertions from a configured receiving gateway. No mailbox access."""

import pytest

from src.services.reconciliation.mail_auth import trusted_bank

_RECEIVER = "mx.qq.com"
_DOMAIN = "message.cmbchina.com"
_GOOD = f"dkim=pass header.d={_DOMAIN}"


def _message(result=_GOOD, *, sender=f"test@{_DOMAIN}", receiver=_RECEIVER, extras=""):
    return (
        f"Authentication-Results: {receiver}; {result}\r\n"
        f"{extras}From: {sender}\r\n"
        "Subject: fixture\r\n\r\nplain text"
    ).encode()


@pytest.mark.parametrize(
    ("domain", "expected"),
    [
        ("message.cmbchina.com", "cmb"),
        ("bocomcc.com", "bocom"),
        ("cardcenter.cebbank.com", "ceb"),
    ],
)
@pytest.mark.parametrize("method", ["dkim=pass header.d", "dmarc=pass header.from"])
def test_accept_exact_aligned_domain_only(domain, expected, method):
    raw = _message(
        "spf=neutral;\r\n " + method + "=" + domain.upper(), sender=f"Test <demo@{domain}>"
    )
    assert trusted_bank(raw, _RECEIVER.upper()) == expected


def test_receiver_hard_wrapping_is_repaired_only_for_observed_format():
    before = "Authentication-Results: mx.qq.com; dkim=pass ("
    after = ") header.d=mess"
    head = before + "x" * (78 - len(before + after)) + after
    raw = (head + f"\r\n\t age.cmbchina.com\r\nFrom: sender@{_DOMAIN}\r\n\r\n").encode()
    assert trusted_bank(raw, _RECEIVER) == "cmb"
    assert trusted_bank(raw.replace(b"\t ", b" "), _RECEIVER) is None
    assert trusted_bank(raw.replace(b"xxx", b"xx", 1), _RECEIVER) is None
    assert trusted_bank(raw.replace(b"mx.qq.com", b"mx.qx.com"), "mx.qx.com") is None


@pytest.mark.parametrize(
    "result",
    [
        "dkim=fail header.d=message.cmbchina.com",
        "dkim=pass header.d=bocomcc.com",
        "dkim=pass header.i=@message.cmbchina.com",
        "dkim=pass header.from=message.cmbchina.com",
        "dmarc=pass header.d=message.cmbchina.com",
        "spf=pass smtp.mailfrom=message.cmbchina.com",
        "dmarc=pass header.from=message.cmbchina.com.invalid",
        "dkim=pass header.d=x.message.cmbchina.com",
        "dkim=pass header.d=message. cmbchina.com",
        "dkim=pass header.d=message.\r\n\t cmbchina.com",
        "dkim=pass header.d=message.cmbchina.com header.d=wrong.test",
        "dkim=pass dkim=fail header.d=message.cmbchina.com",
        "dkim=pass header.d=wrong.test; spf=pass header.d=message.cmbchina.com",
        "dmarc=fail (reported; dkim=pass header.d=message.cmbchina.com; ignored)",
        'dmarc=fail reason="; dkim=pass header.d=message.cmbchina.com; "',
        "dkim=pass (header.d=message.cmbchina.com) header.d=wrong.test",
        "xdkim=pass header.d=message.cmbchina.com",
        "dkim=pass xheader.d=message.cmbchina.com",
        "dkim=passion header.d=message.cmbchina.com",
        "dmarc=pass",
    ],
)
def test_no_result_or_property_substring_matching(result):
    assert trusted_bank(_message(result), _RECEIVER) is None


@pytest.mark.parametrize(
    "sender",
    [
        "test@message.cmbchina.com.example",
        "test@evilmessage.cmbchina.com",
        "test@cmbchina.com",
        "test@billing.message.cmbchina.com",
        "test@bocomcc.com",
        '"test@message.cmbchina.com" <test@example.test>',
        "test@message.cmbchina.com, second@message.cmbchina.com",
        "test@message.cmbchina.com\r\nFrom: other@message.cmbchina.com",
        "test@message.cmbchina.com\r\nfRoM: other@example.test",
        "no-address",
        "@message.cmbchina.com",
        "",
    ],
)
def test_single_unambiguous_from(sender):
    assert trusted_bank(_message(sender=sender), _RECEIVER) is None


def test_results_must_come_from_pinned_gateway_without_duplicates():
    for receiver in ("", "mx.qq.com.example", "fake-mx.qq.com", "mx.qq.com:1"):
        assert trusted_bank(_message(receiver=receiver), _RECEIVER) is None
    extra = f"Authentication-Results: {_RECEIVER}; {_GOOD}\r\n"
    for source in (_RECEIVER, "external.test"):
        assert trusted_bank(_message("none", receiver=source, extras=extra), _RECEIVER) is None
    assert trusted_bank(_message(extras=extra), _RECEIVER) is None
    assert trusted_bank(_message(), "") is None
    assert trusted_bank(_message(), "mx.*") is None


def test_ignore_body_and_forwarded_or_arc_authentication_results():
    outer = f"From: direct@{_DOMAIN}\r\nContent-Type: message/rfc822\r\n\r\n".encode()
    assert trusted_bank(outer + _message(), _RECEIVER) is None
    assert (
        trusted_bank(_message().replace(b"Authentication-", b"ARC-Authentication-"), _RECEIVER)
        is None
    )
    assert trusted_bank(b"X-Padding: " + b"x" * 65536 + b"\r\n" + _message(), _RECEIVER) is None
    assert trusted_bank(b"", _RECEIVER) is None
