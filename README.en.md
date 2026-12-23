# H3 Scene Studio v1.5.2

[日本語](README.md) · [Example project](examples/作品サンプル.json) · [MIT License](LICENSE)

H3 Scene Studio is a Windows app with a Japanese interface for creating short films and music videos with MiniMax H3. Plan shots with Codex CLI, edit prompts, choose up to nine reference images per scene, then submit scenes to a local ComfyUI server in sequence. FFmpeg handles the finished clips.

## Render a two-scene example

1. Download and extract the ZIP from **Code → Download ZIP**. Put Node.js 22 or newer, FFmpeg and FFprobe on your PATH. The app uses only built-in Node.js modules.
2. Start ComfyUI with the models, adapters and custom nodes required by your workflow. These are installed separately.
3. Run `start_windows.bat`. Open [Studio](http://127.0.0.1:3030) and check the connection under **生成環境** (environment). The default ComfyUI URL is `http://127.0.0.1:8188`.
4. Click **読込** (load) and open [the paper boat project](examples/作品サンプル.json). It contains two five-second shots. Under **参照画像から生成** (Ref2VA), select a workflow from the table.
5. Add your own reference images of a paper boat and a bridge, then assign images to each shot. Click **生成前チェック** (preflight), then **選択シーンを生成** (render selected scenes).

| API workflow | Requirements |
| --- | --- |
| [pi-H3-DWD](<pi-H3-DWD (Copy)0.5.json>) | BlockSparseAttention, prompt node 44, output node 15 |
| [pi-H3-DWD Spark SM120](<pi-H3-DWD-Spark-SM120 (Copy)s4.json>) | MiniMaxH3SparkAttentionSM120, prompt node 41, output node 15 |

Check model and adapter names against your installation. Studio replaces the example image names, prompt, duration, seed and output prefix for each scene. When running a template directly in ComfyUI, choose your own files in LoadImage. For first or last frame control, supply a separate FL2VA workflow. Export graphs with subgraphs in API format. Version 1.5.2 supports colon-separated IDs in those exports.

## Plan from images

Install Codex CLI and sign in with your own account from PowerShell.

```powershell
npm install -g @openai/codex
codex login
codex --version
```

Check CLI detection under **生成環境**. Add images, optionally write a brief, and click **AI構成** (AI planning). This sends images and the brief to the model used by your CLI. Review the proposed scenes, image order and Picture references before rendering. You can lock references and choose whether to carry over the previous shot’s final frame.

## Local data

Studio listens on 127.0.0.1. It stores uploaded files, settings and runs under `data/`. If you override `H3_DATA_DIR`, use a directory outside your repository. **プロジェクト保存** (save project) can embed images and audio in JSON. Check the contents before sharing. **入力をリセット** clears inputs and settings for both modes after confirmation. Generated files and CLI login data remain on disk.

## Tests and license

Run `test_windows.bat` or `npm test` with FFmpeg and FFprobe on PATH. Integration tests use simulated ComfyUI and Codex services. POSIX-only tests are skipped on Windows.

The application code is distributed under the [MIT License](LICENSE). External tools, models and custom nodes have their own terms.
