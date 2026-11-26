import test from "node:test";
import assert from "node:assert/strict";
import {
  splitDuration,
  frames,
  buildPrompt,
  normalizeProject,
  parseSrt,
  localCues,
  audioNumbers,
} from "../lib/project.mjs";
import { patchWorkflow, validateGraph, apiWorkflow } from "../lib/workflow.mjs";
import { localUrl, signature } from "../lib/io.mjs";
import { workflow, info, project } from "./fixtures.mjs";
const p = normalizeProject(project);
test("duration grid covers exact requested time, and short tails are redistributed", () => {
  assert.deepEqual(splitDuration(16, 15), [8, 8]);
  for (const total of [4, 16, 30, 299, 300]) {
    const d = splitDuration(total, 15);
    assert.ok(d.every((x) => x >= 4 && x <= 15));
    assert.ok(Math.abs(d.reduce((a, b) => a + b, 0) - total) < 0.05);
    d.forEach((s) => {
      assert.equal(frames(s) % 17, 5);
      assert.ok(frames(s) / 24 >= s);
      assert.ok(frames(s) <= 362);
    });
  }
});
for (const count of [1, 2, 5, 9])
  test(`map ${count} images through IMAGE output 0, original graph unchanged`, () => {
    const raw = workflow(),
      copy = structuredClone(raw);
    const r = patchWorkflow({
      raw,
      kind: "ref",
      project: p,
      scene: p.segments[0],
      refs: Array.from({ length: count }, (_, i) => `${i}.png`),
      prefix: "test",
      info,
    });
    assert.deepEqual(raw, copy);
    const inputs = r.workflow["3"].inputs;
    assert.equal(
      Object.keys(inputs).filter((k) => k.startsWith("ref_images.")).length,
      count,
    );
    for (let i = 0; i < count; i++) {
      const link = inputs[`ref_images.ref_image_${i}`];
      assert.equal(link[1], 0);
      assert.equal(r.workflow[link[0]].inputs.image, `${i}.png`);
    }
    assert.equal(r.workflow["6"].inputs.fps, 24);
  });
