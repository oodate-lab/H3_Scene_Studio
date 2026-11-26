import {mockPlanner} from "./planning-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { AssetStore, runProcess } from "../lib/io.mjs";
import { generateProject } from "../lib/codex.mjs";
import { Runner } from "../lib/runner.mjs";
import http from "node:http";
test(
  "mock Codex reads stdin, attached images and schema, then returns normalized JSON",
  {
    skip:
      process.platform === "win32"
        ? "POSIX mock executable; real Windows CLI check listed in README"
        : false,
  },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "h3-codex-test-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const fake = path.join(dir, "fake-codex");
    await fs.writeFile(fake,mockPlanner);
    await fs.chmod(fake, 0o700);
    const assets = new AssetStore(path.join(dir, "assets"));
    await assets.init();
    const a = await assets.add(
      Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex"),
      "ref.png",
    );
    const result = await generateProject(
      {
        mode: "anime",
        story: "hello `do not execute` $(echo unsafe)",
        refs: [a.id],
        totalDurationSeconds: 10,
        segmentSeconds: 5,
      },
      assets,
      { codex: fake },
      new AbortController().signal,
    );
    assert.deepEqual(
      result.segments.map((s) => s.durationSeconds),
      [5, 5],
    );
    assert.equal(result.totalDurationSeconds, 10);
  },
);
test("child process cancellation terminates long-running command", async () => {
  const c = new AbortController();
  const p = runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
    signal: c.signal,
  });
  setTimeout(() => c.abort(), 30);
  await assert.rejects(p, /停止/);
});
test("cancel interrupts only this applications currently running prompt", async (t) => {
  let interrupted = 0,
    deleted = [];
  let running = "other";
  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/queue" && req.method === "GET")
      return res.end(
        JSON.stringify({
          queue_running: [[0, running]],
          queue_pending: [[1, "ours"]],
        }),
      );
    if (req.url === "/interrupt") interrupted++;
    if (req.method === "POST" && req.url === "/queue") {
      let s = "";
      for await (const b of req) s += b;
      deleted = JSON.parse(s).delete;
    }
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const runner = new Runner("", null);
  runner.state.promptId = "ours";
  runner.state.comfyUrl = `http://127.0.0.1:${server.address().port}`;
  await runner.cancel();
  assert.equal(interrupted, 0);
  assert.deepEqual(deleted, ["ours"]);
  running = "ours";
  await runner.cancel();
  assert.equal(interrupted, 1);
});
