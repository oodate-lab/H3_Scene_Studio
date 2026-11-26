import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { assert } from "./project.mjs";
export function safeName(s) {
  return (
    String(s)
      .normalize("NFKC")
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 64) || "project"
  );
}
export function localUrl(s) {
  const u = new URL(s || "http://127.0.0.1:8188");
  assert(
    u.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) &&
      !u.username &&
      !u.password &&
      u.pathname === "/" &&
      !u.search &&
      !u.hash,
    "ComfyUI URLはローカルHTTP（例 http://127.0.0.1:8188）にしてください",
  );
  return u.origin;
}
export async function fetchComfy(base, route, options = {}) {
  let r;
  try {
    r = await fetch(localUrl(base) + route, {
      ...options,
      redirect: "error",
      signal: options.signal || AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new Error(
      `ComfyUIに接続できません (${route})。起動状態・URL・待機時間を確認してください。${e.cause?.code || e.message}`,
    );
  }
  if (!r.ok) {
    const msg = (await r.text()).slice(0, 6000);
    throw new Error(`ComfyUI ${route}: HTTP ${r.status}\n${msg}`);
  }
  return r;
}
export async function comfyJson(base, route, body) {
  return (
    await fetchComfy(
      base,
      route,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    )
  ).json();
}
export function runProcess(
  command,
  args,
  { cwd, input = "", timeout = 120000, signal } = {},
) {
  return new Promise((resolve, reject) => {
    let out = "",
      err = "",
      settled = false;
    let child;
    const done = (e, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      e ? reject(e) : resolve(v);
    };
    const kill = () => {
      if (!child?.pid) return;
      if (process.platform === "win32")
        spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      else child.kill("SIGKILL");
    };
    const cancel = () => {
      kill();
      done(new Error("停止しました"));
    };
    const timer = setTimeout(() => {
      kill();
      done(new Error(`${path.basename(command)} がタイムアウトしました`));
    }, timeout);
    if (signal?.aborted) {
      cancel();
      return;
    }
    try {
      child = spawn(command, args, {
        cwd,
        windowsHide: true,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      done(e);
      return;
    }
    signal?.addEventListener("abort", cancel, { once: true });
    child.on("error", (e) =>
      done(
        new Error(
          e.code === "ENOENT"
            ? `${command} が見つかりません。インストールとPATHを確認してください`
            : e.message,
        ),
      ),
    );
    child.stdout.on("data", (b) => {
      out += b.toString("utf8");
      if (out.length > 8e6) {
        kill();
        done(new Error("プロセス出力が大きすぎます"));
      }
    });
    child.stderr.on("data", (b) => {
      err = (err + b.toString("utf8")).slice(-16000);
    });
    child.on("close", (code) =>
      code === 0
        ? done(null, { stdout: out, stderr: err })
        : done(
            new Error(
              `${path.basename(command)} 終了コード ${code}: ${err.slice(-5000)}`,
            ),
          ),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input, "utf8");
  });
}
export function signature(b) {
  if (
    b.length >= 24 &&
    b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return { ext: "png", mime: "image/png", kind: "image" };
  if (b.length >= 4 && b[0] === 255 && b[1] === 216 && b[2] === 255)
    return { ext: "jpg", mime: "image/jpeg", kind: "image" };
  if (
    b.length >= 12 &&
    b.toString("ascii", 0, 4) === "RIFF" &&
    b.toString("ascii", 8, 12) === "WEBP"
  )
    return { ext: "webp", mime: "image/webp", kind: "image" };
  if (
    b.toString("ascii", 0, 4) === "RIFF" &&
    b.toString("ascii", 8, 12) === "WAVE"
  )
    return { ext: "wav", mime: "audio/wav", kind: "audio" };
  if (
    b.toString("ascii", 0, 3) === "ID3" ||
    (b[0] === 255 && (b[1] & 0xe0) === 0xe0)
  )
    return { ext: "mp3", mime: "audio/mpeg", kind: "audio" };
  if (b.toString("ascii", 0, 4) === "fLaC")
    return { ext: "flac", mime: "audio/flac", kind: "audio" };
  throw new Error(
    "PNG / JPEG / WebP / MP3 / WAV / FLACの実ファイルを選択してください",
  );
}
export class AssetStore {
  constructor(root) {
    this.root = root;
    this.items = new Map();
  }
  async init() {
    await fs.mkdir(this.root, { recursive: true });
    try {
      this.items = new Map(
        JSON.parse(
          await fs.readFile(path.join(this.root, "index.json"), "utf8"),
        ).map((x) => [x.id, x]),
      );
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  async add(bytes, name) {
    const type = signature(bytes);
    assert(
      bytes.length <= (type.kind === "image" ? 25 : 100) * 1024 * 1024,
      "ファイルのサイズ上限を超えています",
    );
    const id = randomUUID();
    const asset = {
      id,
      name: String(name || id).slice(0, 180),
      ...type,
      size: bytes.length,
      contentHash: createHash("sha256").update(bytes).digest("hex"),
    };
    await fs.writeFile(this.file(asset), bytes);
    this.items.set(id, asset);
    await this.save();
    return asset;
  }
  async save() {
    await fs.writeFile(
      path.join(this.root, "index.json"),
      JSON.stringify([...this.items.values()]),
    );
  }
  get(id) {
    const a = this.items.get(typeof id === "object" ? id?.id : id);
    assert(a, "素材がありません。プロジェクトを再読込してください");
    return a;
  }
  file(a) {
    return path.join(this.root, `${a.id}.${a.ext}`);
  }
  async bytes(id) {
    return fs.readFile(this.file(this.get(id)));
  }
}
export async function uploadImage(base, bytes, name) {
  const form = new FormData();
  form.append("image", new Blob([bytes]), name);
  form.append("overwrite", "false");
  const data = await (
    await fetchComfy(base, "/upload/image", { method: "POST", body: form })
  ).json();
  assert(data.name, "ComfyUI画像アップロード結果が不正です");
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}
export async function atomicJson(file, value) {
  const tmp = file + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(value, null, 2));
  await fs.rename(tmp, file);
}
