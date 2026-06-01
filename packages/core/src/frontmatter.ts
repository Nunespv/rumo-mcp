import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { RumoVaultError } from "./errors.js";
import type { MarkdownArtifact } from "./types.js";

const FRONTMATTER_BOUNDARY = "---";

export function parseMarkdownArtifact(raw: string, filePath: string): MarkdownArtifact {
  const normalized = raw.replace(/\r\n/g, "\n");

  if (!normalized.startsWith(`${FRONTMATTER_BOUNDARY}\n`)) {
    throw new RumoVaultError(
      "schema_invalid",
      `Markdown artifact is missing YAML frontmatter: ${filePath}`,
      { path: filePath }
    );
  }

  const closingBoundary = normalized.indexOf(`\n${FRONTMATTER_BOUNDARY}\n`, FRONTMATTER_BOUNDARY.length + 1);

  if (closingBoundary === -1) {
    throw new RumoVaultError(
      "schema_invalid",
      `Markdown artifact has unterminated YAML frontmatter: ${filePath}`,
      { path: filePath }
    );
  }

  const yamlText = normalized.slice(FRONTMATTER_BOUNDARY.length + 1, closingBoundary);
  const body = normalized.slice(closingBoundary + FRONTMATTER_BOUNDARY.length + 2);
  const frontmatter = parseYaml(yamlText) as Record<string, unknown> | null;

  if (!frontmatter || typeof frontmatter !== "object") {
    throw new RumoVaultError(
      "schema_invalid",
      `Markdown artifact frontmatter must be an object: ${filePath}`,
      { path: filePath }
    );
  }

  return {
    frontmatter,
    body: body.trimStart(),
    raw
  };
}

export function getStringField(
  frontmatter: Record<string, unknown>,
  field: string,
  filePath: string
): string {
  const value = frontmatter[field];

  if (typeof value !== "string") {
    throw new RumoVaultError(
      "schema_invalid",
      `Markdown artifact field "${field}" must be a string: ${filePath}`,
      { path: filePath }
    );
  }

  return value;
}

export function serializeMarkdownArtifact(frontmatter: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(frontmatter).trimEnd()}\n---\n\n${body.trim()}\n`;
}
