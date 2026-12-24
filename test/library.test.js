import assert from "node:assert/strict";
import { test } from "node:test";
import { comparePaths, isPage } from "../src/library.js";

test("pages sort the way a person would number them", () => {
  const names = ["b/1.png", "a/page10.jpg", "a/page2.jpg", "a/page1.jpg", "cover.jpg"];
  assert.deepEqual(names.sort(comparePaths), [
    "a/page1.jpg", "a/page2.jpg", "a/page10.jpg", "b/1.png", "cover.jpg",
  ]);
});

test("only real images count as pages", () => {
  assert.ok(isPage("vol 1/001.JPG"));
  for (const name of ["ComicInfo.xml", "__MACOSX/001.jpg", "a/._001.jpg", "Thumbs.db", "jpg", "vol.1/jpg", "a.constructor"])
    assert.ok(!isPage(name), name);
});
