import path from "node:path";
import fs from "node:fs/promises";
import { runProcess, fetchComfy } from "./io.mjs";
import { assert } from "./project.mjs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
export async function mediaInfo(file, settings = {}) {
  const p = await runProcess(settings.ffprobe || "ffprobe", [
    "-v",
    "error",
    "-show_streams",
    "-show_format",
    "-of",
    "json",
    file,
  ]);
  return JSON.parse(p.stdout);
}
export async function checkMedia(settings) {
  await runProcess(settings.ffmpeg || "ffmpeg", ["-version"]);
  await runProcess(settings.ffprobe || "ffprobe", ["-version"]);
}
export async function downloadVideo(base, descriptor, file) {
  assert(
    descriptor &&
      typeof descriptor.filename === "string" &&
      !descriptor.filename.includes(".."),
    "出力動画のファイル名が不正です",
  );
  assert(
    ["output", "temp"].includes(descriptor.type || "output"),
    "出力タイプが不正です",
  );
  const params = new URLSearchParams({
    filename: descriptor.filename,
    subfolder: descriptor.subfolder || "",
    type: descriptor.type || "output",
  });
  const r = await fetchComfy(base, `/view?${params}`, {
    signal: AbortSignal.timeout(600000),
  });
  let size = 0;
  const limit = new Transform({
    transform(b, e, cb) {
      size += b.length;
      cb(size > 2 * 1024 ** 3 ? new Error("動画が2GBを超えています") : null, b);
    },
  });
  await pipeline(Readable.fromWeb(r.body), limit, createWriteStream(file));
  assert(size > 0, "動画が空です");
}
export function chooseVideo(history, outputId) {
  const output = history.outputs?.[outputId];
  assert(output, `保存ノード ${outputId} の出力がありません`);
  const files = Object.values(output)
    .flatMap((v) => (Array.isArray(v) ? v : []))
    .filter((x) => x && /\.(mp4|webm|mov|mkv)$/i.test(x.filename || ""));
  assert(
    files.length === 1,
    `保存ノード ${outputId}: 動画が${files.length}件あります。1クリップ1動画にしてください`,
  );
  return files[0];
}
export async function finalizeClip({
  input,
  output,
  frame,
  seconds,
  audio,
  settings,
  signal,
}) {
  const info = await mediaInfo(input, settings);
  const video = info.streams?.find((s) => s.codec_type === "video");
  assert(video, "出力に映像トラックがありません");
  const length = Number(video.duration || info.format?.duration);
  assert(
    length + 0.1 >= seconds,
    `動画が短すぎます（${length}秒 / 必要 ${seconds}秒）。保存FPS・フレーム数を確認してください`,
  );
  const args = ["-hide_banner", "-loglevel", "error", "-y", "-i", input];
  if (audio) args.push("-i", audio);
  args.push(
    "-map",
    "0:v:0",
    "-map",
    audio ? "1:a:0" : "0:a?",
    "-t",
    String(seconds),
    "-r",
    "24",
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    output,
  );
  await runProcess(settings.ffmpeg || "ffmpeg", args, {
    timeout: 600000,
    signal,
  });
  // Decode every frame and overwrite one PNG: the actual last decoded frame, never a guessed seek offset.
  await runProcess(
    settings.ffmpeg || "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      output,
      "-map",
      "0:v:0",
      "-an",
      "-fps_mode",
      "passthrough",
      "-update",
      "1",
      frame,
    ],
    { timeout: 600000, signal },
  );
  const stat = await fs.stat(frame);
  assert(stat.size > 0, "最終フレームを抽出できませんでした");
  return { width: video.width, height: video.height, duration: seconds };
}
