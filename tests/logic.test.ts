import assert from "node:assert/strict";
import { test } from "node:test";
import { flattenScenes, nestScenes, reorderScenes } from "../src/scenes";
import {
  cleanFileName,
  countWords,
  dirname,
  findAnnotationAt,
  joinFrontmatter,
  joinPath,
  toHex6,
  scalarText,
  splitFrontmatter,
  toggleAnnotationText,
} from "../src/util";

test("scenes: flatten and nest are each other's inverse", () => {
  const nested = ["A", ["B", ["C"], "D"], "E"];
  const flat = flattenScenes(nested);
  assert.deepEqual(flat, [
    { name: "A", indent: 0 },
    { name: "B", indent: 1 },
    { name: "C", indent: 2 },
    { name: "D", indent: 1 },
    { name: "E", indent: 0 },
  ]);
  assert.deepEqual(nestScenes(flat), nested);
});

test("scenes: Longform's own examples round-trip, including indent jumps", () => {
  for (const nested of [
    ["first scene", ["second scene", "third scene"], "fourth"],
    [[["first scene"], "second scene"], "third scene", [[[[[["fourth"]]]]]]],
    [],
  ]) {
    assert.deepEqual(nestScenes(flattenScenes(nested)), nested);
  }
});

test("scenes: reorder keeps each scene's own indent and leaves card-less scenes in place", () => {
  const scenes = flattenScenes(["A", ["B", "C"], "Ghost", "D"]);
  const moved = reorderScenes(scenes, ["D", "A", "B", "C", "not a scene"]);
  assert.deepEqual(
    moved.map((s) => `${s.name}:${s.indent}`),
    ["D:0", "A:0", "B:1", "Ghost:0", "C:1"],
  );
  assert.deepEqual(reorderScenes(scenes, ["A", "B", "C", "D"]), scenes);
});

test("frontmatter: split handles normal, empty, CRLF, missing and end-of-file blocks", () => {
  assert.deepEqual(splitFrontmatter("---\na: 1\n---\nBody"), ["---\na: 1\n---\n", "Body"]);
  assert.deepEqual(splitFrontmatter("---\n---\nBody"), ["---\n---\n", "Body"]);
  assert.deepEqual(splitFrontmatter("---\r\na: 1\r\n---\r\nBody"), ["---\r\na: 1\r\n---\r\n", "Body"]);
  assert.deepEqual(splitFrontmatter("Body\n---\nmore"), ["", "Body\n---\nmore"]);
  assert.deepEqual(splitFrontmatter("---\na: 1\n---"), ["---\na: 1\n---", ""]);
  // An indented block scalar may contain dashes without ending the frontmatter.
  const text = "---\nsynopsis: |-\n  one\n  ---\n  two\n---\nBody";
  assert.equal(splitFrontmatter(text)[1], "Body");
});

test("frontmatter: join never glues the closing line to the text", () => {
  assert.equal(joinFrontmatter("---\na: 1\n---", "Eerste zin"), "---\na: 1\n---\nEerste zin");
  assert.equal(joinFrontmatter("---\na: 1\n---\n", "Eerste zin"), "---\na: 1\n---\nEerste zin");
  assert.equal(joinFrontmatter("", "Eerste zin"), "Eerste zin");
});

test("countWords: skips frontmatter, annotations, comments and link targets", () => {
  assert.equal(countWords("---\nsynopsis: not counted here\n---\nEen twee drie."), 3);
  assert.equal(countWords("Een %%notitie voor mezelf%% twee <!-- weg --> drie"), 3);
  assert.equal(countWords("Zie [de bron](https://example.com/a-b?c=d) hier"), 4);
  assert.equal(countWords("Zie [[Personages/Marit|Marit]] en [[Texel]]"), 4);
  assert.equal(countWords("Link: https://example.com/pad/naar"), 2);
  assert.equal(countWords("Marit's moeder-in-law, zo'n 3 dagen"), 5);
  assert.equal(countWords(""), 0);
});

test("annotations: toggle on a selection", () => {
  assert.equal(toggleAnnotationText("nakijken"), "%%nakijken%%");
  assert.equal(toggleAnnotationText("%%nakijken%%"), "nakijken");
  assert.equal(toggleAnnotationText("%%een%% tekst %%twee%%"), "een tekst twee");
  assert.equal(toggleAnnotationText("tekst %%een%% meer"), "tekst een meer");
  assert.equal(toggleAnnotationText("half %%open"), null);
});

test("annotations: find the annotation around an offset, across lines", () => {
  const text = "Zin %%noot%% hier\nen %%een\nlange%% noot";
  assert.deepEqual(findAnnotationAt(text, 7), { start: 4, end: 12 });
  assert.equal(findAnnotationAt(text, 2), null);
  assert.equal(findAnnotationAt(text, 14), null);
  const start = text.indexOf("%%een");
  assert.deepEqual(findAnnotationAt(text, text.indexOf("lange")), { start, end: text.indexOf(" noot") });
  assert.equal(findAnnotationAt("open %% zonder einde", 10), null);
});

test("colours, file names and paths", () => {
  assert.equal(toHex6("#3E63DD"), "#3e63dd");
  assert.equal(toHex6("#abc"), "#aabbcc");
  assert.equal(toHex6("#11223344"), "#112233");
  assert.equal(toHex6("rood"), "#888888");
  assert.equal(cleanFileName("  Wie: Marit? [deel 1]/2 "), "Wie Marit deel 1 2");
  assert.equal(joinPath("Roman", "/"), "Roman");
  assert.equal(joinPath("", "scenes/"), "scenes");
  assert.equal(joinPath("", "/"), "");
  assert.equal(dirname("Roman/A.md"), "Roman");
  assert.equal(dirname("A.md"), "/");
});

test("frontmatter values: text, numbers and booleans become text, the rest is empty", () => {
  assert.equal(scalarText("A storm"), "A storm");
  assert.equal(scalarText(1500), "1500");
  assert.equal(scalarText(false), "false");
  assert.equal(scalarText(null), "");
  assert.equal(scalarText(undefined), "");
  assert.equal(scalarText({ nested: true }), "");
});
