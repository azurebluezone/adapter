// Type declarations for the plain-ESM permission self-heal helper.
export interface OwnerWritableError {
  path: string;
  code: string;
}
export interface OwnerWritableResult {
  root: string;
  scanned: number;
  changed: number;
  errors: OwnerWritableError[];
}
export function ensureOwnerWritable(root: string): OwnerWritableResult;
