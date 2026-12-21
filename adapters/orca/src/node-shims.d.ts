// Minimal zero-dependency Node built-in declarations for Orca's isolated `.orca/types/tsconfig.json`
// so `adapters/orca` typechecks cleanly without committing `node_modules/`.

declare namespace NodeJS {
  interface ErrnoException extends Error {
    errno?: number;
    code?: string;
    path?: string;
    syscall?: string;
  }
}

interface Buffer extends Uint8Array {
  toString(encoding?: string, start?: number, end?: number): string;
  subarray(begin?: number, end?: number): Buffer;
}

declare const Buffer: {
  byteLength(input: string, encoding?: string): number;
  allocUnsafe(size: number): Buffer;
  from(input: string | Uint8Array, encoding?: string): Buffer;
};

declare const process: {
  readonly pid: number;
  readonly env: Record<string, string | undefined>;
  cwd(): string;
};

declare module "node:crypto" {
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: "hex"): string;
  }
  export function randomUUID(): string;
  export function createHash(algorithm: string): Hash;
}

declare module "node:fs" {
  export interface Dirent {
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export interface Stats {
    size: number;
    mtimeMs: number;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export function existsSync(path: string): boolean;
}

declare module "node:fs/promises" {
  import type { Dirent, Stats } from "node:fs";

  export interface FileHandle {
    read(
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number | null,
    ): Promise<{ bytesRead: number; buffer: Buffer }>;
    stat(): Promise<Stats>;
    close(): Promise<void>;
  }

  export function lstat(path: string): Promise<Stats>;
  export function stat(path: string): Promise<Stats>;
  export function realpath(path: string): Promise<string>;
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>;
  export function readFile(path: string, encoding: "utf8"): Promise<string>;
  export function readFile(path: string): Promise<Buffer>;
  export function writeFile(
    path: string,
    data: string | Uint8Array,
    options?: "utf8" | { encoding?: string; flag?: string },
  ): Promise<void>;
  export function rename(oldPath: string, newPath: string): Promise<void>;
  export function symlink(target: string, path: string): Promise<void>;
  export function rm(path: string, options?: { force?: boolean; recursive?: boolean }): Promise<void>;
  export function readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>;
  export function readdir(path: string): Promise<string[]>;
  export function open(path: string, flags?: string): Promise<FileHandle>;
}

declare module "node:child_process" {
  export interface ExecFileException extends Error {
    code?: number | string;
    killed?: boolean;
    signal?: string | null;
    stdout?: string;
    stderr?: string;
  }
  export function execFile(
    file: string,
    args: readonly string[],
    options: {
      cwd?: string;
      timeout?: number;
      maxBuffer?: number;
      env?: Record<string, string | undefined>;
      encoding?: "utf8";
    },
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
  ): void;
}

declare module "node:os" {
  export function homedir(): string;
  export function tmpdir(): string;
}

declare module "node:path" {
  export const sep: string;
  export const delimiter: string;
  export const posix: {
    normalize(path: string): string;
    join(...paths: string[]): string;
  };
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  export function dirname(path: string): string;
  export function basename(path: string, ext?: string): string;
  export function relative(from: string, to: string): string;
  export function normalize(path: string): string;
  export function isAbsolute(path: string): boolean;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}

declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string, options?: Record<string, unknown>);
    prepare(sql: string): { all(...params: unknown[]): Array<Record<string, unknown>> };
    close(): void;
  }
}
