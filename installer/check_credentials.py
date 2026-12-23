"""Reject credential files and embedded provider keys before installer compression."""
import os
from pathlib import Path
import re
import sys

secret = os.environ.get("ELEVENLABS_API_KEY")
needles = [secret.encode(encoding) for encoding in ("utf8", "utf-16le")] if secret else []
pattern = re.compile(rb"(?<![a-zA-Z0-9])sk_[a-zA-Z0-9]{32,}")
overlap = max([128, *map(len, needles)])
count = 0
for root in sys.argv[1:]:
    directory = Path(root)
    if not directory.is_dir():
        raise SystemExit("Missing installer payload")
    for path in directory.rglob("*"):
        if not path.is_file():
            continue
        if path.name.lower().startswith(".env") or path.suffix.lower() in {".pfx", ".p12", ".key", ".ppk"}:
            raise SystemExit(f"Blocked credential file in {path.name}")
        count += 1
        with path.open("rb") as stream:
            tail = b""
            while part := stream.read(1024 * 1024):
                block = tail + part
                if any(needle in block for needle in needles) or (b"sk_" in block and pattern.search(block)):
                    raise SystemExit(f"Blocked possible provider key in {path.name}")
                tail = block[-overlap:]
if not count:
    raise SystemExit("Empty installer payload")
print(f"Checked {count} staged files for provider credentials")
