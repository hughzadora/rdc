"use strict";

// GitHub's compare API returns at most 300 files and 250 commits. Treat a
// response at either bound as potentially truncated and fail closed.
const MAX_COMPARE_FILES = 300;
const MAX_COMPARE_COMMITS = 250;

const DOCUMENTATION_ONLY_PATHS = [
  /^README(?:\.zh-CN)?\.md$/,
  /^INDEX\.md$/,
  /^AGENTS\.md$/,
  /^docs\/(?!openapi\.json$).+/,
  /^\.github\/(?:CONTRIBUTING|SECURITY|SUPPORT)\.md$/,
  /^\.github\/ISSUE_TEMPLATE\/.+$/,
  /^\.github\/PULL_REQUEST_TEMPLATE\.md$/,
];

function isDocumentationOnlyPath(path) {
  return DOCUMENTATION_ONLY_PATHS.some((pattern) => pattern.test(path));
}

function classifyExistingTag({ tag, tagCommit, targetSha, compare }) {
  if (!/^[0-9a-f]{40}$/.test(tagCommit) || !/^[0-9a-f]{40}$/.test(targetSha)) {
    throw new Error("Existing tag and verified main candidate must be full commit SHAs.");
  }
  if (tagCommit === targetSha) {
    return { action: "reuse", tag, tagCommit, targetSha, changedPaths: [] };
  }
  if (!compare || typeof compare !== "object") {
    throw new Error("Compare response is missing; refusing to classify the existing tag.");
  }
  if (compare.status !== "ahead") {
    throw new Error(
      `Existing release tag ${tag} is not an ancestor of verified main ${targetSha}.`,
    );
  }
  if (
    compare.base_commit?.sha !== tagCommit ||
    compare.merge_base_commit?.sha !== tagCommit ||
    compare.behind_by !== 0 ||
    !Number.isInteger(compare.ahead_by) ||
    compare.ahead_by <= 0
  ) {
    throw new Error("Compare response does not prove the tag commit is an ancestor of main.");
  }
  if (!Array.isArray(compare.commits) || compare.commits.length === 0) {
    throw new Error("Compare response has no commit list; refusing an incomplete result.");
  }
  if (
    compare.commits.length >= MAX_COMPARE_COMMITS ||
    compare.ahead_by !== compare.commits.length ||
    (Number.isInteger(compare.total_commits) && compare.total_commits !== compare.ahead_by)
  ) {
    throw new Error(
      "Compare response commit list is incomplete or truncated; refusing to classify.",
    );
  }
  if (!Array.isArray(compare.files) || compare.files.length === 0) {
    throw new Error("Compare response has no file list; refusing an incomplete result.");
  }
  if (compare.files.length >= MAX_COMPARE_FILES) {
    throw new Error("Compare response file list may be truncated; refusing to classify.");
  }
  const changedPaths = compare.files.map((file) => {
    if (!file || typeof file.filename !== "string" || file.filename.length === 0) {
      throw new Error("Compare response contains an invalid changed file entry.");
    }
    return file.filename;
  });
  const uniquePaths = [...new Set(changedPaths)].sort();
  const sourceChanges = uniquePaths.filter((path) => !isDocumentationOnlyPath(path));
  if (sourceChanges.length > 0) {
    throw new Error(
      `Existing release tag ${tag} does not point to verified main ${targetSha}; non-documentation changes require a version bump: ${sourceChanges.join(", ")}.`,
    );
  }
  return {
    action: "skip",
    reason: "documentation-only",
    tag,
    tagCommit,
    targetSha,
    changedPaths: uniquePaths,
  };
}

module.exports = { classifyExistingTag, isDocumentationOnlyPath };
