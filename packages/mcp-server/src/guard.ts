/**
 * Last-line privacy guard for agent-written free text (spec §2: never code,
 * diffs, file paths or prompts). The server instructions tell the agent what a
 * good summary looks like; this rejects the obvious violations so a careless
 * call fails loudly instead of quietly uploading source. It is a tripwire, not
 * a classifier — it cannot prove text is safe.
 */

const CODE_FENCE = /```/;
// An absolute or home-relative path with at least two segments, or a Windows path.
const PATH_LIKE = /(?:^|[\s"'(])(?:~|\.{1,2})?\/[\w.@-]+\/[\w./@-]+|[A-Za-z]:\\[\w\\.-]+/;

export function findPrivacyProblem(text: string): string | null {
  if (CODE_FENCE.test(text)) {
    return "contains a code block; describe the work in words instead";
  }
  if (PATH_LIKE.test(text)) {
    return "contains a file path; refer to the feature or area, not file paths";
  }
  return null;
}
