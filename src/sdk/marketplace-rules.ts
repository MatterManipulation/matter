export const MARKETPLACE_FILE = "marketplace.json";
export const REPOSITORY_FOLDER_MAX = 512;
export const REPOSITORY_FOLDER_PATTERN = /^[\w.-]+(?:\/[\w.-]+)*$/;
export const repositorySegments = (path: string) =>
  path.split("/").every((part) => part !== "." && part !== "..");
export const validRepositoryFolder = (path: string) =>
  Array.from(path).length <= REPOSITORY_FOLDER_MAX &&
  REPOSITORY_FOLDER_PATTERN.test(path) &&
  repositorySegments(path);
