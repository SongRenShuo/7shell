/**
 * What an image reference may look like.
 *
 * The tag rule is Docker's own: the tag is alphanumerics, underscores, periods and dashes, must
 * start with a letter or a digit, and stops at 128 characters. The dialog says "no" while somebody
 * types, because a tag the engine will refuse is better discovered before the pull than after it.
 *
 * The repository name is left to the engine — registries, ports and digests make a full grammar
 * this build has no business re-stating — and only "is there a name at all" is asked here.
 */
/** Docker's tag grammar, as one pattern. */
export const IMAGE_TAG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

/** Whether a tag is one the engine would accept. The empty string is "the default tag", and is. */
export function isValidImageTag(tag: string): boolean {
  return tag === "" || IMAGE_TAG_PATTERN.test(tag);
}

/** Whether a pull has a repository to pull at all. */
export function isValidImageName(name: string): boolean {
  return name.trim() !== "";
}

/** The reference a pull travels as: the repository, a colon, and the tag when one was typed. */
export function imageReference(name: string, tag: string): string {
  const repository = name.trim();
  const version = tag.trim();
  return version === "" ? repository : `${repository}:${version}`;
}

/**
 * The tag half of a reference somebody wrote out in full.
 *
 * The colon that matters is the one after the last slash: a registry may carry a port
 * (`registry.example.com:5000/team/app`) and the port is not a tag. A reference with no colon
 * after its last slash writes no tag at all, which the engine reads as `latest`.
 */
export function tagPartOf(reference: string): string {
  const written = reference.trim();
  const colon = written.lastIndexOf(":");
  if (colon <= written.lastIndexOf("/")) {
    return "";
  }
  return written.slice(colon + 1);
}

/**
 * Whether a whole reference is one the engine would accept.
 *
 * The name rule is the loose one this module keeps — registries, ports and digests are the
 * engine's business — and the tag half is held to Docker's own grammar, so the tag dialog and the
 * pull dialog cannot disagree about what a tag is.
 */
export function isValidImageReference(reference: string): boolean {
  return isValidImageName(reference) && isValidImageTag(tagPartOf(reference));
}
