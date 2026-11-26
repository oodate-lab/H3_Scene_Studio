import {fromUiWorkflow,compatibleTypes} from "./workflow-import.mjs";
import { randomInt } from "node:crypto";
import { assert, frames, buildPrompt } from "./project.mjs";
const CLASSES = {
  ref: "MiniMaxH3ReferenceToVideo",
  base: "MiniMaxH3ImageToVideo",
};
export function apiWorkflow(raw, info) {
  if(Array.isArray(raw?.nodes))raw=fromUiWorkflow(raw,info);
  assert(
    raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      !Array.isArray(raw.nodes),
    "ComfyUIのAPI形式JSONを選んでください（画面用JSONは不可）",
  );
  const w = raw.prompt && typeof raw.prompt === "object" ? raw.prompt : raw;
  assert(
    Object.keys(w).length > 0 && Object.keys(w).length <= 2000,
    "ワークフローのノード数が不正です",
  );
  for (const [id, n] of Object.entries(w))
    assert(
      // ComfyUI API exports join nested subgraph IDs with colons.
      /^[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)*$/.test(id) &&
        n &&
        typeof n.class_type === "string" &&
        n.inputs &&
        typeof n.inputs === "object",
      `ノード ${id} がAPI形式ではありません`,
    );
  return structuredClone(w);
}
function portSignature(w,value,seen=new Set()) {
  if(!Array.isArray(value)||value.length!==2||!Number.isInteger(value[1]))return value;
  const id=String(value[0]);if(seen.has(id)||!w[id])return {unresolved:id};
  const node=w[id];
  if(['PrimitiveInt','PrimitiveFloat'].includes(node.class_type)&&value[1]===0)return node.inputs.value;
  const next=new Set(seen);next.add(id);
  return {class_type:node.class_type,slot:value[1],inputs:Object.fromEntries(Object.entries(node.inputs).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,portSignature(w,v,next)]))};
}
export function inspectWorkflow(raw, kind, info) {
  const w = apiWorkflow(raw,info);
  const targets = Object.entries(w).filter(
    ([, n]) => n.class_type === CLASSES[kind],
  );
  assert(
    targets.length === 1,
    `${CLASSES[kind]} が1個あるワークフローが必要です（検出 ${targets.length}）`,
  );
  const [target, n] = targets[0];
  const editable = Object.entries(w).flatMap(([id, node]) =>
    Object.entries(node.inputs)
      .filter(([, v]) => typeof v === "string")
      .map(([input]) => ({
        node: id,
        input,
        label: `${id} · ${node.class_type} · ${input}`,
      })),
  );
  const outputs = Object.entries(w).filter(([, n]) =>
    ["SaveVideo", "VHS_VideoCombine"].includes(n.class_type) || (info?.[n.class_type]?.output_node && typeof n.inputs.filename_prefix==='string' && Object.values({...info[n.class_type].input?.required,...info[n.class_type].input?.optional}).some(spec=>spec?.[0]==='VIDEO')),
  );
  let prompt = { node: target, input: "prompt" };
  if (Array.isArray(n.inputs.prompt)) {
    const candidates = [];
    const seen = new Set();
    const trace = (id) => {
      if (seen.has(id) || !w[id]) return;
      seen.add(id);
      for (const [input, v] of Object.entries(w[id].inputs)) {
        if (
          typeof v === "string" &&
          /^(text|prompt|value|string)$/i.test(input)
        )
          candidates.push({ node: id, input });
        else if (Array.isArray(v) && typeof v[1] === "number")
          trace(String(v[0]));
      }
    };
    trace(String(n.inputs.prompt[0]));
    if (candidates.length === 1) prompt = candidates[0];
  }
  return {
    workflow:w,
    target,
    kind,
    prompt,
    editable,
    outputs: outputs.map(([id, n]) => ({ id, class_type: n.class_type })),
    seeds: Object.entries(w).flatMap(([id, n]) =>
      Object.entries(n.inputs)
        .filter(
          ([k, v]) =>
            ["seed", "noise_seed"].includes(k) && typeof v === "number",
        )
        .map(([input]) => ({ node: id, input })),
    ),
    dimensions: { width: n.inputs.width, height: n.inputs.height, widthSignature:portSignature(w,n.inputs.width),heightSignature:portSignature(w,n.inputs.height) },
  };
}
function infoType(info, key) {
  return info?.input?.required?.[key]?.[0] ?? info?.input?.optional?.[key]?.[0];
}
export function validateGraph(w, info) {
  const errors = [];
  for (const [id, n] of Object.entries(w)) {
    const meta = info[n.class_type];
    if (!meta) {
      errors.push(`${id}: ${n.class_type} が未インストールです`);
      continue;
    }
    for (const [key, v] of Object.entries(n.inputs)) {
      if (!Array.isArray(v) || v.length !== 2 || typeof v[1] !== "number")
        continue;
      const source = w[v[0]],
        actual = source && info[source.class_type]?.output?.[v[1]];
      let expected = infoType(meta, key);
      if (
        n.class_type === CLASSES.ref &&
        /^ref_images\.ref_image_[0-8]$/.test(key)
      )
        expected = "IMAGE";
      if (
        n.class_type === CLASSES.ref &&
        /^ref_audios\.ref_audio_[0-2]$/.test(key)
      )
        expected = "AUDIO";
      if (!source || !actual)
        errors.push(`${id}.${key}: 接続先 ${v[0]}:${v[1]} が不正です`);
      else if (
        typeof expected === "string" &&
        !compatibleTypes(actual,expected)
      )
        errors.push(`${id}.${key}: ${actual} → ${expected} の型不一致`);
    }
  }
  assert(!errors.length, errors.join("\n"));
}
export function patchWorkflow({
  raw,
  kind,
  project,
  scene,
  refs,
  first,
  last,
  audio,
  prefix,
  mapping = {},
  info,
  anchorIndex = 0,
  referenceRoles = [],
}) {
  const w = apiWorkflow(raw,info);
  const found = inspectWorkflow(w, kind,info);
  const target = w[found.target];
  const createdImages = new Set();
  const used = new Set(Object.keys(w));
  let next = 1;
  const add = (class_type, inputs) => {
    while (used.has(String(next))) next++;
    const id = String(next++);
    used.add(id);
    w[id] = { class_type, inputs };
    if(class_type === "LoadImage") createdImages.add(id);
    return [id, 0];
  };
  const referenceCount = refs.length;
  assert(
    kind === "base" || (referenceCount >= 0 && referenceCount <= 9),
    "参照画像は0〜9枚です",
  );
  for (const key of Object.keys(target.inputs))
    if (
      /^(ref_images|ref_audios|ref_videos|ref_video_audios)(\.|$)/.test(key) ||
      ["first_frame", "last_frame"].includes(key)
    )
      delete target.inputs[key];
  if (kind === "ref") {
    refs.forEach(
      (file, i) =>
        (target.inputs[`ref_images.ref_image_${i}`] = add("LoadImage", {
          image: file,
        })),
    );
    if (audio) {
      assert(
        target.inputs.audio_vae,
        "参照音声には audio_vae のVAE接続が必要です",
      );
      target.inputs["ref_audios.ref_audio_0"] = add("LoadAudio", { audio });
    }
  } else {
    assert(
      !audio,
      "FL2VAは参照音声入力に非対応です。MVは「原曲を後付け」を選択してください",
    );
    if (first) target.inputs.first_frame = add("LoadImage", { image: first });
    if (last) target.inputs.last_frame = add("LoadImage", { image: last });
  }
  assert(target.inputs.vae, "H3ノードの動画VAE接続が必要です");
  const built = buildPrompt(project, scene, {
    kind,
    count: referenceCount,
    roles: referenceRoles,
    anchorIndex,
    audio: !!audio,
    first: !!first,
    last: !!last,
  });
  const p = mapping.prompt || found.prompt;
  assert(
    w[p.node] && typeof w[p.node].inputs[p.input] === "string",
    "プロンプトの割当先は編集可能な文字列にしてください",
  );
  if (p.node !== found.target || p.input !== "prompt") {
    const upstream = new Set();
    const trace = (id) => {
      if (upstream.has(id) || !w[id]) return;
      upstream.add(id);
      for (const v of Object.values(w[id].inputs))
        if (Array.isArray(v) && typeof v[1] === "number") trace(String(v[0]));
    };
    if (Array.isArray(target.inputs.prompt))
      trace(String(target.inputs.prompt[0]));
    assert(
      upstream.has(p.node),
      "選択した文字列入力はH3のpromptに接続されていません",
    );
  }
  w[p.node].inputs[p.input] = built.prompt;
  // The native H3 conditioning node creates the latent; duration must be changed here.
  target.inputs.length = frames(scene.durationSeconds);
  for (const n of Object.values(w))
    if (n.class_type === "EmptyMiniMaxH3LatentAV")
      n.inputs.length = frames(scene.durationSeconds);
  const outputId =
    mapping.outputNode ||
    (found.outputs.length === 1 ? found.outputs[0].id : null);
  assert(
    outputId && found.outputs.some((o) => o.id === outputId),
    "動画保存ノードが複数または未検出です。出力ノードIDを指定してください",
  );
  const reachable = new Set();
  const walk = (id) => {
    if (reachable.has(id) || !w[id]) return;
    reachable.add(id);
    for (const v of Object.values(w[id].inputs))
      if (Array.isArray(v) && v.length === 2 && typeof v[1] === "number")
        walk(String(v[0]));
  };
  walk(outputId);
  assert(
    reachable.has(found.target),
    "選択した保存ノードへH3ノードが接続されていません",
  );
  const output = w[outputId];
  assert(
    typeof output.inputs.filename_prefix === "string",
    `${outputId}.filename_prefix が編集可能ではありません`,
  );
  output.inputs.filename_prefix = prefix;
  if (output.class_type === "VHS_VideoCombine") {
    assert(
      output.inputs.save_output !== false,
      "VHSのsave_outputを有効にしてください",
    );
    output.inputs.frame_rate = 24;
    assert(
      String(output.inputs.format).includes("video/"),
      "VHS出力は動画形式にしてください",
    );
  }
  for (const n of Object.values(w))
    if (n.class_type === "CreateVideo" && typeof n.inputs.fps === "number")
      n.inputs.fps = 24;
  const seedTargets = [...found.seeds, ...(mapping.seeds || [])];
  let seeds = [];
  const visited = new Set();
  for (const x of seedTargets) {
    if(!reachable.has(x.node))continue;
    const key = `${x.node}.${x.input}`;
    if (visited.has(key)) continue;
    visited.add(key);
    assert(
      x.node && x.input && typeof w[x.node]?.inputs[x.input] === "number",
      `Seed割当 ${key} が不正です`,
    );
    let max = Number.MAX_SAFE_INTEGER;
    const range = info?.[w[x.node].class_type]?.input?.required?.[x.input]?.[1];
    if (range?.max) max = Math.min(max, range.max);
    const value = randomInt(0, Math.min(max, 2 ** 48 - 1));
    w[x.node].inputs[x.input] = value;
    seeds.push({ node: x.node, input: x.input, value });
  }
  // Submit only the selected output's dependency closure. Unused stale branches cannot execute.
  for(const id of Object.keys(w)) if(!reachable.has(id)) delete w[id];
  const tracesTarget = (id,seen=new Set())=> {
    if(id===found.target)return true;if(seen.has(id)||!w[id])return false;seen.add(id);
    return Object.values(w[id].inputs).some(v=>Array.isArray(v)&&typeof v[1]==='number'&&tracesTarget(String(v[0]),seen));
  };
  for(const [id,n] of Object.entries(w)) {
    const outputs=info?.[n.class_type]?.output||[];
    if(outputs.includes('CONDITIONING') && id!==found.target && !tracesTarget(id))
      throw Error(`${scene.id}: H3と独立した条件付けが残っています (${id})`);
    if(/Load|Loader/i.test(n.class_type) && outputs.some(t=>['IMAGE','MASK','LATENT','CONDITIONING','CLIP_VISION_OUTPUT'].includes(t)) && !createdImages.has(id))
      throw Error(`${scene.id}: 未選択画像・条件付けの読み込み経路です (${id})`);
    if(n.class_type === "LoadImage" && !createdImages.has(id))
      throw Error(`${scene.id}: テンプレートに未選択画像の経路が残っています (${id})。画像条件付けを除去してください`);
    if(/Load.*(Image|Video)|Image.*Loader|Video.*Loader/.test(n.class_type) && !createdImages.has(id))
      throw Error(`${scene.id}: 管理外の画像・動画入力経路です (${id})`);
    if([CLASSES.ref,CLASSES.base].includes(n.class_type) && id!==found.target)
      throw Error(`${scene.id}: 別のH3条件付けが残っています (${id})`);
    for(const [key,v] of Object.entries(n.inputs)) {
      if(typeof v==='string' && /\.(png|jpe?g|webp|mp4|webm)(?:\s*\[input\])?$/i.test(v) && !createdImages.has(id))
        throw Error(`${scene.id}: 管理外の画像ファイル入力です (${id}.${key})`);
    }
  }
  if (info) validateGraph(w, info);
  return {
    workflow: w,
    outputId,
    seeds,
    prompt: built.prompt,
    repairs: built.repairs,
    frames: frames(scene.durationSeconds),
  };
}
