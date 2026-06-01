export type VaultErrorCode =
  | "vault_not_found"
  | "vault_invalid"
  | "reference_not_found"
  | "schema_invalid"
  | "write_conflict"
  | "unsafe_write"
  | "permission_denied"
  | "invalid_input";

export class RumoVaultError extends Error {
  readonly code: VaultErrorCode;
  readonly path: string | undefined;
  readonly ref: string | undefined;

  constructor(
    code: VaultErrorCode,
    message: string,
    details: { path?: string; ref?: string } = {}
  ) {
    super(message);
    this.name = "RumoVaultError";
    this.code = code;
    this.path = details.path;
    this.ref = details.ref;
  }
}
