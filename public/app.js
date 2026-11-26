import { tags, initScene, promptImageIds, bindPictures, addReference, removeReference, autoSelect, resetReferences, continuitySignature, needsInheritanceConfirmation, resolveReferences, renderPicturePrompt } from "./references.js";
const $ = (id) => document.getElementById(id);
let token = "",
  mode = "anime",
  busy = false,
  plannerId = null,
  lastRun = null,
  saveTimer,
  saveQueue = Promise.resolve(),
  renderKey = "";
const empty = () => ({
  title: "",
  story: "",
  total: 30,
  segment: 10,
  refs: [],
  promptRefs: [],
  audios: [],
  project: null,
  srt: "",
  lyricStyle: "turquoise",
});
const defaultState = () => ({
  modes: { anime: empty(), mv: empty() },
  settings: {
    comfyUrl: "http://127.0.0.1:8188",
    chainMode: "strict",
    audioMode: "replace",
    codex: "codex",
    model: "",
    timeoutMinutes: 60,
    codexTimeoutMinutes: 15,
    ffmpeg: "ffmpeg",
    ffprobe: "ffprobe",
  },
  workflows: {},
  mappings: {},
});
let state = defaultState();
const current = () => state.modes[mode];
function notice(message, error = false) {
  $("notice").hidden = false;
  $("notice").textContent = message;
  $("notice").className = error ? "error" : "";
}
async function api(route, body) {
  const r = await fetch(
    "/api/" + route,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-H3-Token": token },
          body: JSON.stringify(body),
        },
  );
  if(r.status===431)throw Error("HTTP 431：ヘッダーが大きすぎます。同じURLをシークレット・プライベートウィンドウで開いてください。作品のリセットは不要です。");
  const v = await r.json();
  if (!r.ok) throw Error(v.error || r.statusText);
  return v;
}
function guard(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      notice(e.message, true);
    }
  };
}
function el(tag, attrs = {}, text) {
  const n = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "checked" || k === "disabled") n[k] = v;
    else n.setAttribute(k, v);
  });
  if (text !== undefined) n.textContent = text;
  return n;
}
function collect() {
  const m = current();
  for (const k of ["title", "story", "srt", "lyricStyle"]) m[k] = $(k).value;
  m.total = +$("total").value;
  m.segment = +$("segment").value;
  if (m.project) {
    m.project.title = m.title;
    m.project.continuityBible = $("bible").value;
  }
  const map = {
    comfyUrl: "comfyUrl",
    chainMode: "chainMode",
    audioMode: "audioMode",
    codex: "codex",
    model: "model",
    timeout: "timeoutMinutes",
    codexTimeout: "codexTimeoutMinutes",
    ffmpeg: "ffmpeg",
    ffprobe: "ffprobe",
  };
  for (const [id, k] of Object.entries(map))
    state.settings[k] = ["timeout", "codexTimeout"].includes(id)
      ? +$(id).value
      : $(id).value;
  const seed = JSON.parse($("seedMapping").value || "{}");
  for (const kind of ["ref", "base"]) {
    state.mappings[kind] ||= {};
    state.mappings[kind].seeds = seed[kind] || [];
  }
}
function save() {
  clearTimeout(saveTimer);
  $("saveState").textContent = "保存中…";
  saveTimer = setTimeout(() => {
    try {
      collect();
      const copy = structuredClone(state);
      saveQueue = saveQueue
        .then(() => api("workspace", copy))
        .then(() => ($("saveState").textContent = "保存済み"))
        .catch((e) => {
          $("saveState").textContent = "保存失敗";
          notice(e.message, true);
        });
    } catch (e) {
      $("saveState").textContent = "入力を確認";
    }
  }, 450);
}
function payload() {
  collect();
  return {
    project: current().project,
    imageCatalog: structuredClone(current().refs),
    planningImageCatalog: structuredClone(current().promptRefs),
    audios: current().audios.map((a) => a.id),
    srt: current().srt,
    settings: state.settings,
    workflows: state.workflows,
    mappings: state.mappings,
  };
}
function fill() {
  const m = current();
  for (const k of ["title", "story", "total", "segment", "srt", "lyricStyle"])
    $(k).value = m[k];
  $("bible").value = m.project?.continuityBible || "";
  document
    .querySelectorAll("[data-mode]")
    .forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  $("mvPanel").hidden = mode !== "mv";
  $("modeHint").textContent =
    mode === "anime"
      ? "自然な日本語の台詞と環境音。画面内の字幕・文字は生成しません。"
      : "楽曲の世界観とパフォーマンス。歌詞はSRTで正確に重ねて表示します。";
  migrateCurrent();
  renderPromptRefs();
  renderRefs();
  renderScenes();
  renderAudios();
}
function fillSettings() {
  const map = {
    comfyUrl: "comfyUrl",
    chainMode: "chainMode",
    audioMode: "audioMode",
    codex: "codex",
    model: "model",
    timeout: "timeoutMinutes",
    codexTimeout: "codexTimeoutMinutes",
    ffmpeg: "ffmpeg",
    ffprobe: "ffprobe",
  };
  for (const [id, k] of Object.entries(map)) $(id).value = state.settings[k];
  $("seedMapping").value = JSON.stringify({
    ref: state.mappings.ref?.seeds || [],
    base: state.mappings.base?.seeds || [],
  });
  chainHint();
}
async function upload(file) {
  if (file.type.startsWith("image/")) {
    const bitmap = await createImageBitmap(file);
    bitmap.close();
  }
  const r = await fetch("/api/assets", {
    method: "POST",
    headers: {
      "X-H3-Token": token,
      "X-Filename": encodeURIComponent(file.name),
    },
    body: file,
  });
  if(r.status===431)throw Error("HTTP 431：ヘッダーが大きすぎます。同じURLをシークレット・プライベートウィンドウで開いてください。作品のリセットは不要です。");
  const a = await r.json();
  if (!r.ok) throw Error(a.error);
  return a;
}
async function addRefs(files) {
  if (busy) throw Error("生成中は素材を変更できません");
  const target = current();

  for (const f of files) {
    const a = await upload(f);
    if (a.kind !== "image") throw Error("画像を選択してください");
    target.refs.push({...a,assetId:a.id,analysis:{status:"pending"}});
  }
  renderRefs();
  save();
  notice('画像を登録しました。「AI構成」でタグ付けからPicture割り当てまで自動実行します。');
}
function migrateCurrent() {
  if(!Array.isArray(current().promptRefs))current().promptRefs=current().refs.map(a=>({...a}));
  for(const a of current().refs) {a.assetId ||= a.id; a.role ||= 'character';}
  if(current().project) for(const s of current().project.segments) {
    const legacy=!s.references; initScene(s);
    if(legacy)for(const m of s.prompt.matchAll(/<Picture\s+(\d+)>/g)) {
      const a=current().refs[+m[1]-1]; if(a)s.pictureBindings[m[1]]=a.id;
    }
  }
}
function renderRefs() {
  const host = $("refs");
  host.replaceChildren();
  current().refs.forEach((a, i) => {
    const card = el("div", { class: "ref-card" });
    card.append(
      el("img", { src: "/api/assets/" + (a.assetId||a.id), alt: a.name, loading:"lazy" }),
      el("small", {}, a.name),
      el(
        "button",
        {
          title: a.name + "を削除",
          onclick: () => {
            current().refs.splice(i, 1);
            renderScenes();
            renderRefs();
            save();
          },
          disabled: busy,
        },
        "×",
      ),
    );
    card.append(el('small',{},a.analysis?.status==='ready'?'分析済み':a.analysis?.status==='review'?'要確認':'AI構成で自動分析'),el('small',{},a.sceneNumbers?.length?'自動割当シーン：'+a.sceneNumbers.join(', '):'AI構成で自動割当'));
    const role=el('select',{'aria-label':a.name+'の用途',onchange:()=>{a.role=role.value;a.metadataManual=true;renderScenes();save();}});
    role.append(el('option',{value:'character'},'キャラクター参照'),el('option',{value:'scene'},'シーン参照')); role.value=a.role||'character'; card.append(role);
    for(const [field,label] of [['characters','人物タグ'],['locations','場所タグ'],['sceneIds','シーンID指定'],['tags','画像タグ']]) {
      const input=el('input',{value:tags(a[field]).join(', '),placeholder:label,'aria-label':a.name+label,oninput:()=>{a[field]=tags(input.value);a.metadataManual=true;save();}});card.append(input);
    }
    card.append(el('button',{class:'catalog-action',disabled:busy,onclick:()=>{
      if(!current().promptRefs.some(x=>x.id===a.id))current().promptRefs.push(structuredClone(a));renderPromptRefs();save();
    }},'構成資料にも追加'));
    host.append(card);
  });
  $("refCount").textContent = `${current().refs.length}枚 · 各シーン最大9枚`;
}
function renderAudios() {
  $("audioList").textContent =
    current()
      .audios.map((a) => a.name)
      .join(" · ") || "音声なし：H3のネイティブ音声を使用";
}
function renderScenes() {
  const project = current().project,
    host = $("sceneList");
  host.replaceChildren();
  if (!project) {
    const d = el("div", { class: "empty" });
    d.append(
      el("span", {}, "▤"),
      el("b", {}, "まだシーンはありません"),
      el("p", {}, "構想からAI構成または手動用シーンを作成してください。"),
    );
    host.append(d);
    $("sceneSummary").textContent = "0 SCENES";
    return;
  }
  const bulk=el('button',{onclick:()=>{for(const s of project.segments)autoSelect(s,current().refs);renderScenes();save();}},'全シーンを自動選択（固定は維持）');host.append(bulk);
  let start = 0;
  project.segments.forEach((s, i) => {
    s.startSeconds = start;
    s.number = i + 1;
    start += +s.durationSeconds;
    const card = el("article", { class: "scene" }),
      head = el("div", { class: "scene-head" }),
      label = el("label"),
      check = el("input", {
        type: "checkbox",
        checked: s.enabled !== false,
        onchange: () => {
          s.enabled = check.checked;
          save();
        },
      });
    label.append(
      check,
      document.createTextNode(`SCENE ${String(i + 1).padStart(2, "0")}`),
    );
    const tr = el("select", {
      "aria-label": `シーン${i + 1}の接続`,
      onchange: () => {
        s.transition = tr.value; s.inheritPrevious=tr.value==='inherit';
        renderScenes(); save();
      },
    });
    tr.append(
      el("option", { value: "inherit" }, "前の最終フレームを継承"),
      el("option", { value: "cut" }, "カット・独立した場面"),
    );
    initScene(s);
    tr.value = s.inheritPrevious ? "inherit" : "cut";
    if (i === 0) tr.disabled = true;
    head.append(
      label,
      el(
        "span",
        { class: "time" },
        `${s.startSeconds.toFixed(2)}–${start.toFixed(2)}s`,
      ),
      tr,
    );
    const content = el("div", { class: "scene-content" }),
      line = el("div", { class: "scene-line" }),
      syn = el("input", {
        value: s.synopsis || "",
        placeholder: "このシーンで起こること",
        oninput: () => {
          s.synopsis = syn.value;
          save();
        },
      }),
      duration = el("input", {
        type: "number",
        min: 4,
        max: 15,
        step: "0.01",
        value: s.durationSeconds,
        "aria-label": "シーン秒数",
        onchange: () => {
          s.durationSeconds = +duration.value;
          renderScenes();
          save();
        },
      });
    line.append(syn, duration);
    content.append(line);
    const details = el("details"),
      summary = el("summary", {}, "プロンプト・終わりの状態を編集");
    const text = el("textarea", {
      rows: 7,
      "aria-label": "H3プロンプト",
      oninput: () => {
        s.prompt = text.value;
        bindPictures(s);
        save();
      },
    });
    text.value = s.prompt;
    text.addEventListener("change",()=>{renderScenes();save();});
    const end = el("input", {
      value: s.endState || "",
      placeholder: "終わりの状態：姿勢・視線・カメラ位置",
      oninput: () => {
        s.endState = end.value;
        save();
      },
    });
    details.append(summary, text, end);
    details.open=true;
    content.append(details);
    content.append(sceneReferencePanel(s,i));
    const frames = el("div", { class: "scene-frames" });
    for (const [field, title] of [
      ["keyframe", "開始フレーム（任意）"],
      ["endFrame", "終了フレーム（任意）"],
    ]) {
      const picker = el("div", { class: "frame-picker" });
      if (s[field])
        picker.append(
          el("img", { src: "/api/assets/" + s[field], alt: title }),
        );
      const f = el("input", {
        type: "file",
        accept: "image/png,image/jpeg,image/webp",
        "aria-label": title,
        onchange: guard(async () => {
          if (!f.files.length) return;
          const a = await upload(f.files[0]);
          if (a.kind !== "image") throw Error("画像を選択してください");
          s[field] = a.id;
          renderScenes();
          save();
        }),
      });
      const wrap = el("div");
      wrap.append(el("small", {}, title), f);
      picker.append(wrap);
      if (s[field])
        picker.append(
          el(
            "button",
            {
              onclick: () => {
                delete s[field];
                renderScenes();
                save();
              },
            },
            "解除",
          ),
        );
      picker.addEventListener("dragover", (e) => e.preventDefault());
      picker.addEventListener(
        "drop",
        guard(async (e) => {
          e.preventDefault();
          if (e.dataTransfer.files.length !== 1)
            throw Error("画像を1枚だけ指定してください");
          const a = await upload(e.dataTransfer.files[0]);
          if (a.kind !== "image") throw Error("画像を選択してください");
          s[field] = a.id;
          renderScenes();
          save();
        }),
      );
      frames.append(picker);
    }
    content.append(frames);
    card.append(head, content);
    host.append(card);
  });
  $("sceneSummary").textContent =
    `${project.segments.length} SCENES · ${start.toFixed(2)} SEC`;
  lock(busy);
}
function chainHint() {
  const m = $("chainMode").value;
  $("chainHint").textContent =
    m === "strict"
      ? "継承シーンはFL2VAで生成。通常の参照画像との同時入力は非対応です。選択画像を使う場合は参照画像方式に切り替えてください。"
      : m === "reference"
        ? "シーンの選択画像に最終フレームを追加します。合計9枚まで。開始フレームの一致は保証されません。"
        : "各シーンを独立して生成します。手動の開始・終了フレームは使用できます。";
}
async function workflow(kind, file) {
  const raw = JSON.parse(await file.text());
  const data = await api("workflow-inspect", { workflow: raw, kind, comfyUrl:$("comfyUrl").value });
  state.workflows[kind] = data.workflow||raw;
  state.mappings[kind] = {
    prompt: data.prompt,
    outputNode: data.outputs.length === 1 ? data.outputs[0].id : "",
    seeds: state.mappings[kind]?.seeds || [],
  };
  showWorkflow(kind, data);
  save();
}
function showWorkflow(kind, data) {
  $(kind + "WorkflowInfo").textContent =
    `H3ノード ${data.target} · Seed ${data.seeds.length}箇所\n${data.dimensions.width} × ${data.dimensions.height} · 動画出力 ${data.outputs.length}箇所`;
  const p = $(kind + "Prompt"),
    o = $(kind + "Output");
  p.replaceChildren();
  o.replaceChildren();
  for (const x of data.editable)
    p.append(
      el(
        "option",
        { value: JSON.stringify({ node: x.node, input: x.input }) },
        x.label,
      ),
    );
  p.value = JSON.stringify(state.mappings[kind]?.prompt || data.prompt);
  o.append(el("option", { value: "" }, "出力ノードを選択"));
  for (const x of data.outputs)
    o.append(el("option", { value: x.id }, `${x.id} · ${x.class_type}`));
  o.value = state.mappings[kind]?.outputNode || "";
}
function lock(on, planning = false) {
  const changed = busy !== !!on;
  busy = !!on;
  if(changed) {renderRefs();renderPromptRefs();}
  for (const id of [
    "planBtn",
    "resetInputsBtn",
    "analyzeBtn",
    "promptFiles",
    "templateBtn",
    "runBtn",
    "preflightBtn",
    "importBtn",
    "refFiles",
    "audioFiles",
    "refWorkflow",
    "baseWorkflow",
    "clearAudio",
    "testConnection",
    "testCodex",
  ])
    $(id).disabled = on;
  document
    .querySelectorAll(
      "[data-mode],#concept select,#concept input,#concept textarea,#connection input,#connection textarea,#connection select,#mvPanel input,#mvPanel textarea,#mvPanel select,#bible,#chainMode",
    )
    .forEach((n) => (n.disabled = on));
  document.querySelectorAll("#sceneList input,#sceneList select,#sceneList textarea,#sceneList button").forEach(n=>{if(planning)n.disabled=true;});
  $("stopBtn").disabled = !on && !lastRun?.promptId;
  $("resumeBtn").disabled =
    on ||
    !lastRun?.id ||
    !["failed", "cancelled", "interrupted"].includes(lastRun.status);
}
function showRun(run) {
  lastRun = run;
  const names = {
    idle: "待機中",
    running: "生成中",
    completed: "完了",
    failed: "エラー",
    cancelled: "停止",
    interrupted: "中断",
    stopping: "停止中",
  };
  $("statusBadge").textContent = names[run.status] || run.status;
  $("logs").textContent =
    (run.logs || [])
      .map((x) => `${new Date(x.time).toLocaleTimeString()}  ${x.message}`)
      .join("\n") || "まだ実行していません。";
  const complete = run.results?.length || 0,
    total =
      current().project?.segments.filter((s) => s.enabled !== false).length ||
      1;
  $("progressBar").style.width = `${Math.min(100, (complete / total) * 100)}%`;
  $("progressText").textContent = run.current
    ? `${run.current} · ${complete}シーン完了${run.promptId ? " · " + run.promptId : ""}`
    : `${complete}シーン完了${run.error ? " · " + run.error : ""}`;
  if(run.held?.length) $("progressText").textContent += ' · '+run.held.map(x=>x.id+' 保留: '+x.reason).join(' / ');
  const key = run.id + ":" + complete + ":" + current().lyricStyle;
  if (key !== renderKey) {
    renderKey = key;
    const host = $("results");
    host.replaceChildren();
    for (const r of run.results || []) {
      const base = `/api/runs/${run.id}/`,
        card = el("div", { class: "result" }),
        player = el("div", { class: "player" }),
        video = el("video", {
          src: base + r.video,
          controls: "",
          preload: "metadata",
        }),
        lyric = el("div", { class: "lyric " + current().lyricStyle });
      video.addEventListener("timeupdate", () => {
        lyric.textContent = (r.cues || [])
          .filter(
            (c) => c.start <= video.currentTime && c.end > video.currentTime,
          )
          .map((c) => c.text)
          .join("\n");
      });
      player.append(video, lyric);
      card.append(
        player,
        el(
          "p",
          {},
          `${r.id} · ${r.media.duration.toFixed(2)}秒 · ${r.kind === "base" ? "FL2VA" : "Ref2VA"}`,
        ),
      );
      for (const [file, label] of [
        [r.video, "動画 ↓"],
        [r.id + ".prompt.txt", "プロンプト"],
        [r.id + ".workflow.json", "ワークフロー"],
        ...(r.cues?.length ? [[r.id + ".srt", "SRT ↓"]] : []),
      ])
        card.append(el("a", { href: base + file, download: file }, label));
      const f = el("div", { class: "lastframe" });
      f.append(
        el("img", { src: base + r.frame, alt: "抽出した最終フレーム" }),
        el(
          "span",
          {},
          r.inheritedFrom
            ? `${r.inheritedFrom} から継承`
            : "この最終フレームを次へ",
        ),
      );
      card.append(f);
      card.append(el('p',{},'実送信: '+(r.sentImages||[]).map(x=>`${x.order}: ${x.imageId} (${x.role})`).join(' / ')));
      card.append(el('a',{href:base+r.id+'.references.json',download:''},'送信画像記録'));
      host.append(card);
    }
    if(run.id)host.append(el('a',{href:`/api/runs/${run.id}/bundle.zip`,download:''},'実行記録・動画ZIP'));
  }
}
async function exportProject() {
  collect();
  const project = current().project;
  if (!project) throw Error("先にシーンを作成してください");
  const ids = new Set([
      ...[...current().refs,...(current().promptRefs||[])].map((a) => a.assetId||a.id),
      ...current().audios.map((a) => a.id),
      ...project.segments
        .flatMap((s) => [s.keyframe, s.endFrame])
        .filter(Boolean),
    ]),
    assets = [];
  for (const id of ids) {
    const b = await (await fetch("/api/assets/" + id)).blob();
    const dataUrl = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.readAsDataURL(b);
    });
    const a = [...current().refs,...(current().promptRefs||[]), ...current().audios].find((a) => (a.assetId||a.id) === id);
    assets.push({ id, name: a?.name || id, dataUrl });
  }
  download(
    new Blob(
      [
        JSON.stringify(
          { format: "h3-scene-studio", version: 2, ...current(), assets },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    ),
    "h3-project.json",
  );
  notice("画像・音声を含むプロジェクトJSONを保存しました。");
}
function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = el("a", { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
async function importProject(file) {
  if (file.size > 350 * 1024 * 1024)
    throw Error("プロジェクトは350MB以下にしてください");
  const value = JSON.parse(await file.text());
  if (value.format === "h3-scene-studio") {
    const normalized = await api("normalize-project", value.project);
    const target = normalized.mode,
      map = new Map();
    for (const a of value.assets || []) {
      if (
        !/^data:(image\/(png|jpeg|webp)|audio\/[a-z0-9.+-]+);base64,/i.test(
          a.dataUrl,
        )
      )
        throw Error("埋め込み素材の形式が不正です");
      const [header, base64] = a.dataUrl.split(",");
      const mime = header.slice(5, header.indexOf(";"));
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: mime }),
        asset = await upload(new File([blob], a.name, { type: mime }));
      map.set(a.id, asset);
    }
    for(const s of normalized.segments) {
      const original=value.project.segments.find(x=>x.id===s.id);
      if(original && !original.references)for(const m of s.prompt.matchAll(/<Picture\s+(\d+)>/g)) {
        const image=value.refs?.[+m[1]-1];if(image)s.pictureBindings[m[1]]=image.id;
      }
    }
    for (const s of normalized.segments)
      for (const field of ["keyframe", "endFrame"])
        if (s[field]) {
          if (!map.has(s[field]))
            throw Error("キーフレーム素材が不足しています");
          const old=s[field];s[field] = map.get(old).id;
          for(const [n,id] of Object.entries(s.pictureBindings))if(id===old)s.pictureBindings[n]=s[field];
        }
    state.modes[target] = {
      ...empty(),
      ...value,
      project: normalized,
      refs: (value.refs || []).map((a) => {
        if (!map.has(a.assetId||a.id)) throw Error("参照画像が不足しています");
        return {...a,assetId:map.get(a.assetId||a.id).id};
      }),
      promptRefs: (value.promptRefs || value.refs || []).map(a=>{
        if(!map.has(a.assetId||a.id))throw Error("構成資料の画像が不足しています");
        return {...a,assetId:map.get(a.assetId||a.id).id};
      }),
      audios: (value.audios || []).map((a) => {
        if (!map.has(a.id)) throw Error("音声が不足しています");
        return map.get(a.id);
      }),
    };
    if(normalized.planning)for(const field of ['images','generationCatalog'])if(Array.isArray(normalized.planning[field]))
      normalized.planning[field]=normalized.planning[field].map(a=>({...a,assetId:map.get(a.assetId||a.id)?.id||a.assetId||a.id}));
    delete state.modes[target].assets;
    mode = target;
  } else {
    const p = await api("normalize-project", value);
    mode = p.mode;
    current().project = p;
    current().title = p.title;
    current().total = p.totalDurationSeconds;
    for (const s of p.segments) {
      delete s.keyframe;
      delete s.endFrame;
    }
    notice(
      "旧形式JSONを読み込みました。参照画像と必要なキーフレームを登録してください。",
    );
  }
  fill();
  save();
}
$("refDrop").onclick = () => $("refFiles").click();
$("refDrop").onkeydown = (e) => {
  if (e.key === "Enter" || e.key === " ") $("refFiles").click();
};
$("refDrop").ondragover = (e) => {
  e.preventDefault();
  $("refDrop").classList.add("drag");
};
$("refDrop").ondragleave = () => $("refDrop").classList.remove("drag");
$("refDrop").ondrop = guard(async (e) => {
  e.preventDefault();
  $("refDrop").classList.remove("drag");
  await addRefs([...e.dataTransfer.files]);
});
$("refFiles").onchange = guard(async () => {
  await addRefs([...$("refFiles").files]);
  $("refFiles").value = "";
});
for (const b of document.querySelectorAll("[data-mode]"))
  b.onclick = () => {
    collect();
    mode = b.dataset.mode;
    fill();
    save();
  };
for (const id of [
  "title",
  "story",
  "total",
  "segment",
  "bible",
  "srt",
  "lyricStyle",
  "chainMode",
  "audioMode",
  "comfyUrl",
  "timeout",
  "codex",
  "model",
  "codexTimeout",
  "ffmpeg",
  "ffprobe",
  "seedMapping",
])
  $(id).addEventListener("input", () => {
    if (id === "chainMode") {state.settings.chainMode=$("chainMode").value;chainHint();renderScenes();}
    save();
  });
$("templateBtn").onclick = guard(async () => {
  collect();
  const p = await api("template-project", {
    mode,
    title: current().title,
    story: current().story,
    totalDurationSeconds: current().total,
    segmentSeconds: current().segment,
  });
  current().project = p;
  current().title = p.title;
  fill();
  save();
  notice(
    "手動用シーンを作りました。各シーンの演出とプロンプトを編集してください。",
  );
});
$("resetInputsBtn").onclick = guard(async () => {
  if(busy)throw Error('生成・AI構成中はリセットできません。処理を停止してから実行してください。');
  if(!confirm('入力をすべて初期状態に戻しますか？\nアニメ・MV両方のタイトル、構想、画像一覧、音声、字幕、シーン、参照設定、Codex・ComfyUI設定、読み込んだワークフローをリセットします。\n生成済みファイルは削除しません。この操作は取り消せません。'))return;
  clearTimeout(saveTimer);
  state=defaultState();mode='anime';plannerId=null;renderKey='';
  fillSettings();fill();
  for(const input of document.querySelectorAll('input[type="file"]'))input.value='';
  for(const kind of ['ref','base']){
    $(kind+'Prompt').replaceChildren();$(kind+'Output').replaceChildren();
    $(kind+'WorkflowInfo').textContent='ワークフロー未読込';
  }
  $('promptAnalysisStatus').textContent='';$('checkReport').textContent='';$('checkReport').hidden=true;
  $('saveState').textContent='保存中…';
  saveQueue=saveQueue.catch(()=>{}).then(()=>api('workspace',structuredClone(state)));
  try{await saveQueue;$('saveState').textContent='保存済み';notice('すべての入力をリセットしました。画像を追加して「AI構成」から始められます。');}
  catch(e){$('saveState').textContent='保存失敗';throw e;}
});
$("planBtn").onclick = guard(async () => {
  collect();
  $("promptAnalysisStatus").textContent="画像分析・構成を開始しています…";
  lock(true,true);
  const r = await api("generate-project", {
    mode,
    title: current().title,
    story: current().story,
    totalDurationSeconds: current().total,
    segmentSeconds: current().segment,
    promptImages: structuredClone(current().promptRefs),
    generationCatalog: structuredClone(current().refs),
    previousProject: structuredClone(current().project),
    settings: state.settings,
  });
  plannerId = r.id;
  lock(true, true);
  notice("参照画像を分析し、AIがシーン構成を作っています…");
});
$("audioFiles").onchange = guard(async () => {
  const target = current();
  const files = [...$("audioFiles").files];
  for (const f of files) {
    const a = await upload(f);
    if (a.kind !== "audio") throw Error("音声ファイルを選択してください");
    target.audios.push(a);
  }
  renderAudios();
  save();
});
$("clearAudio").onclick = () => {
  current().audios = [];
  renderAudios();
  save();
};
$("srtFile").onchange = guard(async () => {
  const f = $("srtFile").files[0];
  if (f) {
    $("srt").value = await f.text();
    save();
  }
});
for (const kind of ["ref", "base"]) {
  $(kind + "Workflow").onchange = guard(async () => {
    const f = $(kind + "Workflow").files[0];
    if (f) await workflow(kind, f);
  });
  $(kind + "Prompt").onchange = () => {
    state.mappings[kind].prompt = JSON.parse($(kind + "Prompt").value);
    save();
  };
  $(kind + "Output").onchange = () => {
    state.mappings[kind].outputNode = $(kind + "Output").value;
    save();
  };
}
$("testConnection").onclick = guard(async () => {
  collect();
  await api("test-connection", state.settings);
  notice("ComfyUIに接続できました。");
});
$("testCodex").onclick = guard(async () => {
  collect();
  const v = await api("test-codex", state.settings);
  notice("Codex検出：" + v.version);
});
$("preflightBtn").onclick = guard(async () => {
  const p = payload();
  $("preflightBtn").disabled = true;
  try {
    const r = await api("preflight-run", p);
    $("checkReport").hidden = false;
    $("checkReport").textContent =
      "✓ 生成前チェック合格\n" +
      r.report
        .map(
          (x) =>
            `${x.id} · ${x.kind.toUpperCase()} · ${x.frames}フレーム → ${x.outputSeconds.toFixed(2)}秒${x.inherit ? " · 前シーン継承" : ""}`,
        )
        .join("\n") +
      "\n\n" +
      r.warnings.join("\n");
  } finally {
    $("preflightBtn").disabled = false;
  }
});
$("runBtn").onclick = guard(async () => {
  const p = payload();
  await api("run", p);
  lock(true);
  $("logDetails").open = true;
  notice("生成を開始しました。完了したシーンからプレビューできます。");
});
$("stopBtn").onclick = guard(async () => {
  await api("cancel", {});
  notice("停止を要求しました。");
});
$("resumeBtn").onclick = guard(async () => {
  await api("resume", { id: lastRun.id });
  lock(true);
  notice(
    "前回の設定で未完了シーンから再開します。現在の編集内容を使う場合は「選択シーンを生成」を使用してください。",
  );
});
$("exportBtn").onclick = guard(exportProject);
$("importBtn").onclick = () => $("importFile").click();
$("importFile").onchange = guard(async () => {
  const f = $("importFile").files[0];
  if (f) await importProject(f);
  $("importFile").value = "";
});
async function poll() {
  try {
    const s = await api("status");
    if (s.planner?.running) plannerId = s.planner.id;
    if(s.planner?.running)$("promptAnalysisStatus").textContent=s.planner.progress?.stage==='analysis' ? `画像を分析・タグ付け中 ${s.planner.progress.completed}/${s.planner.progress.total}枚` : s.planner.progress?.stage==='repair'?'AI構成の不整合を自動修正中…':'分析結果からシーン・プロンプトを作成中…';
    if (s.planner && !s.planner.running && plannerId === s.planner.id) {
      plannerId = null;
      $("promptAnalysisStatus").textContent=s.planner.error?"分析・構成失敗: "+s.planner.error:"タグ付け・シーン反映完了";
      if (s.planner.error) {
        if(s.planner.analysisImages){state.modes[s.planner.mode].promptRefs=s.planner.analysisImages;if(mode===s.planner.mode)fill();save();}
        notice(s.planner.error, true);
      }
      else if(s.planner.analysis){
        const result=s.planner.analysis,target=state.modes[s.planner.mode];
        target.promptRefs=result.images;target.refs=result.generationCatalog;
        if(result.project)target.project=result.project;
        if(mode===s.planner.mode)fill();save();notice('画像を自動タグ付けし、固定・手動指定・除外を保持してシーンへ反映しました。');
      }
      else if (s.planner.project) {
        const p = s.planner.project;
        if(p.planning){state.modes[p.mode].promptRefs=p.planning.images;state.modes[p.mode].refs=p.planning.generationCatalog;}
        state.modes[p.mode].project = p;
        state.modes[p.mode].title = p.title;
        if (mode === p.mode) fill();
        save();
        notice("画像の自動タグ付け・シーン参照の自動割り当て・AI構成が完了しました。そのまま動画生成へ進めます。");
      }
    }
    showRun(s);
    if(busy && !s.busy && !s.planner?.running)renderScenes();
    lock(s.busy || s.planner?.running,!!s.planner?.running);
  } catch (e) {
    $("statusBadge").textContent = "接続待ち";
  } finally {
    setTimeout(poll, 2000);
  }
}
await guard(async () => {
  token = (await api("session")).token;
  const saved = await api("workspace");
  if (saved?.modes)
    state = {
      ...state,
      ...saved,
      settings: { ...state.settings, ...saved.settings },
    };
  fillSettings();
  fill();
  for (const kind of ["ref", "base"])
    if (state.workflows[kind])
      showWorkflow(
        kind,
        await api("workflow-inspect", {
          workflow: state.workflows[kind],
          kind,comfyUrl:state.settings.comfyUrl,
        }),
      );
  poll();
})();

function sceneReferencePanel(s,i) {
  const r=initScene(s), panel=el('section',{class:'scene-references'});
  const refresh=()=>{renderScenes();save();};
  panel.append(el('b',{},'このシーンの参照画像'));
  for(const [key,label] of [['characters','登場人物'],['locations','場所'],['tags','シーンタグ'],['continuityNotes','このシーンの衣装・位置・声・連続性']]) {
    const input=el('input',{value:key==='continuityNotes'?s[key]||'':tags(s[key]).join(', '),placeholder:label,'aria-label':s.id+' '+label,onchange:()=>{s[key]=key==='continuityNotes'?input.value:tags(input.value);refresh();}});panel.append(input);
  }
  const toolbar=el('div',{class:'reference-toolbar'});
  const fixed=el('input',{type:'checkbox',checked:r.locked,onchange:()=>{r.locked=fixed.checked;save();}}),label=el('label');label.append(fixed,document.createTextNode('選択を固定'));
  toolbar.append(el('button',{onclick:()=>{autoSelect(s,current().refs);refresh();}},'参照画像を自動選択'),label,
    el('button',{onclick:()=>{if(confirm('このシーンの選択・手動指定・除外・固定をリセットしますか？')){resetReferences(s);refresh();}}},'参照設定リセット'),
    el('button',{onclick:()=>{if(confirm('プロンプトのPicture番号を、現在の選択順に明示的に再設定しますか？')){s.pictureBindings={};bindPictures(s);refresh();}}},'Picture対応を再設定'));
  panel.append(toolbar);
  if(r.review)panel.append(el('p',{class:'reference-warning'},r.review));
  for(const [n,e] of r.selected.entries()) {
    const a=current().refs.find(a=>a.id===e.imageId),row=el('div',{class:'selected-reference'});
    if(a)row.append(el('img',{src:'/api/assets/'+(a.assetId||a.id),alt:a.name,loading:'lazy'}));
    row.append(el('span',{},`Picture ${n+1} · ${a?.name||'削除された画像'} · ${e.origin==='manual'?'手動':'自動'}: ${e.reason||''}`));
    const role=el('select',{'aria-label':s.id+' '+e.imageId+'用途',onchange:()=>{e.role=role.value;e.origin='manual';renderScenes();save();}});role.append(el('option',{value:'character'},'キャラクター'),el('option',{value:'scene'},'シーン'));role.value=e.role;row.append(role);
    for(const [delta,name] of [[-1,'↑'],[1,'↓']])row.append(el('button',{disabled:n+delta<0||n+delta>=r.selected.length,onclick:()=>{bindPictures(s);[r.selected[n],r.selected[n+delta]]=[r.selected[n+delta],r.selected[n]];refresh();}},name));
    row.append(el('button',{onclick:()=>{removeReference(s,e.imageId);refresh();}},'このシーンから解除'));panel.append(row);
  }
  const add=el('select',{'aria-label':s.id+'に共通画像を追加'});add.append(el('option',{value:''},'共通画像から追加…'));
  for(const a of current().refs)add.append(el('option',{value:a.id},`${a.name}${r.excluded.includes(a.id)?'（除外中・再追加で解除）':''}`));
  add.onchange=()=>{const a=current().refs.find(a=>a.id===add.value);if(a){addReference(s,a);refresh();}};panel.append(add);
  if(r.excluded.length)panel.append(el('small',{},'除外画像ID: '+r.excluded.join(', ')));
  const prev=current().project.segments[i-1];
  if(needsInheritanceConfirmation(prev,s))panel.append(el('p',{class:'reference-warning'},s.inheritanceReview?'要確認：既存プロジェクトの継承ON設定を保持しています':'要確認：前シーンと人物・場所が異なるか、情報が不足しています'),el('button',{onclick:()=>{s.inheritanceConfirmed=continuitySignature(prev,s);s.inheritanceReview=false;refresh();}},'この接続で最終フレーム継承を確認'));
  const lines=[];
  try {
    const chosen=resolveReferences(s,current().refs);
    const base=!!(s.keyframe||s.endFrame||(s.inheritPrevious&&state.settings.chainMode==='strict'));
    const translated=renderPicturePrompt(s,promptImageIds(s,base?'base':'ref'));
    for(const [number,id] of Object.entries(s.pictureBindings))if(s.prompt.includes(`<Picture ${number}>`)) {
      const item=chosen.find(a=>a.id===id),n=chosen.findIndex(a=>a.id===id)+1;
      panel.append(el('small',{},`編集 Picture ${number} → ${item?.name||id} → 送信 Picture ${n}`));
    }
    const preview=el('details');preview.append(el('summary',{},'送信プロンプトのPicture番号を確認'),el('pre',{class:'send-list'},translated));panel.append(preview);
    if(base && chosen.length) lines.push('生成前エラー: FL2VAは通常参照画像との同時入力に非対応');
    else lines.push(...chosen.map((a,n)=>`Picture ${n+1}: ${a.name} / ${a.role==='character'?'キャラクター参照':'シーン参照'} / ID ${a.id}`));
    if(s.inheritPrevious)lines.push(`${base?'開始フレーム':`Picture ${chosen.length+1}`}: 前シーン ${prev?.id||'なし'} の今回生成した最終フレーム（未完了時は保留）`);
    if(s.keyframe)lines.push('開始フレーム: '+s.keyframe);if(s.endFrame)lines.push('終了フレーム: '+s.endFrame);
    if(!lines.length)lines.push('送信画像0枚。共通画像や古いフレームを補いません。');
  }catch(e){lines.push('生成前エラー: '+e.message);}
  panel.append(el('b',{},'送信予定（実行開始時に確定）'),el('pre',{class:'send-list'},lines.join('\n')),el('small',{},'用途はアプリの管理情報です。H3ネイティブ参照ノードに用途別入力・重み付けはありません。'));
  return panel;
}

async function addPromptRefs(files){
 if(busy)throw Error('生成・分析中は構成資料を追加できません');const target=current();
 for(const file of files){const a=await upload(file);if(a.kind!=='image')throw Error('構成資料は画像を選択してください');target.promptRefs.push({...a,assetId:a.id,analysis:{status:'pending'}});}
 renderPromptRefs();save();notice('構成資料を登録しました。「AI構成」でタグ付けからPicture割り当てまで自動実行します。');
}
function renderPromptRefs(){
 const host=$('promptImages');host.replaceChildren();
 for(const a of current().promptRefs||[]){
  const card=el('div',{class:'ref-card'});card.append(el('img',{src:'/api/assets/'+(a.assetId||a.id),alt:a.name,loading:'lazy'}),el('small',{},a.name),el('small',{},a.analysis?.status==='ready'?'分析済み':a.analysis?.status==='review'?'要確認':'AI構成で自動分析'));
  if(a.description)card.append(el('small',{},a.description));
  const role=el('select',{'aria-label':a.name+'構成資料の用途',onchange:()=>{a.role=role.value;a.metadataManual=true;save();}});role.append(el('option',{value:'character'},'キャラクター参照'),el('option',{value:'scene'},'シーン参照'));role.value=a.role||'character';card.append(role);
  for(const [field,label] of [['characters','人物タグ'],['locations','場所タグ'],['tags','画像タグ']]){const input=el('input',{value:tags(a[field]).join(', '),placeholder:label,'aria-label':a.name+'構成資料'+label,oninput:()=>{a[field]=tags(input.value);a.metadataManual=true;save();}});card.append(input);}
  const remove=el('button',{disabled:busy,title:a.name+'を構成資料から解除',onclick:()=>{current().promptRefs=current().promptRefs.filter(x=>x.id!==a.id);renderPromptRefs();save();}},'×');card.append(remove);host.append(card);
 }
 $('promptCount').textContent=`${current().promptRefs?.length||0}枚 · アプリの枚数上限なし（分割分析）`;
}
$('promptFiles').onchange=guard(async()=>{await addPromptRefs([...$('promptFiles').files]);$('promptFiles').value='';});
$('promptDrop').onclick=()=>$('promptFiles').click();
$('promptDrop').onkeydown=e=>{if(e.key==='Enter'||e.key===' ')$('promptFiles').click();};
$('promptDrop').ondragover=e=>e.preventDefault();
$('promptDrop').ondrop=guard(async e=>{e.preventDefault();await addPromptRefs([...e.dataTransfer.files]);});
$('analyzeBtn').onclick=guard(async()=>{collect();$('promptAnalysisStatus').textContent='画像の分析を開始しています…';lock(true,true);const r=await api('analyze-images',{mode,story:current().story,promptImages:structuredClone(current().promptRefs),generationCatalog:structuredClone(current().refs),previousProject:structuredClone(current().project),settings:state.settings});plannerId=r.id;lock(true,true);notice('構成資料を分割分析してタグ付けし、既存シーンへ反映します…');});
