/**
 * The tag grammar, said once so the pull dialog and its hint cannot drift apart.
 *
 * The table drives the cases: a tag that starts with a separator, one that carries a character
 * Docker refuses, one that outgrows the 128-character rule, and the empty tag that means "the
 * default" and is therefore legal.
 */
import { describe, expect, it } from "vitest";

import {
  imageReference,
  isValidImageName,
  isValidImageReference,
  isValidImageTag,
  tagPartOf,
} from "@/components/container/imageTags";

describe("the image tag grammar", () => {
  it("accepts the tags Docker does", () => {
    for (const tag of ["latest", "1.19.4", "alpine_3.19", "v2-beta", "0"]) {
      expect(isValidImageTag(tag), tag).toBe(true);
    }
  });

  it("refuses a tag that starts with a separator", () => {
    expect(isValidImageTag(".hidden")).toBe(false);
    expect(isValidImageTag("-v")).toBe(false);
    expect(isValidImageTag("_x")).toBe(false);
  });

  it("refuses a tag carrying a character Docker does not name", () => {
    expect(isValidImageTag("release/1")).toBe(false);
    expect(isValidImageTag("has space")).toBe(false);
    expect(isValidImageTag("colon:tag")).toBe(false);
  });

  it("refuses a tag longer than Docker's 128 characters", () => {
    expect(isValidImageTag("a".repeat(128))).toBe(true);
    expect(isValidImageTag("a".repeat(129))).toBe(false);
  });

  it("treats the empty tag as the default and lets it through", () => {
    expect(isValidImageTag("")).toBe(true);
  });
});

describe("the pull's two fields", () => {
  it("needs a repository name before anything can be pulled", () => {
    expect(isValidImageName("nginx")).toBe(true);
    expect(isValidImageName("registry.example.com:5000/team/app")).toBe(true);
    expect(isValidImageName("   ")).toBe(false);
  });

  it("joins the reference the way the engine reads it: no tag, no colon", () => {
    expect(imageReference(" nginx ", "1.27 ")).toBe("nginx:1.27");
    expect(imageReference("nginx", "")).toBe("nginx");
  });
});

describe("a reference somebody wrote out in full", () => {
  it("finds the tag after the last slash, so a registry port is not read as one", () => {
    expect(tagPartOf("nginx:1.27")).toBe("1.27");
    expect(tagPartOf("registry.example.com:5000/team/app:v2")).toBe("v2");
    expect(tagPartOf("registry.example.com:5000/team/app")).toBe("");
    expect(tagPartOf("nginx")).toBe("");
  });

  it("holds the tag half to Docker's grammar while leaving the name to the engine", () => {
    expect(isValidImageReference("nginx:1.27")).toBe(true);
    expect(isValidImageReference("registry.example.com:5000/team/app:v2")).toBe(true);
    // No tag at all is the engine's "latest", and therefore legal.
    expect(isValidImageReference("nginx")).toBe(true);
    // The port is a name, and the tag that follows the name is what gets checked.
    expect(isValidImageReference("registry.example.com:5000/team/app:.bad")).toBe(false);
    expect(isValidImageReference("nginx:.hidden")).toBe(false);
    expect(isValidImageReference("  ")).toBe(false);
  });
});
