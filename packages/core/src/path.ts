import path from "node:path";

export function toVaultRelativePath(vaultPath: string, absolutePath: string): string {
  return path.relative(vaultPath, absolutePath).split(path.sep).join("/");
}

export function resolveVaultPath(vaultPath: string, relativePath: string): string {
  const resolvedVault = path.resolve(vaultPath);
  const resolvedPath = path.resolve(resolvedVault, relativePath);

  if (resolvedPath !== resolvedVault && !resolvedPath.startsWith(`${resolvedVault}${path.sep}`)) {
    throw new Error(`Path escapes vault: ${relativePath}`);
  }

  return resolvedPath;
}

export function slugFromFileName(filePath: string): string {
  return path.basename(filePath, path.extname(filePath));
}

export function stripLeadingDate(value: string): string {
  return value.replace(/^\d{4}-\d{2}-\d{2}-(?=.)/, "");
}

export function slugify(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/['"]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return slug || "untitled";
}
