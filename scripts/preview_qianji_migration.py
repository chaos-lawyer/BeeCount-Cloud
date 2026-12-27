"""Run a local, read-only preview over a QianJi migration source."""

import argparse
import json
from pathlib import Path

from src.services.import_data.qianji import (
    plan_qianji_ledger,
    read_remaining_export,
    read_review_export,
    summarize_qianji_plan,
)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--review-file", type=Path, help="Ledger-keyed review JSON")
    source.add_argument(
        "--ledger-export",
        nargs=2,
        metavar=("LEDGER", "PATH"),
        action="append",
        help="Complete QianJi export for one previously imported ledger (repeatable)",
    )
    args = parser.parse_args()
    try:
        if args.review_file:
            ledgers = read_review_export(args.review_file.read_bytes())
        else:
            ledgers = {}
            for name, path in args.ledger_export:
                if name in ledgers:
                    raise ValueError("ledger export names must be unique")
                ledgers[name] = read_remaining_export(Path(path).read_bytes())
        summary = {
            name: summarize_qianji_plan(plan_qianji_ledger(records))
            for name, records in ledgers.items()
        }
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
