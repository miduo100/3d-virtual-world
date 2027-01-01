"""Build an isolated AI World Builder snapshot from a committed Genesis tree."""
import argparse
import base64
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tempfile
import urllib.request

SOURCE = "miduo100/3d-virtual-world"
TARGET = "miduo100/ai-world-builder"
URL = f"https://github.com/{TARGET}.git"
BRANCH = "refs/heads/main"
PROFILE = "repository-profiles/ai-world-builder/"
INTRO = {".gitignore", "README.md", "README_CN.md", "images/garden.jpg", "images/gate.jpg", "images/pond.jpg"}
ROOT = {"package.json", "package-lock.json", "LICENSE", "EULA.md",
        "PATENT_DISCLOSURE.md", "PATENT_DISCLOSURE_EN.md", "scripts/syncAgentSamples.js",
        "public/models/blockman_tpose.glb", "public/models/vox/monu10.vox",
        "examples/agent-client/ai-chat-loop.mjs", "examples/agent-client/ai-live.mjs",
        "examples/agent-client/loop-addressing.mjs", "examples/agent-client/node-agent.mjs",
        "tools/scene_health_check.js"}
REQUIRED = {"src/server.js", "src/installer/index.js", "src/installer/page.html",
            "src/routes/mcpBuild/index.js", "public/index.html", "public/admin.html",
            "public/sdk/genesis-sdk.js", "database/00_init_all.sql", "database/init.sql",
            "package.json", "package-lock.json", "LICENSE", "EULA.md",
            "tools/scene_health_check.js", "src/routes/characterTemplates/uploads.js"} | INTRO
STATIC = {"agent-samples", "agents", "assembly-preview", "css", "i18n",
          "js", "partials", "prompts", "sdk"}
SKIP = re.compile(r"(^|[._/-])(backup|bak|tmp|dump|export|node_modules|private[-_]key)([._/-]|$)", re.I)


def git(repo, *args, data=None, env=None):
    return subprocess.run(["git", "-C", str(repo), *args], input=data, stdout=subprocess.PIPE,
                          check=True, env=env).stdout


def text(repo, *args):
    return git(repo, *args).decode().strip()


def include(name):
    if name in ROOT:
        return True
    parts = name.split("/")
    if any(not p or p.startswith(".") for p in parts) or SKIP.search(name):
        return False
    if any(p.lower() in {"uploads", "upload", "logs", "secrets"} for p in parts[:-1]):
        return False
    if parts[-1].lower() in {"credentials.json", "secrets.json", "config.local.json"}:
        return False
    ext = PurePosixPath(name).suffix.lower()
    if parts[0] == "src":
        return ext in {".js", ".cjs", ".mjs", ".css", ".sql", ".json", ".html", ".png"}
    if parts[0] == "database":
        return ext == ".sql" and (len(parts) == 2 or parts[1] == "migrations")
    if parts[0] == "public" and len(parts) == 2:
        return ext in {".html", ".txt", ".xml"} and not parts[1].startswith("test_")
    return (parts[0] == "public" and parts[1] in STATIC and
            ext in {".js", ".css", ".html", ".json", ".txt", ".mjs", ".wasm", ".png"})


def build(source, staging, local_profile=None):
    """Copy specific blobs, never source commits, worktree files or the source index."""
    sha = text(source, "rev-parse", "--verify", "HEAD^{commit}")
    git(staging, "init", "-q", "--initial-branch=main")
    entries = {}
    for record in git(source, "ls-tree", "-rz", sha).split(b"\0"):
        if not record:
            continue
        meta, path = record.decode().split("\t", 1)
        mode, kind, oid = meta.split()
        if path.startswith(PROFILE) and path[len(PROFILE):] in INTRO and not local_profile:
            path = path[len(PROFILE):]
        elif not include(path):
            continue
        if kind != "blob" or mode not in ("100644", "100755") or re.search(r"[\\:\x00-\x1f]", path):
            raise ValueError("Unsupported path or link: " + path)
        entries[path] = (mode, oid)
    # Git pack-objects without --revs transfers only the explicitly listed blobs.
    oids = sorted({oid for _, oid in entries.values()})
    pack = git(source, "pack-objects", "--stdout", data=("\n".join(oids)+"\n").encode())
    git(staging, "index-pack", "--stdin", data=pack)
    if local_profile:  # Only allowed for an offline preview before committing the profile.
        for path in INTRO:
            file = local_profile / path
            if not file.resolve().is_relative_to(local_profile.resolve()):
                raise ValueError("Unexpected link in profile")
            entries[path] = ("100644", git(staging, "hash-object", "-w", "--stdin",
                                          data=file.read_bytes()).decode().strip())
    missing = REQUIRED - entries.keys()
    if missing:
        raise ValueError("Missing release files: " + ", ".join(sorted(missing)))
    if len({path.casefold() for path in entries}) != len(entries):
        raise ValueError("Case-insensitive path collision")
    for intro in ("README.md", "README_CN.md"):
        content = git(staging, "cat-file", "blob", entries[intro][1]).decode()
        for ref in re.findall(r'\]\(\./([^#)]+)', content):
            if ref not in entries:
                raise ValueError("Missing README asset: " + ref)
    records = "".join(f"{mode} {oid}\t{p}\0" for p, (mode, oid) in sorted(entries.items()))
    git(staging, "update-index", "-z", "--index-info", data=records.encode())
    tree = text(staging, "write-tree")
    print(f"Source {sha}, {len(entries)} files, tree {tree}", flush=True)
    return sha, tree, entries


