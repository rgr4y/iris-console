// Offline only. The two local files are example commands. Never source or execute them.
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function privateText(path) {
  let file;
  try {
    file = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = fstatSync(file);
    if (
      !info.isFile() ||
      info.mode & 0o077 ||
      info.uid !== process.getuid() ||
      info.size > 32768
    )
      return "";
    return readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
  } catch {
    return "";
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

const oneOption = (text, name, syntax) => {
  const options = text
    .split("\n")
    .map((s) => s.trim().replace(/\\$/, "").trim())
    .filter((s) => s.startsWith(name));
  return options.length === 1 && syntax.test(options[0]);
};

export function checkSandboxMail(root) {
  const smtp = privateText(join(root, ".env.mail"));
  const cli = privateText(join(root, ".env.mail.cli"));
  return {
    smtp:
      oneOption(smtp, "--ssl-reqd", /^--ssl-reqd$/) &&
      oneOption(
        smtp,
        "--url",
        /^--url\s+'smtp:\/\/sandbox\.smtp\.mailtrap\.io:2525'$/,
      ) &&
      oneOption(smtp, "--user", /^--user\s+'[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+'$/),
    api:
      /^[0-9a-f]{32}$/i.test(cli.split("\n")[0]) &&
      oneOption(cli, "--sandbox-id", /^--sandbox-id\s+[1-9]\d*$/),
  };
}

if (import.meta.main) {
  const ready = checkSandboxMail(
    fileURLToPath(new URL("../", import.meta.url)),
  );
  for (const key of ["smtp", "api"]) {
    console.log(
      "Sandbox " +
        key.toUpperCase() +
        (ready[key]
          ? " · local sample parsed"
          : " · check local format and permissions"),
    );
    if (!ready[key]) process.exitCode = 1;
  }
  console.log("Offline only. No authentication or mail delivery attempted.");
}
