#!/usr/bin/env python3
"""Verify the tracked rulesync subset in memory with no installs or writes."""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ".rulesync"
OUTPUTS = (".claude", ".agents")
CONFIG = {
    "targets": ["claudecode", "antigravity-ide"],
    "features": ["rules"],
    "delete": False,
}
# These existing Claude renderings use double quotes even for plain paths.
DOUBLE = {"css.md", "git-commit.md", "infra.md", "lint.md", "worktree-hygiene.md"}
HEADER = re.compile(
    r'root: false\ntargets:\n  - "\*"\n(?:description: "[^"\n]*"\n)?'
    r'globs:\n(?P<paths>(?:  - "[a-zA-Z0-9_./*-]+"\n)+)'
    r'(?P<override>antigravity:\n  trigger: "glob"\n  globs:\n    - "\*\*/\*"\n)?'
)


def require(ok: bool, message: str) -> None:
    if not ok:
        raise ValueError(message)


def inventory(tree: str) -> list[str]:
    directory = ROOT / tree / "rules"
    require(not directory.parent.is_symlink() and not directory.is_symlink(), tree)
    entries = sorted(directory.iterdir())
    for file in entries:
        require(file.is_file() and not file.is_symlink(), str(file))
        require(re.fullmatch(r"[a-z0-9-]+\.md", file.name) is not None, file.name)
    return [file.name for file in entries]


def parse_paths(name: str, head: str) -> list[str]:
    match = HEADER.fullmatch(head + "\n")
    if not match:
        raise ValueError(f"Unsupported source header: {name}")
    paths = [line[5:-1] for line in match["paths"].splitlines()]
    require(not match["override"] or paths == ["**/*"], name)
    require(len(set(paths)) == len(paths), name)
    return paths


def parse(name: str, raw: bytes) -> tuple[list[str], bytes]:
    text = raw.decode("utf-8")
    head, _, body = text.removeprefix("---\n").partition("\n---\n")
    require(text.startswith("---\n") and bool(body.strip()) and "\r" not in body, name)
    return parse_paths(name, head), body.removeprefix("\n").encode("utf-8")


def quote(path: str, double: bool = False) -> str:
    if double:
        return '"' + path + '"'
    return "'" + path + "'" if path.startswith("*") else path


def render(name: str, raw: bytes) -> tuple[bytes, bytes]:
    paths, body = parse(name, raw)
    items = "".join("  - " + quote(p, name in DOUBLE) + "\n" for p in paths)
    joined = ",".join(paths)
    scalar = ">-\n  " + joined if len("globs: " + joined) > 80 else quote(joined)
    claude = "---\npaths:\n" + items + "---\n"
    agents = "---\ntrigger: glob\nglobs: " + scalar + "\n---\n"
    return claude.encode() + body, agents.encode() + body


def compare(name: str, raw: bytes, actual: dict[str, bytes]) -> None:
    for target, expected in zip(OUTPUTS, render(name, raw)):
        require(actual.get(target) == expected, f"Drift in {target}/rules/{name}")


def verify_config() -> None:
    path = ROOT / "rulesync.jsonc"
    require(not path.is_symlink(), str(path))
    config = json.loads(path.read_bytes())
    require(isinstance(config, dict), "Expected a rulesync configuration object")
    config.pop("$schema", None)
    require(
        config == CONFIG and config["delete"] is False,
        "Unsupported rulesync configuration",
    )


def main() -> None:
    verify_config()
    names = inventory(SOURCE)
    require(bool(names), "Empty rule inventory")
    for target in OUTPUTS:
        message = f"Missing or orphan files in {target}/rules"
        require(inventory(target) == names, message)
    for name in names:
        raw = (ROOT / SOURCE / "rules" / name).read_bytes()
        actual = {tree: (ROOT / tree / "rules" / name).read_bytes() for tree in OUTPUTS}
        compare(name, raw, actual)


if __name__ == "__main__":
    main()
