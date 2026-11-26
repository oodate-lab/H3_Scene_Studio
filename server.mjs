import { autoLoadedImages } from "./lib/auto-images.mjs";
import { reflectScenes } from "./lib/planning.mjs";
import { runArchive } from "./lib/zip.mjs";
import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";
import { AssetStore, comfyJson, atomicJson } from "./lib/io.mjs";
import { Runner } from "./lib/runner.mjs";
import { inspectWorkflow } from "./lib/workflow.mjs";
import { templateProject, normalizeProject, assert } from "./lib/project.mjs";
import { generateProject, analyzeImages, testCodex } from "./lib/codex.mjs";
export const MAX_REQUEST_HEADER_BYTES = 128 * 1024;
const root = path.dirname(fileURLToPath(import.meta.url));
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".srt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
};
async function body(req, max = 16 * 1024 * 1024) {
  let size = 0,
    buf = [];
  for await (const part of req) {
    size += part.length;
    assert(size <= max, "入力サイズの上限を超えています");
    buf.push(part);
  }
  return Buffer.concat(buf);
}
export async function createApp({
  dataDir = process.env.H3_DATA_DIR || path.join(root, "data"),
  port = Number(process.env.PORT || 3030),
} = {}) {
  await fs.mkdir(dataDir, { recursive: true });
  const assets = new AssetStore(path.join(dataDir, "assets"));
  await assets.init();
  const token = randomBytes(32).toString("hex"),
    listeners = new Set();
  let planner = null;
  const runner = new Runner(path.join(dataDir, "runs"), assets, (state) => {
    for (const r of listeners) r.write(`data: ${JSON.stringify(state)}\n\n`);
  });
  await runner.init();
  const json = (res, data, status = 200) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  };
  const file = async (req, res, p) => {
    const stat = await fs.stat(p);
    let start = 0,
      end = stat.size - 1,
      status = 200;
    const headers = {
      "Content-Type": types[path.extname(p)] || "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (req.headers.range) {
      const m = req.headers.range.match(/^bytes=(\d+)-(\d*)$/);
      if (!m || +m[1] >= stat.size) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      start = +m[1];
      end = m[2] ? Math.min(+m[2], end) : end;
      assert(end >= start, "Rangeが不正です");
      status = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
    }
    headers["Content-Length"] = Math.max(0, end - start + 1);
    res.writeHead(status, headers);
    if (req.method === "HEAD") res.end();
    else createReadStream(p, { start, end }).pipe(res);
  };
  const server = http.createServer({maxHeaderSize:MAX_REQUEST_HEADER_BYTES},async (req, res) => {
    try {
      const address = server.address();
      const allowed = new Set([
        `127.0.0.1:${address.port}`,
        `localhost:${address.port}`,
      ]);
      assert(allowed.has(req.headers.host), "Hostを拒否しました");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
      );
      const u = new URL(req.url, "http://127.0.0.1"),
        route = u.pathname;
      if (req.headers.origin)
        assert(
          req.headers.origin === `http://${req.headers.host}`,
          "同一オリジン以外の操作を拒否しました",
        );
      if (!["GET", "HEAD"].includes(req.method)) {
        assert(req.method === "POST", "POSTを使用してください");
        assert(
          req.headers["x-h3-token"] === token,
          "操作トークンが不正です。画面を更新してください",
        );
      }
      if (route === "/api/session")
        return json(res, { token, version: "1.5.1" });
      if (route === "/api/status")
        return json(res, { ...runner.state, busy: runner.busy, planner });
      if (route === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`data: ${JSON.stringify(runner.state)}\n\n`);
        listeners.add(res);
        const timer = setInterval(() => res.write(": heartbeat\n\n"), 20000);
        req.on("close", () => {
          listeners.delete(res);
          clearInterval(timer);
        });
        return;
      }
      if (route.startsWith("/api/assets/") && req.method === "GET") {
        const a = assets.get(route.split("/").at(-1));
        return file(req, res, assets.file(a));
      }
      if (route.startsWith("/api/runs/") && req.method === "GET") {
        const [, , , id, name] = route.split("/");
        assert(
          /^[a-f0-9-]{36}$/.test(id) &&
            /^[a-zA-Z0-9_.-]+$/.test(name) &&
            !name.includes(".."),
          "パスが不正です",
        );
        if(name === 'bundle.zip') {
          assert(!runner.busy || runner.state.id!==id, "実行中のZIPは確定していません。完了または停止後に保存してください");
          const bytes=await runArchive(path.join(dataDir,'runs',id),assets);
          res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':`attachment; filename="h3-run-${id}.zip"`});return res.end(bytes);
        }
        return file(req, res, path.join(dataDir, "runs", id, name));
      }
      if (route === "/api/assets" && req.method === "POST") {
        assert(
          !runner.busy && !planner?.running,
          "生成中は素材を変更できません",
        );
        const bytes = await body(req, 100 * 1024 * 1024);
        return json(
          res,
          await assets.add(
            bytes,
            decodeURIComponent(req.headers["x-filename"] || "asset"),
          ),
        );
      }
      if (route === "/api/workspace" && req.method === "GET") {
        try {
          return json(
            res,
            JSON.parse(
              await fs.readFile(path.join(dataDir, "workspace.json"), "utf8"),
            ),
          );
        } catch (e) {
          if (e.code === "ENOENT") return json(res, null);
          throw e;
        }
      }
      if (route.startsWith("/api/") && req.method === "POST") {
        assert(
          String(req.headers["content-type"]).includes("application/json"),
          "JSON形式で送信してください",
        );
        const input = JSON.parse((await body(req)).toString("utf8"));
        if (route === "/api/workspace") {
          await atomicJson(path.join(dataDir, "workspace.json"), input);
          return json(res, { ok: true });
        }
        if (route === "/api/test-connection") {
          const stats = await comfyJson(input.comfyUrl, "/system_stats");
          return json(res, { ok: true, stats });
        }
        if (route === "/api/test-codex")
          return json(res, { version: await testCodex(input.codex) });
        if (route === "/api/workflow-inspect") {
          let info=Array.isArray(input.workflow?.nodes)?await comfyJson(input.comfyUrl||"http://127.0.0.1:8188","/object_info"):undefined;
          let result=inspectWorkflow(input.workflow,input.kind,info);
          if(!result.outputs.length&&!info){info=await comfyJson(input.comfyUrl||"http://127.0.0.1:8188","/object_info");result=inspectWorkflow(input.workflow,input.kind,info);}
          return json(res,result);
        }
        if (route === "/api/template-project")
          return json(res, templateProject(input));
        if (route === "/api/normalize-project")
          return json(res, normalizeProject(input));
        if (route === "/api/preflight-run") {
          assert(!runner.busy && !planner?.running, "別の処理を実行中です");
          const { info, ...check } = await runner.preflight(input);
          return json(res, check);
        }
        if (route === "/api/run") {
          assert(!planner?.running, "AI構成を生成中です");
          return json(res, await runner.start(input));
        }
        if (route === "/api/resume") {
          assert(!planner?.running, "AI構成を生成中です");
          return json(res, await runner.start(null, input.id));
        }
        if (route === "/api/cancel") {
          if (planner?.running) planner.controller.abort();
          else await runner.cancel();
          return json(res, { ok: true });
        }
        if (["/api/generate-project","/api/analyze-images","/api/auto-images"].includes(route)) {
          assert(!runner.busy && !planner?.running, "別の処理を実行中です");
          const id = randomUUID();
          const control = new AbortController();
          planner = {
            id,
            running: true,
            mode: input.mode,
            controller: control,
          };
          const update=({images,...progress})=>{planner={...planner,progress,...(images?{analysisImages:images}:{})};};
          const job=route==='/api/auto-images' ? autoLoadedImages(input,assets,input.settings||{},control.signal,update) : route==='/api/analyze-images'
            ? analyzeImages(input,assets,input.settings||{},control.signal,update).then(result=>{
                const project=input.previousProject?normalizeProject(input.previousProject):null;
                const reflected=project?reflectScenes(project,result.images,input.generationCatalog||[],null,{usePlannerChoices:false}):null;
                if(project)project.planning={images:result.images,annotations:result.annotations,generationCatalog:reflected.generationCatalog,analyzedAt:new Date().toISOString()};
                return {analysisOnly:true,...result,project:reflected?.project||null,generationCatalog:reflected?.generationCatalog||input.generationCatalog||[]};
              })
            : generateProject(input, assets, input.settings || {}, control.signal,update);
          job
            .then(
              (project) =>
                (planner = { id, running: false, mode: input.mode, ...(project.analysisOnly?{analysis:project}:{project}) }),
            )
            .catch(
              (e) =>
                (planner = {
                  id,
                  running: false,
                  mode: input.mode,
                  error: e.message,
                  analysisImages: planner.analysisImages,
                }),
            );
          return json(res, { id });
        }
        if (route === "/api/diagnostics")
          return json(res, {
            node: process.version,
            platform: process.platform,
            assets: assets.items.size,
            run: runner.state.id || null,
          });
        return json(res, { error: "APIがありません" }, 404);
      }
      const staticFiles = {
        "/": "index.html",
        "/index.html": "index.html",
        "/app.js": "app.js",
        "/references.js": "references.js",
        "/style.css": "style.css",
      };
      if (staticFiles[route] && ["GET", "HEAD"].includes(req.method))
        return file(req, res, path.join(root, "public", staticFiles[route]));
      return json(res, { error: "見つかりません" }, 404);
    } catch (e) {
      if (!res.headersSent) json(res, { error: e.message }, 400);
      else res.end();
    }
  });
  // Parser failures occur before the request handler. Do not log/echo Cookie or rawPacket.
  const failedSockets=new WeakSet();
  server.on('clientError',(error,socket)=>{
    if(failedSockets.has(socket))return;failedSockets.add(socket);
    if(error.code==='ECONNRESET'||!socket.writable||socket.writableLength){socket.destroy();return;}
    const overflow=error.code==='HPE_HEADER_OVERFLOW';
    const status=overflow?'431 Request Header Fields Too Large':'400 Bad Request';
    const body=Buffer.from(overflow
      ?'<!doctype html><html lang="ja"><meta charset="utf-8"><title>HTTP 431</title><h1>リクエストのヘッダーが大きすぎます</h1><p>ブラウザーから送られたCookieなどが128KBの上限を超えました。</p><p>同じURLをシークレット・プライベートウィンドウで開くか、この接続先のCookieを確認してください。</p><p>保存済みの作品・画像・生成済みファイルをリセットする必要はありません。</p></html>'
      :'Bad Request','utf8');
    socket.end(Buffer.concat([Buffer.from(`HTTP/1.1 ${status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n\r\n`),body]));
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    server,
    runner,
    assets,
    url: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      for (const r of listeners) r.end();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const app = await createApp();
  console.log(
    `H3 Scene Studio: ${app.url}\n終了するには Ctrl+C を押してください。`,
  );
}