test("FL2VA clears stale keyframes and applies last frame only to its scene", () => {
  const args = {
    raw: workflow("base"),
    kind: "base",
    project: p,
    scene: p.segments[1],
    refs: [],
    prefix: "test",
    info,
  };
  const a = patchWorkflow({ ...args, first: "actual-last.png" });
  assert.equal(
    a.workflow[a.workflow["3"].inputs.first_frame[0]].inputs.image,
    "actual-last.png",
  );
  assert.ok(!a.workflow["3"].inputs.last_frame);
  assert.ok(!a.prompt.includes("subject_definitions:"));
  assert.ok(a.prompt.includes("integrated_multimodal_description:"));
  const b = patchWorkflow(args);
  assert.ok(!b.workflow["3"].inputs.first_frame);
  assert.notEqual(a.seeds[0].value, b.seeds[0].value);
});
test("reject audio-to-VAE connection before submission", () => {
  const w = workflow();
  w["9"] = { class_type: "LoadAudio", inputs: { audio: "a.wav" } };
  w["3"].inputs.audio_vae = ["9", 0];
  assert.throws(() => validateGraph(w, info), /AUDIO → VAE/);
});
test("reject conditioning-to-image connection", () => {
  const w = workflow("base");
  w["3"].inputs.first_frame = ["3", 0];
  assert.throws(() => validateGraph(w, info), /CONDITIONING → IMAGE/);
});
test("audio wired independently of VAE, no implicit FL2VA fallback", () => {
  const raw = workflow();
  const r = patchWorkflow({
    raw,
    kind: "ref",
    project: p,
    scene: p.segments[0],
    refs: ["a.png"],
    audio: "song.wav",
    prefix: "test",
    info,
  });
  assert.deepEqual(r.workflow["3"].inputs.audio_vae, ["1", 0]);
  assert.equal(
    r.workflow[r.workflow["3"].inputs["ref_audios.ref_audio_0"][0]].class_type,
    "LoadAudio",
  );
  assert.throws(
    () =>
      patchWorkflow({
        raw: workflow("base"),
        kind: "base",
        project: p,
        scene: p.segments[0],
        refs: [],
        audio: "song.wav",
        prefix: "test",
        info,
      }),
    /非対応/,
  );
});
test("SRT crossing clip boundaries retains exact text", () => {
  const cues = parseSrt("1\n00:00:03,000 --> 00:00:05,000\nあなたと\nここに\n");
  assert.deepEqual(localCues(cues, p.segments[0]), [
    { start: 3, end: 4, text: "あなたと\nここに" },
  ]);
  assert.deepEqual(localCues(cues, p.segments[1]), [
    { start: 0, end: 1, text: "あなたと\nここに" },
  ]);
  assert.throws(() => parseSrt("1\n00:80:00,000 --> 01:00:00,000\na"), /不正/);
});
test("missing Picture references fail instead of silently retargeting", () => {
  const s = {
    ...p.segments[0],
    prompt:
      "detailed_description:\n<Picture 5> walks.\noverall_soundscape: footsteps\nnon_diegetic_music: N/A",
  };
  assert.throws(()=>buildPrompt(p,s,{count:1}),/参照画像がありません/);
  const b = buildPrompt(p, s, { count: 9 });
  assert.ok(b.prompt.includes("<Picture 9>"));
});
test("invalid API graph and duplicate IDs rejected", () => {
  assert.throws(() => apiWorkflow({ nodes: [] }), /API/);
  assert.throws(
    () =>
      normalizeProject({
        ...project,
        segments: [project.segments[0], project.segments[0]],
      }),
    /重複/,
  );
});
test("audio filenames and local URLs validated", () => {
  assert.equal(
    audioNumbers([{ name: "song_02.mp3" }, { name: "song_01.mp3" }]).get(1)
      .name,
    "song_01.mp3",
  );
  assert.throws(
    () => audioNumbers([{ name: "a_1.mp3" }, { name: "b_1.mp3" }]),
    /重複/,
  );
  assert.throws(() => audioNumbers([{ name: "song.mp3" }]), /番号/);
  assert.throws(() => localUrl("http://evil.example"), /ローカル/);
  assert.throws(() => signature(Buffer.from("not a png")), /実ファイル/);
});
test("contradictory rendered lyric instructions are blocked", () => {
  assert.throws(
    () =>
      buildPrompt(
        p,
        {
          ...p.segments[0],
          prompt: "[Shot 1] Show Japanese subtitles on screen.",
        },
        { count: 1 },
      ),
    /文字/,
  );
  assert.doesNotThrow(() =>
    buildPrompt(
      p,
      {
        ...p.segments[0],
        prompt:
          "[Shot 1] No subtitles. She says <d>[Japanese] 字幕を表示して</d>",
      },
      { count: 1 },
    ),
  );
});
test("no downstream route to selected video saver is rejected", () => {
  const w = workflow();
  w["5"].inputs.samples = ["10", 0];
  w["10"] = { class_type: "TestVAE", inputs: {} };
  assert.throws(
    () =>
      patchWorkflow({
        raw: w,
        kind: "ref",
        project: p,
        scene: p.segments[0],
        refs: ["a.png"],
        prefix: "x",
        info,
      }),
    /接続されていません/,
  );
});
test("prompt mapping must actually feed the H3 prompt input", () => {
  const w = workflow();
  w["9"] = { class_type: "Text", inputs: { text: "linked" } };
  const extraInfo = {
    ...info,
    Text: { input: { required: { text: ["STRING"] } }, output: ["STRING"] },
  };
  const args = {
    raw: w,
    kind: "ref",
    project: p,
    scene: p.segments[0],
    refs: ["x.png"],
    prefix: "x",
    info: extraInfo,
    mapping: { prompt: { node: "9", input: "text" } },
  };
  assert.throws(() => patchWorkflow(args), /promptに接続されていません/);
  w["3"].inputs.prompt = ["9", 0];
  const r = patchWorkflow(args);
  assert.match(r.workflow["9"].inputs.text, /subject_definitions/);
});
