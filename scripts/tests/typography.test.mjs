// The type scale, on the page it was worked out for.
//
// Four sizes and one weight, each with a job: a name is `text-sm`/medium, a sentence is `text-sm`,
// a supporting sentence is `text-xs`, and machine text — a code, a fingerprint, a version — is
// `text-[11px]` in the monospace face. Nothing is smaller than that, and nothing is bolder than
// medium. It is written out in `docs/ui-conventions.md`.
//
// The settings page is where it is checked first, because it is where the drift was: a page that
// grew a 10px line here and a `font-semibold` there stops having a scale and starts having
// accidents, and an accidental size is one nobody can point at a reason for.
//
// What it looks at is the class list in the file, which is the mechanism: a test document lays
// nothing out, so a size that was never applied is not something an assertion could read back.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { REPO_ROOT } from "../lib/descriptors.mjs";

const SETTINGS = path.join(REPO_ROOT, "apps", "desktop", "src", "components", "settings");

/** Every component of the settings page, and the shared pieces it draws. */
function sources() {
  return readdirSync(SETTINGS)
    .filter((name) => name.endsWith(".vue"))
    .map((name) => ({ name, source: readFileSync(path.join(SETTINGS, name), "utf8") }));
}

/** Fails the run if the scan read nothing: a scan that finds no file is a broken check. */
function files() {
  const found = sources();
  assert.ok(found.length > 0, "no settings component was read at all, which is a broken check");
  return found;
}

test("nothing on the settings page is drawn below the smallest step", () => {
  const offenders = [];
  for (const { name, source } of files()) {
    for (const match of source.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) {
      if (Number(match[1]) < 11) {
        offenders.push(`${name}: ${match[0]}`);
      }
    }
  }

  assert.deepEqual(offenders, [], `the smallest step is 11px, for machine text: ${offenders.join(", ")}`);
});

