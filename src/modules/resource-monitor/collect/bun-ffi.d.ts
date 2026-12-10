// Minimal declaration of the Bun FFI surface this module calls. @types/bun would
// inject Bun globals into the whole program, which the GUI tests must not see.
declare module "bun:ffi" {
  export const FFIType: {
    readonly u16: number;
    readonly u32: number;
    readonly u64: number;
    readonly i32: number;
    readonly ptr: number;
  };

  export interface DlopenOptions {
    readonly lazy?: boolean;
  }

  export interface SymbolDefinition {
    readonly args: readonly number[];
    readonly returns: number;
  }

  /** Bun returns null for a pointer result that is NULL, never 0. */
  export type SymbolFunction = (
    ...args: readonly (number | bigint | ArrayBufferView | null)[]
  ) => number | null;

  export interface Library<Symbols extends Readonly<Record<string, SymbolFunction>>> {
    readonly symbols: Symbols;
  }

  export function dlopen<Names extends string>(
    path: string,
    symbols: Record<Names, SymbolDefinition>,
    options?: DlopenOptions,
  ): Library<Record<Names, SymbolFunction>>;

  /** The in-memory address of a view, for FFI buffers that carry absolute pointers. */
  export function ptr(view: ArrayBufferView): number;
}
