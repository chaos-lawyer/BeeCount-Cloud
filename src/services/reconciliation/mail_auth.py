"""Filter direct deliveries from a trusted mail receiver (RFC 8601 §§5, 7.1).

Only enable on a mailbox whose inbound gateway removes forged local authentication
results and writes its own. Pin its authserv-id in configuration. These assertions
cannot authenticate uploaded files or a forwarded message's embedded headers.
"""

import re
from email import policy
from email.errors import MessageError
from email.parser import BytesHeaderParser

_BANKS = {
    "bocomcc.com": "bocom",
    "message.cmbchina.com": "cmb",
    "cardcenter.cebbank.com": "ceb",
}
_PROPERTIES = {"dkim": "header.d", "dmarc": "header.from"}


def _aligned(value: str, receiver: str, domain: str) -> bool:
    # QQ's export hard-wraps even in the middle of a domain at physical column
    # 78. Repair only that specific fold. Never compact arbitrary domain spaces.
    lines = ("Authentication-Results: " + value).splitlines()
    text = value.splitlines()[0]
    for previous, line in zip(lines, lines[1:], strict=False):
        if receiver == "mx.qq.com" and len(previous) == 78 and line.startswith("\t "):
            text += line[2:]
        else:
            text += " " + line.lstrip()
    # A comment or quoted reason must never contribute a method or property.
    if not text.isascii() or '"' in text or "\\" in text:
        return False
    text = re.sub(r"\([^()]*\)", " ", text.lower())
    if "(" in text or ")" in text:
        return False
    issuer, *results = text.split(";")
    if issuer.strip() != receiver:
        return False
    for result in results:
        tokens = " ".join(result.split()).replace(" =", "=").replace("= ", "=").split()
        if not tokens:
            continue
        method, _, status = tokens[0].partition("=")
        if method not in _PROPERTIES or status != "pass":
            continue
        properties = [item.partition("=") for item in tokens[1:]]
        if not all(
            re.fullmatch(r"(?:header|smtp|policy|body)\.[a-z0-9_-]+|reason", key) and sep and val
            for key, sep, val in properties
        ):
            continue
        if [v for key, _, v in properties if key == _PROPERTIES[method]] == [domain]:
            return True
    return False


def trusted_bank(raw: bytes, authserv_id: str) -> str | None:
    """Return an exact-domain bank code, to be checked against the parsed template."""
    if not authserv_id or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}", authserv_id):
        return None
    header = re.split(rb"\r?\n\r?\n", raw[:65536], maxsplit=1)[0]
    if not header or len(header) >= 65536 or b"\x00" in header:
        return None
    try:
        msg = BytesHeaderParser(policy=policy.default).parsebytes(header)
        # Never search a lower result header when a more recent one failed.
        results = [v for k, v in msg.raw_items() if k.lower() == "authentication-results"]
        if msg.defects or len(results) != 1 or not results[0] or len(results[0]) > 8192:
            return None
        senders = [v for k, v in msg.raw_items() if k.lower() == "from"]
        if len(senders) != 1 or len(senders[0]) > 2048:
            return None
        origin = msg["From"]
        if origin.defects or len(origin.addresses) != 1:
            return None
        sender = origin.addresses[0]
        if not sender.domain.isascii():
            return None
        domain = sender.domain.lower()
        if (
            sender.username
            and domain in _BANKS
            and _aligned(results[0], authserv_id.lower(), domain)
        ):
            return _BANKS[domain]
    except (MessageError, ValueError, IndexError, RecursionError):
        pass
    return None
