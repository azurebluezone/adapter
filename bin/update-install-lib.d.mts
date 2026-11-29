// Type declarations for the plain-ESM updater helper.
export const DEFAULT_REPO: string;
export const DEFAULT_BRANCH: string;
export const BUNDLED_MCP: string[];
export const PERSONA_MARKER: string;
export function parseArgs(argv: string[]): any;
export function planGitUpdate(input?: { dirty?: boolean; head?: string; remote?: string; base?: string }): { action: string; reason: string };
export function resetPluginConfig(config: any, options?: any): { config: any; removed: { agents: string[]; mcp: string[]; providers: string[]; defaultAgent: string | null; model: any } };
export function extractCredentials(config: any, zombieConfig: any): { providerId: string; providerUrl: string; providerKey: string };
export function verifyInstallShape(input?: any): { ok: boolean; problems: string[]; checks: Array<{ name: string; ok: boolean; detail?: string }> };
export function chooseTarget(input?: any): string;
export function parseOpencodeVersion(text: string): { major: number; version: string } | null;
export function buildInstallArgs(input?: any): string[];