def sync(staging, sha, tree, remote, auth=None):
    """Only fast-forward an empty repo or a previous untouched managed snapshot."""
    refs = git(staging, "ls-remote", "--refs", remote, env=auth).decode().splitlines()
    parent = []
    if refs:
        if len(refs) != 1 or refs[0].split()[1] != BRANCH:
            raise RuntimeError("Unexpected remote refs. Review before syncing.")
        git(staging, "fetch", "-q", "--no-tags", "--depth=1", remote, BRANCH, env=auth)
        old = text(staging, "rev-parse", "FETCH_HEAD")
        if old != refs[0].split()[0]:
            raise RuntimeError("Remote changed during preflight")
        previous = text(staging, "rev-parse", old+"^{tree}")
        marker = text(staging, "log", "-1", "--format=%B", old)
        if not re.fullmatch(r"Genesis builder [a-f0-9]{40}\n\nManaged-Tree: "+previous, marker):
            raise RuntimeError("Target has independent changes. Stopped without overwriting.")
        if previous == tree:
            print("Already current")
            return False
        removed = [p for p in git(staging, "diff", "--name-only", "--diff-filter=D", "-z",
                                   previous, tree).split(b"\0") if p]
        if len(removed) > 20:
            raise RuntimeError("Large deletion detected. Review the release list.")
        parent = ["-p", old]
    message = f"Genesis builder {sha}\n\nManaged-Tree: {tree}"
    new = text(staging, "-c", "user.name=Genesis Publisher", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
               "commit-tree", tree, *parent, "-m", message)
    # Never force-push, rewrite history, or copy source branches and tags.
    git(staging, "push", "--porcelain", remote, new+":"+BRANCH, env=auth)
    print("Published snapshot", new)
    return True


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def publish(staging, sha, tree, token):
    if (os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("GITHUB_REPOSITORY") != SOURCE
            or os.getenv("GITHUB_REF") != "refs/heads/master" or os.getenv("GITHUB_SHA") != sha
            or os.getenv("GITHUB_EVENT_NAME") not in {"workflow_dispatch", "push"} or not token):
        raise RuntimeError("Publication requires an authorized master workflow run")
    latest = text(staging, "ls-remote", f"https://github.com/{SOURCE}.git", "refs/heads/master")
    if not latest or latest.split()[0] != sha:
        raise RuntimeError("Source advanced. Run again from the latest master.")
    req = urllib.request.Request(f"https://api.github.com/repos/{TARGET}",
                                 headers={"Authorization": "Bearer "+token})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=20) as r:
        info = json.load(r)
    if (info.get("full_name") != TARGET or info.get("private") is not True
            or info.get("default_branch") != "main" or info.get("archived")
            or not info.get("permissions", {}).get("push")):
        raise RuntimeError("Pilot needs a private, writable ai-world-builder on main")
    basic = base64.b64encode(("x-access-token:"+token).encode()).decode()
    print("::add-mask::"+basic, flush=True)
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GIT_CONFIG_COUNT="2",
               GIT_CONFIG_KEY_0="http.followRedirects", GIT_CONFIG_VALUE_0="false",
               GIT_CONFIG_KEY_1="http.https://github.com/.extraHeader",
               GIT_CONFIG_VALUE_1="Authorization: Basic "+basic)
    sync(staging, sha, tree, URL, env)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path.cwd())
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--publish", action="store_true", help="Private GitHub pilot only")
    mode.add_argument("--local-profile", action="store_true", help="Preview uncommitted README and images")
    args = parser.parse_args()
    token = os.environ.pop("BUILDER_REPO_TOKEN", "")
    profile = Path(__file__).resolve().parent / "ai-world-builder" if args.local_profile else None
    with tempfile.TemporaryDirectory(prefix="genesis-builder-") as directory:
        sha, tree, _ = build(args.source, Path(directory), profile)
        if args.publish:
            publish(directory, sha, tree, token)
        else:
            print("Preview only. No remote operations.")


if __name__ == "__main__":
    main()
