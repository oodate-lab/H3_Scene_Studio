import { initScene, promptImageIds, resolveReferences, renderPicturePrompt, needsInheritanceConfirmation } from "../public/references.js";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  normalizeProject,
  assert,
  audioNumbers,
  parseSrt,
  localCues,
  formatSrt,
} from "./project.mjs";
import { inspectWorkflow, patchWorkflow } from "./workflow.mjs";
import { comfyJson, uploadImage, atomicJson, safeName } from "./io.mjs";
import {
  checkMedia,
  mediaInfo,
  chooseVideo,
  downloadVideo,
  finalizeClip,
} from "./media.mjs";
const pause = (ms, signal) =>
  new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(t);
      reject(new Error("停止しました"));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
export class Runner {
  constructor(root, assets, onEvent = () => {}) {
    this.root = root;
    this.assets = assets;
    this.onEvent = onEvent;
    this.busy = false;
    this.state = { status: "idle", logs: [], results: [] };
  }
  event(message) {
    const entry = { time: new Date().toISOString(), message };
    this.state.logs.push(entry);
    this.state.logs = this.state.logs.slice(-500);
    this.onEvent(this.state);
  }
  async init() {
    await fs.mkdir(this.root, { recursive: true });
    const names = await fs.readdir(this.root);
    const all = [];
    for (const n of names) {
      try {
        const s = JSON.parse(
          await fs.readFile(path.join(this.root, n, "run.json"), "utf8"),
        );
        all.push(s);
      } catch {}
    }
    all.sort((a, b) => b.created.localeCompare(a.created));
    if (all[0]) {
      this.state = all[0];
      if (["running", "stopping"].includes(this.state.status)) {
        this.state.status = "interrupted";
        this.event(
          "前回の処理が中断されています。ComfyUIのジョブ状態を確認して再開してください",
        );
      }
    }
  }
  async persist() {
    if (this.state.id)
      await atomicJson(
        path.join(this.root, this.state.id, "run.json"),
        this.state,
      );
  }
  async preflight(payload) {
    const project = normalizeProject(payload.project),
      settings = payload.settings || {};
    assert(
      ["strict", "reference", "off"].includes(settings.chainMode || "strict"),
      "連続方式が不正です",
    );
    const catalog = payload.imageCatalog;
    assert(Array.isArray(catalog), "旧形式の画像設定です。各シーンの参照画像を確認して保存してください");
    assert(new Set(catalog.map(a=>a.id)).size===catalog.length, "生成用画像一覧のIDが重複しています");
    const selected = project.segments.filter((s) => s.enabled);
    const sceneRefs = new Map(selected.map(s=>[s.id,resolveReferences(s,catalog)]));
    assert(selected.length, "シーンを1つ以上選択してください");
    const audio = audioNumbers(
      (project.mode === "mv" ? payload.audios || [] : []).map((id) =>
        this.assets.get(id),
      ),
    );
    const audioMode = settings.audioMode || "replace";
    assert(
      ["replace", "reference", "both"].includes(audioMode),
      "音声モードが不正です",
    );
    await checkMedia(settings);
    await comfyJson(settings.comfyUrl, "/system_stats");
    const info = await comfyJson(settings.comfyUrl, "/object_info");
    const imageIds = new Set([
      ...selected.flatMap(s=>sceneRefs.get(s.id).map(a=>a.assetId)),
      ...selected.flatMap((s) => [s.keyframe, s.endFrame]).filter(Boolean),
    ]);
    for (const id of imageIds) {
      const a = this.assets.get(id);
      assert(a.kind === "image", "フレーム素材は画像にしてください");
      const m = await mediaInfo(this.assets.file(a), settings);
      assert(
        m.streams?.some(
          (v) => v.codec_type === "video" && v.width > 0 && v.height > 0,
        ),
        `${a.name}: 画像をデコードできません`,
      );
    }
    const warnings = [
      "モデルの種類（ref2va / fl2va）は読み込むワークフローで正しく選択してください。モデルファイル名だけから互換性は判定しません。",
    ];
    const report = [];
    const cues = project.mode === "mv" ? parseSrt(payload.srt || "") : [];
    for (const s of selected) {
      const previous = project.segments[s.number - 2];
      const inherit =
        !!previous &&
        s.inheritPrevious === true &&
        (settings.chainMode || "strict") !== "off" &&
        !s.keyframe;
      if (s.inheritPrevious) {
        assert((settings.chainMode||"strict")!=="off", `${s.id}: 継承ONと全体設定OFFが矛盾しています`);
        assert(!s.keyframe, `${s.id}: 前フレーム継承と手動開始フレームは同時指定できません`);
        assert(previous, `${s.id}: 最初のシーンは継承できません`);
        assert(!needsInheritanceConfirmation(previous,s), `${s.id}: 場所・登場人物の変更または移行済み継承設定を確認してください`);
      }
      if (inherit)
        assert(
          previous.enabled,
          `${s.id}: 前のシーンも選択するか「カット」に変更してください`,
        );
      if (s.keyframe)
        assert(
          this.assets.get(s.keyframe).kind === "image",
          `${s.id}: 開始フレームは画像にしてください`,
        );
      if (s.endFrame)
        assert(
          this.assets.get(s.endFrame).kind === "image",
          `${s.id}: 終了フレームは画像にしてください`,
        );
      const kind =
        s.keyframe ||
        s.endFrame ||
        (inherit && (settings.chainMode || "strict") === "strict")
          ? "base"
          : "ref";
      const raw = payload.workflows?.[kind];
      assert(
        raw,
        `${s.id}: ${kind === "base" ? "FL2VA（開始フレーム）" : "Ref2VA（参照画像）"}ワークフローを読み込んでください`,
      );
      const layout = inspectWorkflow(raw, kind,info);
      if (inherit) {
        const prevReport = report.find((r) => r.id === previous.id);
        if (prevReport) {
          assert(
            JSON.stringify(prevReport.layout.dimensions.widthSignature) === JSON.stringify(layout.dimensions.widthSignature) &&
              JSON.stringify(prevReport.layout.dimensions.heightSignature) === JSON.stringify(layout.dimensions.heightSignature),
            `${s.id}: 継承元と生成解像度が異なります。2つのワークフローのwidth/heightを揃えてください`,
          );
        }
      }
      const refs=sceneRefs.get(s.id);
      assert(kind!=="base" || !refs.length, `${s.id}: FL2VAは通常の参照画像を同時入力できません。参照画像を解除するか、最終フレームを参照画像として追加する方式に変更してください`);
      const refCount = refs.length + (inherit && kind === "ref" ? 1 : 0);
      const promptIds=promptImageIds(s,kind);
      for(const field of ['prompt','endState','continuityNotes','synopsis'])if(s[field]) s[field]=renderPicturePrompt({...s,prompt:s[field]},promptIds);
      assert(
        refCount <= 9,
        `${s.id}: 最終フレーム用に1枠必要です。このシーンの参照を8枚以下にしてください`,
      );
      let clipAudio = audio.get(s.number);
      if (audio.size) {
        assert(clipAudio, `Clip ${s.number} の音声がありません`);
        assert(clipAudio.kind === "audio", "音声素材が不正です");
        const m = await mediaInfo(this.assets.file(clipAudio), settings);
        const duration = Number(m.format?.duration);
        assert(
          m.streams?.some((v) => v.codec_type === "audio") && duration > 0,
          "音声をデコードできません",
        );
        if (audioMode !== "reference")
          assert(
            duration + 0.05 >= s.durationSeconds,
            `Clip ${s.number} の音声が短すぎます（${duration}秒）`,
          );
        if (audioMode !== "replace") {
          assert(
            kind === "ref",
            `${s.id}: FL2VAでは音声参照できません。「原曲を後付け」に切り替えてください`,
          );
          assert(
            duration >= 2 && duration <= 15,
            `Clip ${s.number}: 参照音声は2〜15秒です`,
          );
        }
      }
      assert(!(clipAudio && audioMode!=="replace" && kind==="ref" && !refCount), `${s.id}: H3の音声参照だけでは生成できません。画像を追加してください`);
      const patched = patchWorkflow({
        raw,
        kind,
        project,
        scene: s,
        refs: Array.from({ length: refCount }, (_, i) => `check_${i}.png`),
        referenceRoles: refs.map(a=>a.role),
        first: s.keyframe || inherit ? "first.png" : null,
        last: s.endFrame ? "last.png" : null,
        audio: clipAudio && audioMode !== "replace" ? "audio.wav" : null,
        prefix: "h3_check",
        mapping: payload.mappings?.[kind],
        info,
        anchorIndex: inherit && kind === "ref" ? refCount : 0,
      });
      if (!patched.seeds.length)
        warnings.push(
          `${s.id}: 編集可能なSeedがありません。入力は新設しません`,
        );
      report.push({
        id: s.id,
        kind,
        inherit,
        frames: patched.frames,
        generatedSeconds: patched.frames / 24,
        outputSeconds: s.durationSeconds,
        outputId: patched.outputId,
        refs: kind === "ref" ? refCount : 0,
        selectedReferences: refs,
        sentImages: refs.map((a,i)=>({imageId:a.id,assetId:a.assetId,role:a.role,order:i+1})),
        layout,
        repairs: patched.repairs,
      });
    }
    return {
      ok: true,
      project,
      report,
      warnings: [...new Set(warnings)],
      info,
      cues,
    };
  }
  async checkOutstanding() {
    if (!this.state.promptId) return;
    const id = this.state.promptId,
      base = this.state.comfyUrl;
    const q = await comfyJson(base, "/queue");
    const rows = [...(q.queue_running || []), ...(q.queue_pending || [])];
    assert(
      !rows.some((x) => x[1] === id),
      `前回の生成 ${id} がまだComfyUI内にあります。終了を待つか停止してから再開してください`,
    );
  }
  async start(payload, resumeId) {
    assert(!this.busy, "別の処理を実行中です");
    payload = structuredClone(payload);
    this.busy = true;
    this.controller = new AbortController();
    try {
      await this.checkOutstanding();
      let prior;
      if (resumeId) {
        assert(/^[a-f0-9-]{36}$/.test(resumeId), "再開IDが不正です");
        prior = JSON.parse(
          await fs.readFile(path.join(this.root, resumeId, "run.json"), "utf8"),
        );
        payload = JSON.parse(
          await fs.readFile(
            path.join(this.root, resumeId, "input.json"),
            "utf8",
          ),
        );
      }
      const id = resumeId || randomUUID();
      await fs.mkdir(path.join(this.root, id), { recursive: true });
      this.state = {
        id,
        created: prior?.created || new Date().toISOString(),
        status: "running",
        current: null,
        promptId: null,
        comfyUrl: payload.settings?.comfyUrl || "http://127.0.0.1:8188",
        logs: prior?.logs || [],
        results: prior?.results || [],
        pending: prior?.pending || null,
      };
      await atomicJson(path.join(this.root, id, "input.json"), payload);
      await this.persist();
      this.work(payload)
        .catch(async (e) => {
          this.state.status = this.controller.signal.aborted
            ? "cancelled"
            : "failed";
          this.state.error = e.message;
          this.state.held = (payload.project?.segments||[]).filter(s=>s.enabled!==false && !this.state.results.some(r=>r.id===s.id) && s.id!==this.state.current).map(s=>({id:s.id,reason:s.inheritPrevious||s.transition==='inherit' ? "前シーンが未完了・失敗のため保留。古いフレームは使用しません" : "実行が停止したため未生成"}));
          this.event(e.message);
          await this.persist();
        })
        .finally(() => {
          this.busy = false;
          this.onEvent(this.state);
        });
      return this.state;
    } catch (e) {
      this.busy = false;
      throw e;
    }
  }
  async work(payload) {
    this.event("生成前チェックを実行中");
    const checked = await this.preflight(payload);
    const { project, report, info, cues } = checked;
    const settings = payload.settings || {},
      base = settings.comfyUrl,
      dir = path.join(this.root, this.state.id),
      signal = this.controller.signal;
    const audio = audioNumbers(
      (project.mode === "mv" ? payload.audios || [] : []).map((id) =>
        this.assets.get(id),
      ),
    );
    const uploaded = new Map();
    const upload = async (id) => {
      if (uploaded.has(id)) return uploaded.get(id);
      const a = this.assets.get(id),
        name = await uploadImage(
          base,
          await this.assets.bytes(id),
          `${this.state.id}_${a.id}.${a.ext}`,
        );
      uploaded.set(id, name);
      return name;
    };
    for (const w of checked.warnings) this.event(w);
    for (const entry of report) {
      if (signal.aborted) throw new Error("停止しました");
      const scene = project.segments.find((s) => s.id === entry.id);
      const completed = this.state.results.find((r) => r.id === scene.id);
      if (completed) {
        await fs.access(path.join(dir, completed.video));
        await fs.access(path.join(dir, completed.frame));
        this.event(`${scene.id}: 完了済みを使用`);
        continue;
      }
      this.state.current = scene.id;
      this.state.promptId =
        this.state.pending?.id === scene.id
          ? this.state.pending.promptId
          : null;
      await this.persist();
      this.event(`${scene.id}: 素材を準備`);
      const refs = [];
      if (entry.kind === "ref")
        for (const a of entry.selectedReferences) refs.push(await upload(a.assetId));
      const sentImages=structuredClone(entry.sentImages);
      let first = scene.keyframe ? await upload(scene.keyframe) : null,
        last = scene.endFrame ? await upload(scene.endFrame) : null,
        parent = null;
      if (entry.inherit) {
        parent = this.state.results.find(
          (r) => r.id === project.segments[scene.number - 2].id,
        );
        assert(parent, `${scene.id}: 前シーンの完了結果がありません。保留します`);
        const image = await fs.readFile(path.join(dir, parent.frame));
        const name = await uploadImage(
          base,
          image,
          `${this.state.id}_${parent.id}_last.png`,
        );
        sentImages.push({imageId:`frame:${this.state.id}:${parent.id}`,role:'previous-frame',order:sentImages.length+1,parentSceneId:parent.id,filename:parent.frame});
        if (entry.kind === "base") first = name;
        else refs.push(name);
        this.event(`${scene.id}: ${parent.id} の最終フレームを接続`);
      }
      if(scene.keyframe) sentImages.push({imageId:scene.keyframe,role:'first-frame',order:sentImages.length+1});
      if(scene.endFrame) sentImages.push({imageId:scene.endFrame,role:'last-frame',order:sentImages.length+1});
      const a = audio.get(scene.number),
        audioMode = settings.audioMode || "replace";
      const audioName =
        a && audioMode !== "replace" ? await upload(a.id) : null;
      const patched = patchWorkflow({
        raw: payload.workflows[entry.kind],
        kind: entry.kind,
        project,
        scene,
        refs,
        referenceRoles: entry.selectedReferences.map(a=>a.role),
        first,
        last,
        audio: audioName,
        prefix: `h3_studio/${safeName(project.title)}/${this.state.id}/${scene.id}`,
        mapping: payload.mappings?.[entry.kind],
        info,
        anchorIndex: entry.inherit && entry.kind === "ref" ? refs.length : 0,
      });
      if (signal.aborted) throw new Error("停止しました");
      // One submission only. A request timeout is ambiguous and never automatically retried.
      let sent;
      const pending =
        this.state.pending?.id === scene.id ? this.state.pending : null;
      if (pending?.promptId) {
        const old = await comfyJson(
          base,
          `/history/${encodeURIComponent(pending.promptId)}`,
        );
        if (
          old[pending.promptId]?.status?.completed &&
          old[pending.promptId]?.status?.status_str !== "error"
        ) {
          sent = { prompt_id: pending.promptId };
          patched.outputId = pending.outputId;
          patched.seeds = pending.seeds;
          this.event(`${scene.id}: ComfyUIの完了済み動画を回収`);
        } else if (!old[pending.promptId])
          throw new Error(
            `${scene.id}: 前回の履歴が確認できません。ComfyUIで生成ID ${pending.promptId} を確認してください。新規生成は「選択シーンを生成」で明示的に開始します`,
          );
      }
      if (!sent) {
        await atomicJson(path.join(dir,`${scene.id}.references.json`),{sceneId:scene.id,sentImages,inheritPrevious:entry.inherit,previousSceneId:parent?.id||null});
        await atomicJson(
          path.join(dir, `${scene.id}.workflow.json`),
          patched.workflow,
        );
        await fs.writeFile(
          path.join(dir, `${scene.id}.prompt.txt`),
          patched.prompt,
        );
        sent = await comfyJson(base, "/prompt", {
          prompt: patched.workflow,
          client_id: this.state.id,
          extra_data: { h3_studio_run: this.state.id, clip: scene.id },
        });
      }
      assert(sent.prompt_id, "ComfyUIがprompt_idを返しませんでした");
      this.state.promptId = sent.prompt_id;
      this.state.pending = {
        id: scene.id,
        promptId: sent.prompt_id,
        outputId: patched.outputId,
        seeds: patched.seeds,
        sentImages,
        inheritPrevious: entry.inherit,
      };
      await this.persist();
      this.event(`${scene.id}: 生成中 · ${sent.prompt_id}`);
      if (signal.aborted) {
        await this.cancel();
        throw new Error("停止しました");
      }
      const timeout =
          Math.min(360, Math.max(1, +settings.timeoutMinutes || 60)) * 60000,
        deadline = Date.now() + timeout;
      let history;
      while (Date.now() < deadline) {
        if (signal.aborted) throw new Error("停止しました");
        const h = await comfyJson(
          base,
          `/history/${encodeURIComponent(sent.prompt_id)}`,
        );
        const item = h[sent.prompt_id];
        if (item?.status?.status_str === "error") {
          const details = (item.status.messages || [])
            .filter(
              (x) =>
                x[0] === "execution_error" || x[0] === "execution_interrupted",
            )
            .map((x) => JSON.stringify(x[1]))
            .join("\n");
          throw new Error(
            `${scene.id} / ${sent.prompt_id}: ComfyUI実行失敗\n${details}`,
          );
        }
        if (item?.status?.completed) {
          history = item;
          break;
        }
        await pause(settings.pollMilliseconds || 1500, signal);
      }
      assert(
        history,
        `${scene.id} / ${sent.prompt_id}: 履歴待機がタイムアウトしました。自動再投入は行いません`,
      );
      const descriptor = chooseVideo(history, patched.outputId),
        source = `${scene.id}.source${path.extname(descriptor.filename).toLowerCase()}`,
        video = `${scene.id}.mp4`,
        frame = `${scene.id}.last.png`;
      this.event(`${scene.id}: 動画を取得し、指定尺と最終フレームを確定`);
      await downloadVideo(base, descriptor, path.join(dir, source));
      const media = await finalizeClip({
        input: path.join(dir, source),
        output: path.join(dir, video),
        frame: path.join(dir, frame),
        seconds: scene.durationSeconds,
        audio: a && audioMode !== "reference" ? this.assets.file(a) : null,
        settings,
        signal,
      });
      await fs.rm(path.join(dir, source), { force: true });
      const subtitles = localCues(cues, scene);
      if (subtitles.length)
        await fs.writeFile(
          path.join(dir, `${scene.id}.srt`),
          formatSrt(subtitles),
        );
      this.state.results.push({
        id: scene.id,
        number: scene.number,
        video,
        frame,
        promptId: sent.prompt_id,
        seeds: patched.seeds,
        kind: entry.kind,
        inheritedFrom: parent?.id || null,
        sentImages: pending?.sentImages || sentImages,
        inheritPrevious: entry.inherit,
        repairs: patched.repairs,
        media,
        cues: subtitles,
      });
      this.state.promptId = null;
      this.state.pending = null;
      await this.persist();
      this.event(`${scene.id}: 完了`);
    }
    this.state.status = "completed";
    this.state.current = null;
    this.state.error = null;
    this.event("選択シーンの生成が完了しました");
    await this.persist();
  }
  async cancel() {
    this.controller?.abort();
    const id = this.state.promptId;
    if (id) {
      const q = await comfyJson(this.state.comfyUrl, "/queue");
      if (q.queue_pending?.some((r) => r[1] === id))
        await comfyJson(this.state.comfyUrl, "/queue", { delete: [id] });
      if (q.queue_running?.some((r) => r[1] === id))
        await comfyJson(this.state.comfyUrl, "/interrupt", {});
    }
    this.event(
      "停止を要求しました（このアプリの生成IDだけを対象にしています）",
    );
    await this.persist();
  }
}
