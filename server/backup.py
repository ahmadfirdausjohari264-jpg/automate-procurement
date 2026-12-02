"""Offline backup and staged restore of local application data."""
import argparse
import hashlib
import json
import os
import shutil
import stat
import sys
from pathlib import Path, PurePosixPath

ROOTS = ("data", "outputs")
MANIFEST = "backup-manifest.json"


def _is_link(path: Path) -> bool:
    if path.is_symlink() or bool(getattr(path, "is_junction", lambda: False)()):
        return True
    try:
        return bool(getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    except FileNotFoundError:
        return False


def _digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _files(root: Path):
    for name in (*ROOTS, ".env"):
        source = root / name
        if _is_link(source):
            raise ValueError(f"Symbolic links and junctions are not supported: {source}")
        if not source.exists():
            continue
        if source.is_file():
            if name != ".env":
                raise ValueError(f"Expected a directory: {source}")
            yield source
            continue
        if name == ".env" or not source.is_dir():
            raise ValueError(f"Unexpected backup source: {source}")
        for path in source.rglob("*"):
            if _is_link(path):
                raise ValueError(f"Symbolic links and junctions are not supported: {path}")
            if path.is_file():
                yield path
            elif not path.is_dir():
                raise ValueError(f"Unsupported file type: {path}")


def _new_destination(destination: Path, forbidden: Path) -> Path:
    if _is_link(destination):
        raise ValueError("The destination cannot be a symbolic link or junction.")
    destination = destination.resolve()
    if destination == forbidden or destination.is_relative_to(forbidden):
        raise ValueError("The destination must be outside the source directory.")
    destination.mkdir(parents=False, exist_ok=False)
    return destination


def create_backup(source: Path, destination: Path) -> int:
    source = source.resolve()
    if not (source / "server" / "app.py").is_file():
        raise ValueError("Run backup from the application repository root.")
    files = list(_files(source))
    destination = _new_destination(destination, source)
    entries = []
    for file in files:
        relative = file.relative_to(source)
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(file, target)
        source_hash = _digest(file)
        if _digest(target) != source_hash:
            raise OSError(f"Backup verification failed for {relative}")
        entries.append({"path": relative.as_posix(), "sha256": source_hash})
    (destination / MANIFEST).write_text(
        json.dumps({"version": 1, "files": entries}, indent=2), encoding="utf-8"
    )
    return len(entries)


def restore_backup(source: Path, destination: Path) -> int:
    source = source.resolve()
    manifest_path = source / MANIFEST
    if _is_link(manifest_path):
        raise ValueError("The backup manifest cannot be a symbolic link.")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or manifest.get("version") != 1 or not isinstance(manifest.get("files"), list):
        raise ValueError("Invalid or unsupported backup manifest.")
    files = []
    seen = set()
    for entry in manifest["files"]:
        if not isinstance(entry, dict) or not isinstance(entry.get("path"), str) or not isinstance(entry.get("sha256"), str):
            raise ValueError("Invalid backup manifest entry.")
        name = PurePosixPath(entry["path"])
        if (
            name.is_absolute() or ".." in name.parts or "\\" in entry["path"] or ":" in entry["path"]
            or not name.parts or (name.parts[0] not in ROOTS and name.parts != (".env",))
            or (name.parts[0] in ROOTS and len(name.parts) < 2)
            or name.as_posix() != entry["path"] or os.path.normcase(name.as_posix()) in seen
        ):
            raise ValueError("Invalid backup file path.")
        seen.add(os.path.normcase(name.as_posix()))
        path = source
        for part in name.parts:
            path = path / part
            if _is_link(path):
                raise ValueError("Backup files must not contain symbolic links or junctions.")
        if not path.is_file() or _digest(path) != entry["sha256"]:
            raise ValueError(f"Backup verification failed for {name}")
        files.append((name, path, entry["sha256"]))
    destination = _new_destination(destination, source)
    for name, file, expected_hash in files:
        target = destination.joinpath(*name.parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(file, target)
        if _digest(target) != expected_hash:
            raise OSError(f"Restore verification failed for {name}")
    return len(files)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("create", help="Copy application data to a new backup folder")
    create.add_argument("destination", type=Path)
    restore = commands.add_parser("restore", help="Restore a backup into a new staging folder")
    restore.add_argument("source", type=Path)
    restore.add_argument("destination", type=Path)
    for command in (create, restore):
        command.add_argument(
            "--server-stopped", action="store_true", required=True,
            help="Confirm all application processes are stopped",
        )
    args = parser.parse_args()
    try:
        if args.command == "create":
            count = create_backup(Path.cwd(), args.destination)
        else:
            destination = args.destination.resolve()
            if destination == Path.cwd().resolve() or destination.is_relative_to(Path.cwd().resolve()):
                raise ValueError("Restore into a new staging folder outside the application repository.")
            count = restore_backup(args.source, args.destination)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"Backup operation failed: {exc}", file=sys.stderr)
        return 1
    print(f"Completed: {count} files copied. Keep this folder private and encrypted.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
