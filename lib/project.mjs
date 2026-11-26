import { initScene } from "../public/references.js";
export const NO_TEXT =
  "No on-screen text, subtitles, captions, lyrics, speech bubbles, titles, logos, watermarks or UI.";
export const REF_FIELDS = [
  "subject_definitions",
  "summary",
  "retention_analysis",
  "detailed_description",
  "overall_soundscape",
  "non_diegetic_music",
];
export const BASE_FIELDS = [
  "integrated_multimodal_description",
  "overall_soundscape",
  "non_diegetic_music",
];
export function assert(ok, message) {
  if (!ok) throw new Error(message);
}
export function bounded(x, min, max, name) {
  x = Number(x);
  assert(
    Number.isFinite(x) && x >= min && x <= max,
    `${name}: ${min}〜${max}で入力してください`,
  );
  return x;
}
export function frames(seconds) {
  return 5 + 17 * Math.ceil((Math.ceil(seconds * 24) - 5) / 17);
}
export function splitDuration(total, segment) {
  total = bounded(total, 4, 300, "全体尺");
  segment = bounded(segment, 4, 15, "シーン尺");
  const count = Math.ceil(total / segment);
  const units = Math.round(total * 24);
  const base = Math.floor(units / count);
  assert(base >= 96, "分割後が4秒未満になります。シーン尺を長くしてください");
  return Array.from(
    { length: count },
    (_, i) => (base + (i < units % count ? 1 : 0)) / 24,
  );
}
export function templateProject(input) {
  let start = 0;
  return normalizeProject({
    version: 2,
    mode: input.mode || "anime",
    title: input.title || "新しい作品",
    continuityBible:
      "Keep character appearance, costume, screen direction and lighting consistent.",
    segments: splitDuration(
      input.totalDurationSeconds || 30,
      input.segmentSeconds || 10,
    ).map((durationSeconds, i) => {
      const s = {
        id: `clip_${String(i + 1).padStart(2, "0")}`,
        number: i + 1,
        startSeconds: start,
        durationSeconds,
        synopsis: `シーン ${i + 1}：演出を入力`,
        transition: "cut",
        inheritPrevious: false,
        prompt: `[Shot 1] ${input.story || "Describe the action here."} Maintain coherent action and camera movement.`,
        enabled: true,
      };
      start += durationSeconds;
      return s;
    }),
  });
}
export function normalizeProject(raw) {
  assert(raw && typeof raw === "object", "プロジェクトJSONが不正です");
  assert(["anime", "mv"].includes(raw.mode), "mode は anime / mv です");
  assert(
    Array.isArray(raw.segments) &&
      raw.segments.length > 0 &&
      raw.segments.length <= 75,
    "シーン数は1〜75です",
  );
  const seen = new Set();
  let start = 0;
  const segments = raw.segments.map((s, i) => {
    const id = s.id || `clip_${String(i + 1).padStart(2, "0")}`;
    assert(
      /^[a-zA-Z0-9_-]{1,64}$/.test(id) && !seen.has(id),
      "シーンIDが不正または重複しています",
    );
    seen.add(id);
    const durationSeconds =
      Math.round(bounded(s.durationSeconds, 4, 15, `${id}の秒数`) * 24) / 24;
    assert(
      typeof s.prompt === "string" &&
        s.prompt.trim() &&
        s.prompt.length < 60000,
      `${id}: プロンプトを入力してください`,
    );
    const transition = s.transition || "cut";
    assert(["cut", "inherit"].includes(transition), "接続方法が不正です");
    const v = {
      ...s,
      id,
      number: i + 1,
      startSeconds: start,
      durationSeconds,
      transition,
      enabled: s.enabled !== false,
    };
    initScene(v);
    start += durationSeconds;
    return v;
  });
  assert(start <= 300.001, "合計300秒を超えています");
  return {
    ...raw,
    version: 2,
    segments,
    totalDurationSeconds: start,
    title: String(raw.title || "新しい作品").slice(0, 160),
  };
}
export function sections(prompt) {
  const out = {};
  const re =
    /^(subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music):\s*/gm;
  const hits = [...prompt.matchAll(re)];
  hits.forEach(
    (m, i) =>
      (out[m[1]] = prompt
        .slice(m.index + m[0].length, hits[i + 1]?.index ?? prompt.length)
        .trim()),
  );
  return out;
}
export function buildPrompt(
  project,
  scene,
  {
    kind = "ref",
    count = 1,
    roles = [],
    anchorIndex = 0,
    audio = false,
    first = false,
    last = false,
  } = {},
) {
  const repairs = [];
  const parts = sections(scene.prompt);
  let body =
    parts.detailed_description ||
    parts.integrated_multimodal_description ||
    scene.prompt;
  const visualOnly = body
    .replace(/<d>[\s\S]*?<\/d>/g, "")
    .replace(/[^.\n]*(?:no |without |do not |禁止|表示しない)[^.\n]*/gi, "");
  assert(
    !/(?:display|render|overlay|add|show)\s+(?:(?:the|a|some|visible|Japanese|on-screen)\s+)*(?:subtitles?|captions?|lyrics?|watermarks?|logos?|text)\b/i.test(
      visualOnly,
    ) && !/(?:字幕|歌詞|テキスト|ロゴ)を(?:表示|描画|追加)/.test(visualOnly),
    "画面に文字を表示する指示があります。歌詞はSRTへ移してください",
  );
  body = body.replace(/Lyric motion graphics\s*\([^)]*\)\s*:[^\n]*/gi, "");
  body = body.replace(
    /<d>\s*(?:\[(?:ja|jp|日本語)\])?\s*([^<]*[\u3040-\u30ff\u4e00-\u9fff][^<]*)<\/d>/gi,
    (all, t) => `<d>[Japanese] ${t.replace(/^\[Japanese\]\s*/, "")}</d>`,
  );
  if (!body.includes(NO_TEXT)) {
    body += `\n${NO_TEXT}`;
    repairs.push("画面文字禁止を適用");
  }
  body += `\nContinuity: ${(scene.references ? scene.continuityNotes : project.continuityBible) || "Keep the subjects specified in this scene consistent. Do not introduce additional people or locations."}`;
  if (scene.endState) body += `\nEnd state: ${scene.endState}`;
  if (kind === "base") {
    body = body.replace(
      /<(Picture|Subject)\s+\d+>/g,
      "the corresponding visible subject",
    );
    let instruction = "";
    if (first && last)
      instruction = `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from the final shot) aligns with the ${scene.durationSeconds.toFixed(2)}-second mark of the target video.`;
    else if (first)
      instruction =
        "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.";
    else if (last)
      instruction = `How the reference pictures align with the target video — <Picture 1> (from the final shot) aligns with the ${scene.durationSeconds.toFixed(2)}-second mark of the target video.`;
    if (first)
      body +=
        "\nBegin at the supplied first frame. Continue the existing pose, framing, lighting and action without a reset, fade or opening cut.";
    repairs.push("FL2VA用3セクションに構成");
    return {
      prompt: `${instruction}\n\nintegrated_multimodal_description: ${body}\noverall_soundscape: ${parts.overall_soundscape || "Natural ambience, breathing and action sounds synchronized to the scene."}\nnon_diegetic_music: ${project.mode === "mv" ? "N/A" : parts.non_diegetic_music || "N/A"}`,
      repairs,
    };
  }
  const clean = (x) =>
    String(x || "").replace(/<Picture\s+(\d+)>/g, (tag, n) => {
      if (+n <= count) return tag;
      throw new Error(`${scene.id}: ${tag} の参照画像がありません`);
    });
  let definitions = clean(parts.subject_definitions);
  for (let n = 1; n <= count; n++)
    if (!definitions.includes(`<Picture ${n}>`))
      definitions += `\n<Picture ${n}> is the supplied visual reference ${n}; preserve its visible identity, colors, proportions and style.`;
  for(let n=1;n<=count;n++) {
    if(roles[n-1]==='character') definitions += `\n<Picture ${n}> is a character appearance reference: use only the specified character's appearance, body and costume. Do not import its background or other people.`;
    if(roles[n-1]==='scene') definitions += `\n<Picture ${n}> is a location/composition reference for this scene. Do not import people not specified in this scene.`;
  }
  let retention =
    clean(parts.retention_analysis) ||
    "Preserve the identity, clothing, proportions and style of the referenced subjects.";
  if (anchorIndex) {
    definitions += `\n<Picture ${anchorIndex}> is the previous scene's final frame and the composition anchor for [Shot 1].`;
    body += `\nStart from the composition, pose and lighting in <Picture ${anchorIndex}>, and continue the action. No opening cut or fade.`;
    retention += `\n<Picture ${anchorIndex}> ([Shot 1] first frame): fully_preserved - preserve the composition and pose as the starting state.`;
  }
  if (audio) {
    definitions +=
      "\n<Audio 1> is a timing and performance reference for this clip.";
    body += "\nThe performance follows the rhythm and phrasing of <Audio 1>.";
    retention += "\n<Audio 1>: reference - follow timing and rhythm.";
  }
  return {
    prompt: `subject_definitions:\n${definitions}\nsummary:\n${clean(parts.summary) || "[reference generation] " + (scene.synopsis || "Generate the described scene.")}\nretention_analysis:\n${retention}\ndetailed_description:\n${clean(body)}\noverall_soundscape:\n${clean(parts.overall_soundscape) || "Natural ambience and synchronized physical action sounds."}\nnon_diegetic_music:\n${project.mode === "mv" ? "N/A" : clean(parts.non_diegetic_music) || "N/A"}`,
    repairs: [...new Set(repairs)],
  };
}
export function parseSrt(text) {
  if (!text?.trim()) return [];
  const toTime = (s) => {
    const m = s.match(/^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})$/);
    assert(m && +m[2] < 60 && +m[3] < 60, "SRTの時刻が不正です");
    return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000;
  };
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r/g, "")
    .trim()
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split("\n");
      if (/^\d+$/.test(lines[0])) lines.shift();
      const m = lines.shift()?.match(/^(\S+)\s+-->\s+(\S+)(?:\s.*)?$/);
      assert(m, "SRTの矢印・時刻を確認してください");
      const start = toTime(m[1]),
        end = toTime(m[2]);
      assert(
        end > start && lines.length,
        "SRTの終了時刻・本文を確認してください",
      );
      return { start, end, text: lines.join("\n") };
    });
}
export function localCues(cues, scene) {
  return cues
    .filter(
      (c) =>
        c.start < scene.startSeconds + scene.durationSeconds &&
        c.end > scene.startSeconds,
    )
    .map((c) => ({
      ...c,
      start: Math.max(0, c.start - scene.startSeconds),
      end: Math.min(scene.durationSeconds, c.end - scene.startSeconds),
    }));
}
export function formatSrt(cues) {
  const t = (s) => {
    let ms = Math.round(s * 1000);
    const h = Math.floor(ms / 3600000);
    ms %= 3600000;
    const m = Math.floor(ms / 60000);
    ms %= 60000;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(Math.floor(ms / 1000)).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
  };
  return cues
    .map((c, i) => `${i + 1}\n${t(c.start)} --> ${t(c.end)}\n${c.text}\n`)
    .join("\n");
}
export function audioNumbers(files) {
  const map = new Map();
  for (const f of files) {
    const m = f.name.replace(/\.[^.]+$/, "").match(/(\d+)$/);
    assert(m, `音声ファイル名の末尾にClip番号が必要です: ${f.name}`);
    const n = +m[1];
    assert(n > 0 && !map.has(n), `音声の番号が重複または不正です: ${f.name}`);
    map.set(n, f);
  }
  return map;
}
