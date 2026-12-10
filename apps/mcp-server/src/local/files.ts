import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  constants,
  lstatSync,
  realpathSync,
  renameSync,
  type BigIntStats,
} from "node:fs";
import { open, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "@daggler/workflow";
import { z } from "zod";

export const localWorkflowPath = z
  .string()
  .max(255)
  .regex(/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/);
export const localWorkflowEtag = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const limit = MAX_WORKFLOW_SOURCE_LENGTH;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function fileIdentity(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size, stat.mode]
    .map(String)
    .join(":");
}

function directoryIdentity(root: string, directory: string) {
  if (realpathSync(directory) !== directory)
    throw new Error("The workflow directory contains a symbolic link.");
  return [root, join(root, ".github"), directory]
    .map((part) => {
      const stat = lstatSync(part, { bigint: true });
      if (!stat.isDirectory())
        throw new Error("The workflow directory is unavailable.");
      return `${stat.dev}:${stat.ino}`;
    })
    .join("/");
}

function readIdentity(stat: BigIntStats) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(limit))
    throw new Error("Open a regular workflow file under 256 KiB.");
  return fileIdentity(stat);
}

export function createLocalWorkflowFiles(workspace: string) {
  const key = randomBytes(32);
  const writes = new Map<string, Promise<unknown>>();

  async function read(path: string) {
    localWorkflowPath.parse(path);
    if (!isAbsolute(workspace))
      throw new Error("Pair an absolute checkout path first.");
    const root = await realpath(workspace);
    const file = join(root, path);
    const directory = dirname(file);
    const identity = directoryIdentity(root, directory);
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const start = await handle.stat({ bigint: true });
      const version = readIdentity(start);
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          length,
          buffer.length - length,
          length,
        );
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > limit)
        throw new Error("Open a workflow file under 256 KiB.");
      if (
        readIdentity(await handle.stat({ bigint: true })) !== version ||
        directoryIdentity(root, directory) !== identity ||
        readIdentity(lstatSync(file, { bigint: true })) !== version
      )
        throw new Error(
          "The workflow changed while it was being read. Refresh the file.",
        );
      const bytes = buffer.subarray(0, length);
      const source = decoder.decode(bytes);
      const etag = createHmac("sha256", key)
        .update(JSON.stringify([file, identity, version]))
        .update(bytes)
        .digest("base64url");
      return {
        source,
        fileVersion: { etag },
        file,
        root,
        directory,
        identity,
        version,
        mode: Number(start.mode & 0o777n),
      };
    } finally {
      await handle.close();
    }
  }

  async function saveCurrent(path: string, ifMatch: string, source: string) {
    localWorkflowEtag.parse(ifMatch);
    const bytes = Buffer.from(source);
    if (bytes.length > limit || decoder.decode(bytes) !== source)
      throw new Error("Use UTF-8 workflow text under 256 KiB.");
    const current = await read(path);
    if (current.fileVersion.etag !== ifMatch)
      return { outcome: "conflict" as const, snapshot: current };
    if (current.source === source)
      return { outcome: "saved" as const, snapshot: current };

    const temporary = join(current.directory, `.daggler-${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.chmod(current.mode);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const latest = await read(path);
      if (latest.fileVersion.etag !== ifMatch)
        return { outcome: "conflict" as const, snapshot: latest };
      if (
        directoryIdentity(latest.root, latest.directory) !== latest.identity ||
        readIdentity(lstatSync(latest.file, { bigint: true })) !==
          latest.version
      )
        return { outcome: "conflict" as const, snapshot: await read(path) };
      // Use a sibling file to publish complete contents in one atomic rename.
      renameSync(temporary, latest.file);
      const snapshot = await read(path);
      return {
        outcome:
          snapshot.source === source
            ? ("saved" as const)
            : ("conflict" as const),
        snapshot,
      };
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  async function save(path: string, ifMatch: string, source: string) {
    const previous = writes.get(path);
    const result = (previous ?? Promise.resolve())
      .catch(() => {})
      .then(() => saveCurrent(path, ifMatch, source));
    writes.set(path, result);
    try {
      return await result;
    } finally {
      if (writes.get(path) === result) writes.delete(path);
    }
  }
  return { read, save };
}
