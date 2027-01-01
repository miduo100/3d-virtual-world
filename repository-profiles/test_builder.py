"""Local end-to-end test. All git pushes here target a disposable local bare repository."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import sync_builder as s


def commit(repo, message):
    s.git(repo, "add", "-f", ".")
    s.git(repo, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
          "-c", "commit.gpgsign=false", "commit", "-qm", message)


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="genesis-builder-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.source = self.root / "master"
        self.source.mkdir()
        s.git(self.source, "init", "-q", "--initial-branch=master")
        self.target = self.root / "demo.git"
        s.git(self.root, "init", "-q", "--bare", "--initial-branch=main", str(self.target))
        self.stage = self.root / "stage"
        self.excluded = [".env", "db_export.sql", "node_modules/demo.js", "README.md",
                         "public/uploads/demo.png", "public/models/uploaded/test.glb",
                         "public/generated/geometry_js/demo.js", "uploads/sample.mp3",
                         ".github/workflows/ci.yml", "src/.env.local", "src/private_key.json",
                         "src/db.backup.js", "src/.cache/demo.json", "src/data/credentials.json",
                         "database/test_dump.sql", "public/js/tmp/test.js", "logs/d.log"]
        for name in self.excluded:
            self.write(name, "excluded-"+name)
        for file in s.REQUIRED | {"src/routes/characterTemplates/upload.js",
                                  "database/migrations/add_world_ai_credentials.sql"}:
            self.write((s.PROFILE if file in s.INTRO else "")+file, "valid-"+file)
        commit(self.source, "starter")
        self.version = 0

    def write(self, name, data):
        file = self.source / name
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(data, encoding="utf8")

    def build(self):
        self.version += 1
        self.stage = self.root / ("stage"+str(self.version))
        self.stage.mkdir()
        self.sha, self.tree, self.files = s.build(self.source, self.stage)

    def update(self):
        self.build()
        return s.sync(self.stage, self.sha, self.tree, str(self.target))

    def test_two_updates_and_independent_docs(self):
        self.write("src/server.js", "uncommitted")
        self.write("src/other.js", "untracked")
        self.assertTrue(self.update())
        self.assertEqual(s.text(self.target, "show", "main:src/server.js"), "valid-src/server.js")
        self.assertNotIn("src/other.js", self.files)
        self.assertIn("src/routes/characterTemplates/upload.js", self.files)
        self.assertIn("database/migrations/add_world_ai_credentials.sql", self.files)
        self.assertEqual(s.text(self.target, "rev-list", "--count", "main"), "1")
        for file in self.excluded:
            excluded_oid = s.text(self.source, "rev-parse", "HEAD:"+file)
            found = s.git(self.target, "cat-file", "--batch-check", data=(excluded_oid+"\n").encode())
            self.assertIn(b"missing", found, file)
        first = self.files.copy()
        self.write("src/server.js", "revision2")
        self.write("README.md", "updated main README")
        commit(self.source, "revision2")
        self.assertTrue(self.update())
        self.assertEqual(s.text(self.target, "show", "main:src/server.js"), "revision2")
        for name in s.INTRO:
            self.assertEqual(self.files[name], first[name])
        self.assertFalse(self.update())
        self.assertEqual(s.text(self.target, "rev-list", "--count", "main"), "2")
        self.write(s.PROFILE+"README.md", "new topic intro")
        commit(self.source, "update profile")
        self.assertTrue(self.update())
        self.assertEqual(s.text(self.target, "show", "main:README.md"), "new topic intro")

    def test_conflict(self):
        self.update()
        local = self.root / "independent"
        s.git(self.root, "clone", "-q", str(self.target), str(local))
        (local / "note.txt").write_text("keep me", encoding="utf8")
        commit(local, "manual change")
        s.git(local, "push", "-q", str(self.target), "main")
        tip = s.text(self.target, "rev-parse", "main")
        with self.assertRaisesRegex(RuntimeError, "independent"):
            self.update()
        self.assertEqual(s.text(self.target, "rev-parse", "main"), tip)

    def test_public_target_never_receives_code(self):
        self.build()
        env = {"GITHUB_ACTIONS":"true", "GITHUB_REPOSITORY":s.SOURCE,
               "GITHUB_REF":"refs/heads/master", "GITHUB_SHA":self.sha,
               "GITHUB_EVENT_NAME":"workflow_dispatch"}
        with patch.object(s.os, "getenv", side_effect=env.get), patch.object(s, "text", return_value=self.sha+" refs/heads/master"), \
             patch.object(s.urllib.request, "build_opener") as api, patch.object(s, "sync") as push:
            api.return_value.open.return_value.__enter__.return_value.read.return_value = s.json.dumps(
                dict(full_name=s.TARGET, private=False, default_branch="main", permissions={"push":True}))
            with self.assertRaisesRegex(RuntimeError, "private"):
                s.publish(self.stage, self.sha, self.tree, "mock")
            push.assert_not_called()

    def test_missing_image(self):
        self.write(s.PROFILE+"README_CN.md", "![bad](./images/missing.jpg)")
        commit(self.source, "broken link")
        with self.assertRaisesRegex(ValueError, "asset"):
            self.update()


if __name__ == "__main__":
    unittest.main(verbosity=2)
