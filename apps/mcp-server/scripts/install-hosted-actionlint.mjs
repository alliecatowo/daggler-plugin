import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.RENDER === "true") {
  const version = "1.7.12";
  // Match the GitHub release and the pinned Linux digests in mise.lock.
  const platforms = {
    x64: {
      name: "amd64",
      digest:
        "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
    },
    arm64: {
      name: "arm64",
      digest:
        "325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6",
    },
  };
  const platform = platforms[process.arch];
  if (process.platform !== "linux" || !platform)
    throw new Error("The hosted actionlint build requires Linux x64 or arm64.");

  const archiveName = `actionlint_${version}_linux_${platform.name}.tar.gz`;
  const response = await fetch(
    `https://github.com/rhysd/actionlint/releases/download/v${version}/${archiveName}`,
    { signal: AbortSignal.timeout(60_000) },
  );
  if (new URL(response.url).protocol !== "https:")
    throw new Error("The hosted actionlint download redirected off HTTPS.");
  if (!response.ok)
    throw new Error(`Could not download actionlint (HTTP ${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== platform.digest)
    throw new Error(
      "The hosted actionlint download failed checksum verification.",
    );

  const temporary = await mkdtemp(join(tmpdir(), "daggler-actionlint-"));
  try {
    const archive = join(temporary, archiveName);
    const binary = join(temporary, "actionlint");
    await writeFile(archive, bytes);
    execFileSync(
      "tar",
      ["-xzf", archive, "--no-same-owner", "-C", temporary, "actionlint"],
      {
        timeout: 5_000,
      },
    );
    const binaryStats = await lstat(binary);
    if (!binaryStats.isFile())
      throw new Error("The extracted actionlint entry is not a regular file.");
    const reported = execFileSync(binary, ["-version"], {
      encoding: "utf8",
      timeout: 5_000,
    }).split(/\r?\n/, 1)[0];
    if (reported !== version)
      throw new Error(
        "The hosted actionlint binary reported an unexpected version.",
      );
    const destination = new URL("../dist/actionlint-bin", import.meta.url);
    await mkdir(new URL("../dist/", import.meta.url), { recursive: true });
    await copyFile(binary, destination);
    await chmod(destination, 0o755);
    console.log(`Verified hosted actionlint ${version} (${platform.name}).`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
