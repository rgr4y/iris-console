import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSandboxMail } from "./mail.mjs";

const smtp = [
  "curl \\",
  "  --ssl-reqd \\",
  "  --url 'smtp://sandbox.smtp.mailtrap.io:2525' \\",
  "  --user 'example:examplePassword' \\",
  "  --mail-rcpt recipient@example.test",
].join("\n");
const cli = [
  "e".repeat(32),
  "# CLI sample",
  "mailtrap sandbox-emails send \\",
  "  --sandbox-id 1234 \\",
  "  --to 'recipient@example.test'",
].join("\n");
function inputs(t) {
  const root = mkdtempSync(join(tmpdir(), "iris-sandbox-mail-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, ".env.mail"), smtp, { mode: 0o600 });
  writeFileSync(join(root, ".env.mail.cli"), cli, { mode: 0o600 });
  return root;
}
test("offline mail readiness exposes no client fields or delivery capability", (t) => {
  const root = inputs(t);
  assert.deepEqual(checkSandboxMail(root), { smtp: true, api: true });
  writeFileSync(join(root, ".env.mail.cli"), cli.replace("1234", "0"));
  assert.deepEqual(checkSandboxMail(root), { smtp: true, api: false });
});
test("mail configuration rejects ambiguous inputs and production delivery settings", (t) => {
  const root = inputs(t);
  for (const sample of [
    smtp.replace("sandbox.smtp", "live.smtp"),
    smtp.replace("--ssl-reqd", ""),
    smtp + "\n--url 'smtp://other.example:25'",
    smtp.replace("examplePassword", "$(touch ignored)"),
  ]) {
    writeFileSync(join(root, ".env.mail"), sample);
    assert.equal(checkSandboxMail(root).smtp, false);
  }
  for (const sample of [
    cli.replace("e".repeat(32), "XXXXXXXX"),
    cli.replace("--sandbox-id", "--account-id"),
    cli + "\n--sandbox-id 4321",
    cli.replace("1234", "1234; true"),
  ]) {
    writeFileSync(join(root, ".env.mail.cli"), sample);
    assert.equal(checkSandboxMail(root).api, false);
  }
});
test("offline check needs private local regular files and handles absent configuration", (t) => {
  const root = inputs(t);
  chmodSync(join(root, ".env.mail"), 0o644);
  rmSync(join(root, ".env.mail.cli"));
  assert.deepEqual(checkSandboxMail(root), { smtp: false, api: false });
  chmodSync(join(root, ".env.mail"), 0o600);
  rmSync(join(root, ".env.mail"));
  writeFileSync(join(root, "other"), smtp, { mode: 0o600 });
  symlinkSync(join(root, "other"), join(root, ".env.mail"));
  assert.deepEqual(checkSandboxMail(root), { smtp: false, api: false });
});
