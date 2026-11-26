export const info = {
  MiniMaxH3ReferenceToVideo: {
    input: {
      required: {
        clip: ["CLIP"],
        prompt: ["STRING"],
        length: ["INT"],
        width: ["INT"],
        height: ["INT"],
      },
      optional: { vae: ["VAE"], audio_vae: ["VAE"] },
    },
    output: ["CONDITIONING", "LATENT"],
  },
  MiniMaxH3ImageToVideo: {
    input: {
      required: {
        clip: ["CLIP"],
        vae: ["VAE"],
        prompt: ["STRING"],
        length: ["INT"],
      },
      optional: { first_frame: ["IMAGE"], last_frame: ["IMAGE"] },
    },
    output: ["CONDITIONING", "LATENT"],
  },
  LoadImage: {
    input: { required: { image: ["STRING"] } },
    output: ["IMAGE", "MASK"],
  },
  LoadAudio: { input: { required: { audio: ["STRING"] } }, output: ["AUDIO"] },
  TestVAE: { output: ["VAE"] },
  TestClip: { output: ["CLIP"] },
  TestModel: { output: ["MODEL"] },
  TestSampler: {
    input: {
      required: {
        positive: ["CONDITIONING"],
        latent: ["LATENT"],
        seed: ["INT", { max: 4294967295 }],
      },
    },
    output: ["LATENT"],
  },
  TestDecode: {
    input: { required: { samples: ["LATENT"], vae: ["VAE"] } },
    output: ["IMAGE"],
  },
  CreateVideo: {
    input: { required: { images: ["IMAGE"], fps: ["FLOAT"] } },
    output: ["VIDEO"],
  },
  SaveVideo: {
    input: { required: { video: ["VIDEO"], filename_prefix: ["STRING"] } },
    output: [],
  },
};
export function workflow(kind = "ref") {
  return {
    1: { class_type: "TestVAE", inputs: {} },
    2: { class_type: "TestClip", inputs: {} },
    3: {
      class_type:
        kind === "ref" ? "MiniMaxH3ReferenceToVideo" : "MiniMaxH3ImageToVideo",
      inputs: {
        clip: ["2", 0],
        vae: ["1", 0],
        audio_vae: ["1", 0],
        prompt: "original",
        width: 128,
        height: 96,
        length: 124,
        ...(kind === "ref"
          ? { "ref_images.ref_image_8": ["8", 0] }
          : { first_frame: ["8", 0], last_frame: ["8", 0] }),
      },
    },
    4: {
      class_type: "TestSampler",
      inputs: { positive: ["3", 0], latent: ["3", 1], seed: 1 },
    },
    5: {
      class_type: "TestDecode",
      inputs: { samples: ["4", 0], vae: ["1", 0] },
    },
    6: { class_type: "CreateVideo", inputs: { images: ["5", 0], fps: 30 } },
    7: {
      class_type: "SaveVideo",
      inputs: { video: ["6", 0], filename_prefix: "original" },
    },
    8: { class_type: "LoadImage", inputs: { image: "old.png" } },
  };
}
export const project = {
  mode: "anime",
  title: "test",
  continuityBible: "Keep the subject consistent.",
  segments: [
    {
      id: "clip_01",
      durationSeconds: 4,
      prompt: "[Shot 1] The character waves.",
      transition: "cut",
    },
    {
      id: "clip_02",
      durationSeconds: 4,
      prompt: "[Shot 1] The character lowers a hand.",
      transition: "inherit",
    },
  ],
};