test("nothing on the settings page is louder than medium", () => {
  const offenders = [];
  for (const { name, source } of files()) {
    for (const match of source.matchAll(/font-(bold|semibold|extrabold|black)\b/g)) {
      offenders.push(`${name}: ${match[0]}`);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `a name is medium and a sentence is not bold, so there is nothing below to shout with: ${offenders.join(", ")}`,
  );
});

// The two families the interface names, against the files and the declarations that make the names
// mean anything.
//
// `--font-sans` said `Inter` from the first day this stylesheet existed and nothing loaded it: there
// was no `@font-face` anywhere in the repository and no `.woff2` beside it, so the stack's first
// entry resolved to nothing and every window was drawn in its second. The screen and the file
// disagreed, and no test could tell, because a family that fails to load looks exactly like a family
// that is not there — the fallback is the point of a fallback chain.
//
// This is the check that would have caught it, and it is deliberately about the mechanism rather
// than the pixel: a declaration exists, its `src` names a file that is really in the tree, the file
// really is WOFF2, and the stack's first entry is the family the declaration defines. What it cannot
// see is whether the webview then uses it — that is DevTools and a build, both noted in the plan.

const STYLESHEET = path.join(REPO_ROOT, "apps", "desktop", "src", "styles", "globals.css");
const FONT_DIR = path.join(REPO_ROOT, "apps", "desktop", "src", "assets", "fonts");

/** Every `@font-face` block in the stylesheet. */
function fontFaces() {
  const css = readFileSync(STYLESHEET, "utf8");
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((match) => match[1]);
}

/** The `@font-face` blocks that define one family. */
function facesOf(family) {
  return fontFaces().filter((body) => new RegExp(`font-family:\\s*["']?${family}["']?\\s*;`).test(body));
}

test("the stylesheet declares the family its stack names first, and ships the file", () => {
  const css = readFileSync(STYLESHEET, "utf8");
  const sans = css.match(/--font-sans:\s*([^;]+);/);
  const mono = css.match(/--font-mono:\s*([^;]+);/);
  assert.ok(sans, "no --font-sans in the stylesheet");
  assert.ok(mono, "no --font-mono in the stylesheet");

  // The first entry of each stack, which is the one that is supposed to reach the screen.
  const first = (declaration) =>
    declaration[1]
      .split(",")[0]
      .trim()
      .replace(/^["']|["']$/g, "");
  assert.equal(first(sans), "Inter", "--font-sans must lead with the face this build bundles");
  assert.equal(first(mono), "JetBrains Mono", "--font-mono must lead with the face this build bundles");

  for (const [family, file] of [
    ["Inter", "inter-latin.woff2"],
    ["JetBrains Mono", "jetbrains-mono-latin.woff2"],
  ]) {
    const faces = facesOf(family);
    assert.ok(faces.length > 0, `no @font-face defines ${family}, so the name in the stack is a fiction`);

    // Every face names a file that exists, and every file is really WOFF2 — the signature is the
    // four bytes `wOF2`, and a renamed HTML error page from a download would fail here rather than
    // in an installed build with a font that silently does not load.
    for (const body of faces) {
      const src = body.match(/src:\s*url\(["']?([^"')]+)["']?\)/);
      assert.ok(src, `an @font-face for ${family} has no src`);
      const resolved = path.resolve(path.dirname(STYLESHEET), src[1]);
      const bytes = readFileSync(resolved);
      assert.equal(bytes.subarray(0, 4).toString("latin1"), "wOF2", `${src[1]} is not a WOFF2 file`);
      assert.ok(body.includes("font-display: swap"), `the face in ${src[1]} must be drawn with swap`);
    }

    assert.ok(
      readdirSync(FONT_DIR).includes(file),
      `${file} is not in the tree, so ${family} arrives from nowhere at runtime`,
    );
  }
});

test("both families carry the subsets the interface's text needs, and only those", () => {
  for (const family of ["Inter", "JetBrains Mono"]) {
    const faces = facesOf(family);
    const ranges = faces.map((body) => body.match(/unicode-range:\s*([^;]+);/)?.[1] ?? "");
    assert.ok(
      ranges.every((range) => range.length > 0),
      `a ${family} face has no unicode-range: without one it claims every character in the document`,
    );
    // latin and latin-ext, which are the two the interface writes in. A face with neither of the
    // ranges below is a subset nobody selects; a third face would be a range this build does not
    // say anything in.
    assert.equal(faces.length, 2, `${family} should be the latin and latin-ext subsets and nothing else`);
    assert.ok(
      ranges.some((range) => range.includes("U+0000-00FF")),
      `${family} has no latin range (U+0000-00FF), which is most of what the interface writes`,
    );
    assert.ok(
      ranges.some((range) => range.includes("U+0100-02BA")),
      `${family} has no latin-ext range (U+0100-02BA), which is the accented half`,
    );
  }
});

test("the stacks fall back to the system's Chinese faces rather than bundling one", () => {
  const css = readFileSync(STYLESHEET, "utf8");
  for (const [token, name, latin] of [
    ["--font-sans", "the interface", "Inter"],
    ["--font-mono", "the terminal", "JetBrains Mono"],
  ]) {
    const declaration = css.match(new RegExp(`${token}:\\s*([^;]+);`))?.[1] ?? "";
    for (const cjk of ["PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC"]) {
      assert.ok(
        declaration.includes(cjk),
        `${name} stack has no ${cjk}: Chinese text falls to whatever the webview picks, and the two \
platforms disagree about what that is`,
      );
    }
    // The CJK faces come after the Latin ones, so they are reached only for the characters the
    // Latin cut does not have. A CJK face first would draw the Latin text in it too.
    const latinAt = declaration.indexOf(latin);
    assert.ok(latinAt >= 0, `${name} stack does not name ${latin} at all`);
    assert.ok(
      latinAt < declaration.indexOf("PingFang SC"),
      `${name} stack must name its Latin face before its Chinese ones`,
    );
  }
});
