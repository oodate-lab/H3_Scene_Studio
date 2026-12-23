import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalizeProject, frames } from "../lib/project.mjs";
import { apiWorkflow, inspectWorkflow, patchWorkflow } from "../lib/workflow.mjs";

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
}

const project = normalizeProject(await readJson("../examples/作品サンプル.json"));
for (const file of ["pi-H3-DWD (Copy)0.5.json", "pi-H3-DWD-Spark-SM120 (Copy)s4.json"]) {
  test(`DWD example keeps subgraph links and replaces references: ${file}`, async () => {
    const raw = await readJson("../" + file);
    const original = structuredClone(raw);
    const layout = inspectWorkflow(raw, "ref");
    for (const count of [1, 2, 9]) {
      const refs = Array.from({ length: count }, (_, i) => `scene-${i}.png`);
      for (const scene of project.segments) {
        const result = patchWorkflow({ raw, project, scene, kind: "ref", refs, prefix: scene.id });
        const graph = result.workflow;
        const inputs = graph[layout.target].inputs;
        assert.equal(inputs.length, frames(scene.durationSeconds));
        assert.equal(graph[layout.prompt.node].inputs[layout.prompt.input], result.prompt);
        assert.ok(result.prompt.includes(scene.prompt));
        assert.equal(graph[result.outputId].inputs.filename_prefix, scene.id);
        assert.equal(Object.values(graph).filter(n => n.class_type === "LoadImage").length, count);
        refs.forEach((file, i) => {
          const [id, slot] = inputs[`ref_images.ref_image_${i}`];
          assert.equal(slot, 0);
          assert.equal(graph[id].inputs.image, file);
        });
        assert.ok(graph["39:35"]);
        assert.deepEqual(graph["39:35"], original["39:35"]);
        for (const node of Object.values(graph)) {
          for (const value of Object.values(node.inputs)) {
            if (Array.isArray(value)) assert.ok(Object.hasOwn(graph, value[0]));
          }
        }
      }
    }
    assert.deepEqual(raw, original);
  });
}

test("API node IDs require nonempty subgraph components", () => {
  const node = { class_type: "PrimitiveInt", inputs: { value: 2 } };
  assert.doesNotThrow(() => apiWorkflow({ "1:2:3": node }));
  for (const id of [":1", "1:", "1::2", "1/2"]) {
    assert.throws(() => apiWorkflow({ [id]: node }), /API/);
  }
});
