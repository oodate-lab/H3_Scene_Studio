import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createApp } from "../server.mjs";
import { runProcess } from "../lib/io.mjs";
import { info, workflow, project } from "./fixtures.mjs";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
test("HTTP batch executes sequentially, uses actual extracted last frame, writes SRT and blocks CSRF", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "h3-integration-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await runProcess("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=128x96:rate=24:duration=4.458333",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=4.458333",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    path.join(dir, "source.mp4"),
  ]);
  await runProcess("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=red:s=128x96",
    "-frames:v",
    "1",
    path.join(dir, "ref.png"),
  ]);
  const bytes = await fs.readFile(path.join(dir, "source.mp4"));
  let failHistory = false;
  let submissions = [],
    uploads = [],
    requestPaths = [];
  const mock = http.createServer(async (req, res) => {
    requestPaths.push(req.url);
    const json = (data) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    };
    if (req.url === "/system_stats") return json({ system: { os: "test" } });
    if (req.url === "/object_info") return json(info);
    if (req.url === "/queue")
      return json({ queue_running: [], queue_pending: [] });
    if (req.url === "/upload/image") {
      const chunks = [];
      for await (const b of req) chunks.push(b);
      const data = Buffer.concat(chunks);
      const name = data.toString("latin1").match(/filename="([^"]+)"/)[1];
      uploads.push({ name, data });
      return json({ name, type: "input", subfolder: "" });
    }
    if (req.url === "/prompt") {
      let text = "";
      for await (const b of req) text += b;
      const x = JSON.parse(text);
      submissions.push(x);
      return json({ prompt_id: "p" + submissions.length });
    }
    if (req.url.startsWith("/history/")) {
      const id = req.url.split("/").at(-1);
      if(failHistory)return json({[id]:{status:{completed:false,status_str:'error',messages:[['execution_error',{exception_message:'test failure'}]]}}});
      return json({
        [id]: {
          status: { completed: true, status_str: "success" },
          outputs: {
            7: {
              images: [
                { filename: "source.mp4", subfolder: "", type: "output" },
              ],
            },
          },
        },
      });
    }
    if (req.url.startsWith("/view?")) {
      res.setHeader("Content-Type", "video/mp4");
      return res.end(bytes);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => mock.close(r)));
  const app = await createApp({ dataDir: path.join(dir, "app"), port: 0 });
  t.after(() => app.close());
  const base = app.url,
    token = (await (await fetch(base + "/api/session")).json()).token;
  const post = async (route, data) => {
    const r = await fetch(base + "/api/" + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-H3-Token": token },
      body: JSON.stringify(data),
    });
    const value = await r.json();
    assert.ok(r.ok, value.error);
    return value;
  };
  const denied = await fetch(base + "/api/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(denied.status, 400);
  const cross = await fetch(base + "/api/run", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-H3-Token": token,
      Origin: "http://other.test",
    },
    body: "{}",
  });
  assert.equal(cross.status, 400);
  const asset = await (
    await fetch(base + "/api/assets", {
      method: "POST",
      headers: { "X-H3-Token": token, "X-Filename": "ref.png" },
      body: await fs.readFile(path.join(dir, "ref.png")),
    })
  ).json();
  const settings = {
    comfyUrl: `http://127.0.0.1:${mock.address().port}`,
    chainMode: "strict",
    pollMilliseconds: 5,
  };
  const p = structuredClone({ ...project, mode: "mv",version:2 });
  p.segments[0].references={selected:[{imageId:asset.id,role:'character',origin:'manual'}],excluded:[],locked:false};
  p.segments[1].references={selected:[],excluded:[],locked:false};
  for(const s of p.segments){s.characters=['A'];s.locations=['field'];s.inheritPrevious=s.transition==='inherit';}

  const payload = {
    project: p,
    imageCatalog: [{...asset,assetId:asset.id,role:"character",characters:["A"]}],
    settings,
    workflows: { ref: workflow(), base: workflow("base") },
    srt: "1\n00:00:03,000 --> 00:00:05,000\nふぐの夜\n",
  };
  const check = await post("preflight-run", payload);
  assert.equal(check.report[1].kind, "base");
  assert.equal(submissions.length, 0);
  await post("run", payload);
  let result;
  for (let i = 0; i < 200; i++) {
    result = await (await fetch(base + "/api/status")).json();
    if (!result.busy) break;
    await wait(50);
  }
  assert.equal(result.status, "completed", result.error);
  assert.equal(submissions.length, 2);
  assert.equal(result.results.length, 2);
  const second = submissions[1].prompt;
  const imageName = second[second["3"].inputs.first_frame[0]].inputs.image;
  assert.ok(imageName.endsWith("clip_01_last.png"));
  assert.ok(!second["3"].inputs.last_frame);
  const up = uploads.find((x) => x.name === imageName);
  const frame = await fs.readFile(
    path.join(dir, "app", "runs", result.id, "clip_01.last.png"),
  );
  assert.ok(
    up.data.includes(frame),
    "next upload must contain exactly the extracted frame bytes",
  );
  assert.equal(result.results[1].inheritedFrom, "clip_01");
  assert.notEqual(
    result.results[0].seeds[0].value,
    result.results[1].seeds[0].value,
  );
  const srt = await (
    await fetch(base + `/api/runs/${result.id}/clip_02.srt`)
  ).text();
  assert.ok(srt.includes("00:00:00,000 --> 00:00:01,000"));
  assert.ok(srt.includes("ふぐの夜"));
  const range = await fetch(base + `/api/runs/${result.id}/clip_01.mp4`, {
    headers: { Range: "bytes=0-99" },
  });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 100);
  // Recover a remote-completed clip after a hypothetical local processing interruption.
  const savedWorkflow = await fs.readFile(
    path.join(dir, "app", "runs", result.id, "clip_02.workflow.json"),
    "utf8",
  );
  const last = app.runner.state.results.pop();
  app.runner.state.status = "failed";
  app.runner.state.promptId = last.promptId;
  app.runner.state.pending = {
    id: last.id,
    promptId: last.promptId,
    outputId: "7",
    seeds: last.seeds,
  };
  await app.runner.persist();
  await post("resume", { id: result.id });
  for (let i = 0; i < 100; i++) {
    const s = await (await fetch(base + "/api/status")).json();
    if (!s.busy) {
      assert.equal(s.status, "completed", s.error);
      break;
    }
    await wait(30);
  }
  assert.equal(submissions.length, 2);
  assert.equal(
    await fs.readFile(
      path.join(dir, "app", "runs", result.id, "clip_02.workflow.json"),
      "utf8",
    ),
    savedWorkflow,
  );
  // Reopening a completed run must not submit any additional clips.
  await post("resume", { id: result.id });
  for (let i = 0; i < 100; i++) {
    const s = await (await fetch(base + "/api/status")).json();
    if (!s.busy) break;
    await wait(30);
  }
  assert.equal(submissions.length, 2);
  // Independent A/B plus zero-image scene: inspect actual HTTP submissions and run records.
  const other = await app.assets.add(await fs.readFile(path.join(dir,'ref.png')),'person-b.png');
  const isolated=structuredClone(payload);
  isolated.project.mode='anime';isolated.project.segments=Array.from({length:3},(_,i)=>({
    id:`scene_${i}`,durationSeconds:4,prompt:i<2?'<Picture 1> waves.':'A landscape.',transition:'cut',inheritPrevious:false,characters:[i===0?'A':'B'],locations:['field'],
    pictureBindings:i<2?{'1':i===0?asset.id:other.id}:{},
    references:{selected:i<2?[{imageId:i===0?asset.id:other.id,role:'character',origin:'manual',reason:'manual'}]:[],excluded:[],locked:i===1}
  }));
  isolated.imageCatalog=[{...asset,assetId:asset.id,role:'character',characters:['A']},{...other,assetId:other.id,role:'character',characters:['B']}];
  isolated.project.segments[1].references.excluded=[asset.id];
  isolated.planningImageCatalog=Array.from({length:13},(_,i)=>({...asset,id:'planning-only-'+i,assetId:asset.id}));
  await post('workspace',{modes:{anime:{refs:isolated.imageCatalog,project:isolated.project}}});
  const reloaded=await (await fetch(base+'/api/workspace')).json();
  assert.deepEqual(reloaded.modes.anime.project,isolated.project);
  const submissionStart=submissions.length;
  await app.runner.start(isolated);
  // Editing caller's objects during preflight must not alter this execution snapshot.
  isolated.project.segments[0].references.selected[0].imageId=other.id;
  const finish=async()=>{for(let i=0;i<250;i++){if(!app.runner.busy)return structuredClone(app.runner.state);await wait(30);}throw Error('run did not finish');};
  const isolatedResult=await finish();
  assert.equal(isolatedResult.status,'completed',isolatedResult.error);
  const sentPaths=submissions.slice(submissionStart).map(x=>Object.values(x.prompt).filter(n=>n.class_type==='LoadImage').map(n=>n.inputs.image));
  assert.equal(sentPaths[0].length,1);assert.ok(sentPaths[0][0].includes(asset.id));
  assert.equal(sentPaths[1].length,1);assert.ok(sentPaths[1][0].includes(other.id));
  assert.deepEqual(sentPaths[2],[]);
  assert.ok(submissions.slice(submissionStart).every(x=>!x.prompt[3].inputs.first_frame));
  assert.equal(isolatedResult.results[0].sentImages[0].imageId,asset.id);
  assert.equal(isolatedResult.results[1].sentImages[0].imageId,other.id);
  assert.deepEqual(isolatedResult.results[2].sentImages,[]);
  const archived=Buffer.from(await (await fetch(base+`/api/runs/${isolatedResult.id}/bundle.zip`)).arrayBuffer());
  let cursor=0, entries=new Map();
  while(archived.readUInt32LE(cursor)===0x04034b50){const size=archived.readUInt32LE(cursor+18),nl=archived.readUInt16LE(cursor+26),xl=archived.readUInt16LE(cursor+28),name=archived.subarray(cursor+30,cursor+30+nl).toString(),start=cursor+30+nl+xl;entries.set(name,archived.subarray(start,start+size));cursor=start+size;}
  assert.equal(JSON.parse(entries.get('input.json')).project.segments[0].references.selected[0].imageId,asset.id);
  assert.equal(JSON.parse(entries.get('input.json')).project.segments[1].references.locked,true);
  assert.deepEqual(JSON.parse(entries.get('input.json')).project.segments[1].references.excluded,[asset.id]);
  assert.equal(JSON.parse(entries.get('input.json')).planningImageCatalog.length,13);
  assert.ok(entries.has('scene_0.references.json'));assert.ok(entries.has(`assets/${asset.id}.png`));
  // A new failed run must not consume a previous run's successful frame.
  const failed=structuredClone(payload);failed.settings.chainMode='reference';
  failed.project.mode='anime';failed.project.segments[1].inheritanceReview=false;
  failHistory=true;const beforeFailure=submissions.length;
  await app.runner.start(failed);const failure=await finish();
  assert.equal(failure.status,'failed');assert.equal(submissions.length,beforeFailure+1);
  assert.equal(failure.results.length,0);assert.match(failure.held.find(x=>x.id==='clip_02').reason,/保留/);
  assert.ok(!uploads.some(x=>x.name.startsWith(failure.id)&&x.name.endsWith('clip_01_last.png')));

});
