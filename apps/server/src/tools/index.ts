import { CalculatorProvider } from './calculator.ts';
import { ClockProvider } from './clock.ts';
import { FilesProvider } from './files.ts';
import type { ToolProvider } from './tool.ts';

export * from './tool.ts';
export * from './clock.ts';
export * from './calculator.ts';
export * from './files.ts';
export * from './mcp.ts';
export * from './plugins.ts';
export * from './toolset.ts';

/** What the built-in providers need. */
export interface BuiltInProviderContext {
    /** The Files tools' folder. */
    filesDir: string;
}

/**
 * The built-in providers, in the order the Tools screen shows them. Their ids are `BUILTIN_PROVIDER_IDS`. Add a new one
 * here (docs/tools.md, Built-in tools).
 */
export function builtInProviders(ctx: BuiltInProviderContext): ToolProvider[] {
    return [new FilesProvider(ctx.filesDir), new CalculatorProvider(), new ClockProvider()];
}
