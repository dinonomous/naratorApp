// Publishes a model_versions row: encrypts (unless --plain), uploads to R2
// (unless --url, for an externally-hosted file like Kokoro), then writes the
// D1 row via `wrangler d1 execute` (the same pattern as seed-client.ts, since
// this script has no D1 binding of its own). See docs/LICENSING.md §5.4 and
// the plan's "Publishing notes" for the full walkthrough.
//
// Usage:
//   publish-model.ts <name> <version> <file> [--min-app X] [--plain] --local|--remote
//   publish-model.ts <name> <version> <file> --url <external> [--min-app X] --local|--remote
//   publish-model.ts --deactivate <name>@<version> --local|--remote
import { randomBytes, createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdtemp, open, readFile, rm, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AwsClient } from "aws4fetch";
// Relative import into the desktop package (no packages/model-format — see
// the plan's "Two deviations" section). Node's module-syntax auto-detection
// reparses this ESM file even though apps/desktop/package.json has no "type":
// "module" (verified: prints one MODULE_TYPELESS_PACKAGE_JSON perf warning,
// no error).
import { encryptModel, modelAad, wrapKey } from "../../desktop/main/ml/modelFormat.ts";

const NAME_RE = /^[a-z0-9-]+$/;
// Numeric dot-separated only: the API compares versions number by number (src/utils/version.ts).
const VERSION_RE = /^\d+(\.\d+)*$/;
const LOCAL_UPLOAD_LIMIT = 300 * 1024 * 1024; // wrangler r2 object put's MAX_UPLOAD_SIZE_BYTES
const PART_SIZE = 64 * 1024 * 1024;

const apiDir = join(import.meta.dirname, "..");

function parseArgs(argv: string[]) {
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--local" || arg === "--remote" || arg === "--plain") {
      flags.add(arg.slice(2));
    } else if (arg === "--min-app" || arg === "--url" || arg === "--deactivate") {
      values[arg.slice(2)] = argv[++i];
    } else {
      positional.push(arg);
    }
  }
  return { flags, values, positional };
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function runD1(sql: string, remote: boolean) {
  execFileSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "execute",
      "narator",
      ...(remote ? ["--remote", "--env", "production"] : ["--local"]),
      "--command",
      sql,
      "-y",
    ],
    { stdio: "inherit", cwd: apiDir },
  );
}

