import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function run(args, expected = true) {
  const result = spawnSync("python3", args, { encoding: "utf8" });
  if (expected) assert.equal(result.status, 0, result.stderr);
  else assert.notEqual(result.status, 0);
  return (expected ? result.stdout : result.stderr).trim();
}
test("independent approval is required and the same bytes must survive integration", (t) => {
  const root = mkdtempSync(join(tmpdir(), "iris-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["app", "scripts"]) mkdirSync(join(root, dir));
  const script = join(root, "scripts/review.py");
  copyFileSync("scripts/review.py", script);
  const source = join(root, "app/card.vue");
  writeFileSync(source, "<template><UCard/></template>\n");
  const db = join(root, "queue.sqlite3");
  const scope = "ui-feedback";
  const queue = (...args) =>
    JSON.parse(run(["queue/queue.py", "--db", db, ...args]));
  const verify = (expected) => run([script, "verify", scope], expected);
  const digest = () => run([script, "digest", scope]);
  const record = (expected) =>
    run([script, "record", "A", "--db", db, "--fresh-context"], expected);
  const seed = join(root, "tasks.json");
  writeFileSync(
    seed,
    JSON.stringify([
      { id: "A", scope, title: "Test", notion_url: "https://example.invalid" },
    ]),
  );
  assert.match(verify(false), /missing local review/);
  queue("import", seed);
  const worker = queue("claim", "--agent", "author");
  const hash = digest();
  queue("finish", "A", worker.token, "test passed", "--digest", hash);
  assert.match(record(false), /completed queue task/);
  assert.equal(queue("review-claim", "--id", "A", "--agent", "author"), null);
  const reviewer = queue("review-claim", "--id", "A", "--agent", "peer");
  queue(
    "approve",
    "A",
    reviewer.review_token,
    hash,
    "Checked source and tests",
  );
  assert.match(
    run(
      [
        script,
        "record",
        "A",
        "--db",
        db,
        "--fresh-context",
        "--contributor",
        "peer",
      ],
      false,
    ),
    /own work/,
  );
  record(true);
  assert.match(verify(true), /Verified ui-feedback/);
  const receipt = join(root, "docs/reviews/ui-feedback.json");
  const raw = readFileSync(receipt, "utf8");
  assert(!raw.includes(worker.token) && !raw.includes(reviewer.review_token));
  for (const edit of [
    { reviewer: "AUTHOR" },
    { fresh_context: false },
    { evidence: "" },
    { decision: "pending" },
    { scope: "queue" },
  ]) {
    writeFileSync(receipt, JSON.stringify({ ...JSON.parse(raw), ...edit }));
    verify(false);
  }
  writeFileSync(receipt, raw);
  const extra = join(root, "app/extra.ts");
  writeFileSync(extra, "");
  assert.match(verify(false), /changed after review/);
  rmSync(extra);
  renameSync(source, extra);
  assert.notEqual(digest(), hash);
  renameSync(extra, source);
  writeFileSync(source, "<template><UCard>Unreviewed</UCard></template>");
  assert.match(verify(false), /changed after review/);
  assert.match(record(false), /changed after review/);
  symlinkSync(source, extra);
  assert.match(verify(false), /Symlink/);
});
test("the Codex plugin exposes queue skills and the checkout retains its project skills", () => {
  const catalog = JSON.parse(readFileSync(".agents/plugins/marketplace.json", "utf8"));
  const entry = catalog.plugins.find(({ name }) => name === "iris-queue");
  assert.equal(entry.source.source, "local");
  const manifest = JSON.parse(
    readFileSync(join(entry.source.path, ".codex-plugin/plugin.json"), "utf8"),
  );
  assert.equal(manifest.name, entry.name);
  const skills = join(entry.source.path, manifest.skills);
  const queueNames = ["iris-claim", "iris-enqueue", "iris-review"];
  const projectNames = [
    "iris-claim",
    "iris-enqueue",
    "iris-feedback",
    "iris-fixtures",
    "iris-nuxt-ui",
    "iris-review",
  ];
  assert.deepEqual(readdirSync(skills).sort(), queueNames);
  assert.deepEqual(readdirSync(".agents/skills").sort(), projectNames);
  for (const name of queueNames) {
    assert.equal(realpathSync(join(".agents/skills", name)), realpathSync(join(skills, name)));
  }
  for (const name of projectNames) {
    const dir = join(".agents/skills", name);
    const skill = readFileSync(join(dir, "SKILL.md"), "utf8");
    assert(skill.startsWith("---\nname: " + name + "\ndescription: "));
    assert.match(skill, /description: .{50,}\n---\n/);
    const metadata = readFileSync(join(dir, "agents/openai.yaml"), "utf8");
    assert(metadata.includes("$" + name + " "));
    assert(!skill.includes("[TODO"));
    if (name === "iris-claim" || name === "iris-review") {
      assert.match(skill, /hidden prompt/i);
      assert.doesNotMatch(skill, /\b(?:REVIEW_)?TOKEN\b/);
    }
  }
});
