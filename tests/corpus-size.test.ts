import { documentByteLimit } from "../examples/shared/document-size.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { demoSample, sampleChoices } from "../examples/demo/samples.ts";
import { corpus, corpusIds } from "./fixtures/workloads.ts";

test("shipped sample files and benchmark corpora fit in 512 KB of UTF-8", () => {
    for (const { id } of sampleChoices) {
        for (const [name, text] of Object.entries(demoSample(id).files)) {
            assert.ok(Buffer.byteLength(text, "utf8") <= documentByteLimit, `${id}/${name}`);
        }
    }
    for (const id of corpusIds) assert.ok(Buffer.byteLength(corpus(id), "utf8") <= documentByteLimit, id);
});