async function readModelKeyMaster(remote: boolean): Promise<string> {
  if (process.env.MODEL_KEY_MASTER) return process.env.MODEL_KEY_MASTER;
  if (remote) {
    throw new Error("MODEL_KEY_MASTER is not set. Export it from the root .env before --remote publishing.");
  }
  // --local fallback: parse apps/api/.dev.vars (KEY=VALUE lines, # comments).
  const devVarsPath = join(apiDir, ".dev.vars");
  if (!existsSync(devVarsPath)) {
    throw new Error(`MODEL_KEY_MASTER is not set and ${devVarsPath} does not exist. Run: openssl rand -base64 32`);
  }
  const text = await readFile(devVarsPath, "utf8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === "MODEL_KEY_MASTER") return trimmed.slice(eq + 1);
  }
  throw new Error(`MODEL_KEY_MASTER not found in ${devVarsPath}. Run: openssl rand -base64 32`);
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function uploadLocal(r2Key: string, filePath: string) {
  execFileSync("pnpm", ["exec", "wrangler", "r2", "object", "put", `narator-models/${r2Key}`, "--file", filePath, "--local"], {
    stdio: "inherit",
    cwd: apiDir,
  });
}

async function uploadRemote(r2Key: string, filePath: string, size: number) {
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accessKeyId || !secretAccessKey || !accountId) {
    throw new Error("--remote needs R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and CLOUDFLARE_ACCOUNT_ID (export from the root .env).");
  }
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto" });
  const url = `https://${accountId}.r2.cloudflarestorage.com/narator-models/${r2Key}`;

  const createRes = await client.fetch(`${url}?uploads`, { method: "POST" });
  if (!createRes.ok) throw new Error(`CreateMultipartUpload failed: ${createRes.status} ${await createRes.text()}`);
  const uploadId = (await createRes.text()).match(/<UploadId>([^<]+)<\/UploadId>/)?.[1];
  if (!uploadId) throw new Error("CreateMultipartUpload: no UploadId in response");

  try {
    const parts: { partNumber: number; etag: string }[] = [];
    const fh = await open(filePath, "r");
    try {
      let partNumber = 1;
      for (let offset = 0; offset < size; offset += PART_SIZE, partNumber++) {
        const len = Math.min(PART_SIZE, size - offset);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, offset);
        const partRes = await client.fetch(`${url}?partNumber=${partNumber}&uploadId=${uploadId}`, { method: "PUT", body: buf });
        if (!partRes.ok) throw new Error(`UploadPart ${partNumber} failed: ${partRes.status} ${await partRes.text()}`);
        const etag = partRes.headers.get("etag");
        if (!etag) throw new Error(`UploadPart ${partNumber}: no ETag in response`);
        parts.push({ partNumber, etag });
        console.log(`  uploaded part ${partNumber} (${len} bytes)`);
      }
    } finally {
      await fh.close();
    }

    const completeBody = `<CompleteMultipartUpload>${parts
      .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`)
      .join("")}</CompleteMultipartUpload>`;
    const completeRes = await client.fetch(`${url}?uploadId=${uploadId}`, { method: "POST", body: completeBody });
    if (!completeRes.ok) throw new Error(`CompleteMultipartUpload failed: ${completeRes.status} ${await completeRes.text()}`);
  } catch (err) {
    await client.fetch(`${url}?uploadId=${uploadId}`, { method: "DELETE" }).catch(() => {});
    throw err;
  }
}

async function main() {
  const { flags, values, positional } = parseArgs(process.argv.slice(2));
  const remote = flags.has("remote");
  if (flags.has("local") === remote) throw new Error("Pass exactly one of --local or --remote.");

  if (values.deactivate) {
    const at = values.deactivate.lastIndexOf("@");
    if (at === -1) throw new Error("--deactivate expects <name>@<version>");
    const name = values.deactivate.slice(0, at);
    const version = values.deactivate.slice(at + 1);
    if (!NAME_RE.test(name) || !VERSION_RE.test(version)) throw new Error("invalid name/version for --deactivate");
    runD1(`UPDATE model_versions SET active = 0 WHERE name = ${sqlString(name)} AND version = ${sqlString(version)};`, remote);
    return;
  }

  const [name, version, fileArg] = positional;
  if (!name || !version || !fileArg) throw new Error("Usage: publish-model.ts <name> <version> <file> [options] --local|--remote");
  if (!NAME_RE.test(name)) throw new Error(`name must match ${NAME_RE}: ${name}`);
  if (!VERSION_RE.test(version)) throw new Error(`version must match ${VERSION_RE}: ${version}`);
  const minAppVersion = values["min-app"] ?? "0.0.0";
  if (!VERSION_RE.test(minAppVersion)) throw new Error(`--min-app must match ${VERSION_RE}: ${minAppVersion}`);
  const filePath = resolve(process.cwd(), fileArg);
  if (!existsSync(filePath)) throw new Error(`file not found: ${filePath}`);

  const id = crypto.randomUUID();
  const now = Date.now();

  if (values.url) {
    // External host (Kokoro on GitHub): hash + size come from OUR local copy;
    // the client verifies the download against this sha256 regardless of source.
    const sha256 = await sha256File(filePath);
    const size = (await stat(filePath)).size;
    runD1(
      `INSERT INTO model_versions (id, name, version, file, r2_key, url, sha256, size, encrypted, wrapped_key, min_app_version, active, created_at)
       VALUES (${sqlString(id)}, ${sqlString(name)}, ${sqlString(version)}, ${sqlString(fileArg.split("/").pop()!)}, NULL, ${sqlString(values.url)}, ${sqlString(sha256)}, ${size}, 0, NULL, ${sqlString(minAppVersion)}, 1, ${now});`,
      remote,
    );
    console.log(`Registered ${name}@${version} -> ${values.url} (sha256 ${sha256})`);
    return;
  }

  const plain = flags.has("plain");
  let uploadPath = filePath;
  let key: Buffer | null = null;
  let tmpDir: string | null = null;

  // Read the master before any upload, so a missing one fails before the slow part.
  const master = plain ? null : Buffer.from(await readModelKeyMaster(remote), "base64");
  if (master && master.length !== 32) throw new Error("MODEL_KEY_MASTER must be 32 bytes, base64 (openssl rand -base64 32)");

  if (!plain) {
    key = randomBytes(32);
    tmpDir = await mkdtemp(join(tmpdir(), "publish-model-"));
    uploadPath = join(tmpDir, "model.enc");
    await encryptModel(filePath, uploadPath, key, modelAad(name, version));
  }

  try {
    const sha256 = await sha256File(uploadPath);
    const size = (await stat(uploadPath)).size;
    const r2Key = `models/${name}/${version}/${sha256}.${plain ? "bin" : "enc"}`;

    if (remote) {
      await uploadRemote(r2Key, uploadPath, size);
    } else {
      if (size > LOCAL_UPLOAD_LIMIT) {
        throw new Error(
          `${uploadPath} is ${size} bytes; wrangler r2 object put --local refuses over ${LOCAL_UPLOAD_LIMIT} bytes. Use --remote instead.`,
        );
      }
      uploadLocal(r2Key, uploadPath);
    }

    const wrappedKey = key && master ? await wrapKey(key, master) : null;

    runD1(
      `INSERT INTO model_versions (id, name, version, file, r2_key, url, sha256, size, encrypted, wrapped_key, min_app_version, active, created_at)
       VALUES (${sqlString(id)}, ${sqlString(name)}, ${sqlString(version)}, ${sqlString(fileArg.split("/").pop()!)}, ${sqlString(r2Key)}, NULL, ${sqlString(sha256)}, ${size}, ${plain ? 0 : 1}, ${wrappedKey ? sqlString(wrappedKey) : "NULL"}, ${sqlString(minAppVersion)}, 1, ${now});`,
      remote,
    );
    console.log(`Published ${name}@${version} -> ${r2Key} (sha256 ${sha256}, ${size} bytes${plain ? "" : ", encrypted"})`);
  } finally {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
