#!/usr/bin/env python3
"""Bind a local independent review to the exact source bytes that were reviewed."""
import argparse
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCOPES = {
    "logo-design": ("docs/logos",),
    "nuxt-runtime": ("server", "shared", "nuxt.config.ts", "tsconfig.json",
                     "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"),
    "ui-feedback": ("app",),
    "ui-standards": ("scripts", ".gitignore", "README.md",
                     "docs/development.md", "docs/gcp.md", "docs/nuxt-theme.json", "docs/acceptance.md"),
    "queue": (
        "queue", ".agents/plugins/marketplace.json", "docs/agents.md",
        ".agents/skills/iris-feedback", ".agents/skills/iris-fixtures",
        ".agents/skills/iris-nuxt-ui",
    ),
    "browser-tests": ("tests",),
    "ops-workspace": ("operations/workspace",),
    "ops-delivery": ("operations/delivery",),
    "ops-runtime": ("operations/runtime",),
    "ops-observability": ("operations/observability",),
    "ops-network": ("operations/network",),
    "ops-data": ("operations/data",),
    "ops-governance": ("operations/governance",),
    "ops-integrations": ("operations/integrations",),
    "ops-validation": ("operations/validation",),
}
RECEIPTS = Path("docs/reviews")


def files(root, directory):
    if directory.is_symlink():
        raise ValueError(f"Symlink not allowed in review scope: {directory}")
    if directory.is_dir():
        for child in sorted(directory.iterdir()):
            if child.name not in ("__pycache__", ".DS_Store"):
                yield from files(root, child)
    elif directory.is_file():
        name = directory.relative_to(root).as_posix()
        if name.startswith("queue/queue.sqlite3") and name.split(".sqlite3")[-1] in ("", "-wal", "-shm", "-journal"):
            return
        if directory.name.startswith(".env") or directory.suffix in (".db", ".sqlite", ".sqlite3"):
            raise ValueError(f"Move local data outside of review scopes: {name}")
        yield name
    else:
        raise ValueError(f"Missing review source: {directory}")


def digest(root, scope):
    # Bind names and boundaries as well as bytes. Order and absolute checkout path are irrelevant.
    result = hashlib.sha256()
    sources = sorted(path for start in SCOPES[scope] for path in files(root, root / start))
    if not sources:
        raise ValueError(f"No files in {scope}")
    for name in sources:
        result.update(name.encode("utf8") + b"\0")
        result.update(hashlib.sha256((root / name).read_bytes()).digest())
    return result.hexdigest()


def validate(root, scope, receipt):
    if not isinstance(receipt, dict) or receipt.get("scope") != scope:
        raise ValueError(f"{scope}: wrong scope")
    if receipt.get("fresh_context") is not True or receipt.get("decision") != "approved":
        raise ValueError(f"{scope}: missing fresh independent approval")
    for key in ("task", "reviewer", "evidence", "digest"):
        if not isinstance(receipt.get(key), str) or not receipt[key].strip():
            raise ValueError(f"{scope}: missing {key}")
    contributors = receipt.get("contributors")
    if not isinstance(contributors, list) or not contributors or any(
            not isinstance(name, str) or not name.strip() for name in contributors):
        raise ValueError(f"{scope}: missing contributors")
    if receipt["reviewer"].strip().casefold() in {name.strip().casefold() for name in contributors}:
        raise ValueError(f"{scope}: a contributor cannot approve their own work")
    if receipt["digest"] != digest(root, scope):
        raise ValueError(f"{scope}: sources changed after review. Recompute and request a fresh review.")


def approved_task(root, database, task, contributors, fresh_context):
    # Read-only, even if the queue file is absent or the schema has not been migrated.
    db = sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        db.execute("BEGIN")
        row = db.execute("""SELECT id, scope, status, owner, reviewer, digest, reviewed_digest,
                         review_report FROM tasks WHERE id = ?""", (task,)).fetchone()
        if (not row or row["status"] != "done" or row["scope"] not in SCOPES
                or not row["owner"] or row["digest"] != row["reviewed_digest"]):
            raise ValueError("Expected a completed queue task with a matching review digest and registered scope")
        history = db.execute("SELECT owner FROM contributors WHERE task_id = ?", (task,))
        receipt = {
            "scope": row["scope"], "task": task, "decision": "approved",
            "contributors": sorted({row["owner"], *(r[0] for r in history), *contributors}),
            "reviewer": row["reviewer"], "fresh_context": fresh_context,
            "digest": row["reviewed_digest"], "evidence": row["review_report"],
        }
        validate(root, row["scope"], receipt)
        return receipt
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("digest").add_argument("scope", choices=SCOPES)
    actions.add_parser("verify").add_argument("scope", nargs="?", choices=SCOPES)
    record = actions.add_parser("record")
    record.add_argument("task")
    record.add_argument("--fresh-context", action="store_true", required=True,
                        help="Coordinator attests that the reviewer started in a separate, fresh context")
    record.add_argument("--contributor", action="append", default=[], help="Include earlier unqueued contributors")
    record.add_argument("--db", type=Path, default=ROOT / "queue/queue.sqlite3")
    args = parser.parse_args()
    if args.action == "digest":
        print(digest(ROOT, args.scope))
    elif args.action == "record":
        receipt = approved_task(ROOT, args.db, args.task, args.contributor, args.fresh_context)
        path = ROOT / RECEIPTS / (receipt["scope"] + ".json")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
        print(f"Recorded {receipt['scope']} review by {receipt['reviewer']}")
    else:
        for scope in [args.scope] if args.scope else SCOPES:
            path = ROOT / RECEIPTS / (scope + ".json")
            if not path.is_file() or path.is_symlink():
                raise ValueError(f"{scope}: missing local review record")
            receipt = json.loads(path.read_text(encoding="utf8"))
            validate(ROOT, scope, receipt)
            print(f"Verified {scope} · {receipt['reviewer']} · {receipt['digest'][:12]}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
