import fs from 'node:fs';
import path from 'node:path';

import { formatPath, readConfigFile } from '../config.ts';
import { PluginFileSchema, ProviderIdSchema, RESERVED_PROVIDER_IDS, type McpEntry, type ToolIssue } from '../types/index.ts';

/** The files a plugin folder may run without a `plugin.json` that names a command, in order. */
export const PLUGIN_SERVER_FILES = ['server.ts', 'server.js', 'index.ts', 'index.js'];

/** A plugin found in the plugins folder: its entry, as a `tools.mcp` one, and where it is (`plugins/stocks`). */
export interface FoundPlugin {
    entry: McpEntry;
    from: string;
}

/**
 * The plugins in the plugins folder (docs/tools.md, The plugins folder): a folder each, named by its id, with a
 * `plugin.json` (optional: how to run it and show it; `${NAME}` replaced from `env`) and, without a command there, a
 * server file run with Jarvis's own Node. Folders starting with a dot are skipped. A folder that can't be a plugin is an
 * issue, and left out. Ids in `taken` (the settings' plugins, `tools.mcp`) are refused.
 */
export function findPlugins(dir: string, taken: ReadonlySet<string>, env: NodeJS.ProcessEnv = process.env): { plugins: FoundPlugin[]; issues: ToolIssue[] } {
    const plugins: FoundPlugin[] = [];
    const issues: ToolIssue[] = [];
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { plugins, issues };
        return { plugins, issues: [{ path: 'plugins', message: (error as Error).message, level: 'error' }] };
    }
    for (const item of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (item.name.startsWith('.') || !item.isDirectory()) continue;
        const id = item.name;
        const from = `plugins/${id}`;
        const folder = path.join(dir, id);
        const fail = (message: string) => issues.push({ path: from, message, level: 'error' });
        if (!ProviderIdSchema.safeParse(id).success) {
            fail('The folder’s name is the plugin’s id: lower-case letters, digits and -, up to 30.');
            continue;
        }
        if (RESERVED_PROVIDER_IDS.includes(id)) {
            fail(`"${id}" is a built-in provider: rename the folder.`);
            continue;
        }
        if (taken.has(id)) {
            fail(`"${id}" is a plugin in the settings already (tools.mcp): rename the folder.`);
            continue;
        }

        const manifest = path.join(folder, 'plugin.json');
        let settings: unknown = {};
        if (fs.existsSync(manifest)) {
            try {
                settings = readConfigFile(manifest, env);
            } catch (error) {
                fail((error as Error).message);
                continue;
            }
        }
        const parsed = PluginFileSchema.safeParse(settings);
        if (!parsed.success) {
            for (const issue of parsed.error.issues) fail(`plugin.json${issue.path.length ? ` ${formatPath(issue.path)}` : ''}: ${issue.message}`);
            continue;
        }
        const file = parsed.data;
        let command = file.command;
        let args = file.args;
        if (!command) {
            const server = PLUGIN_SERVER_FILES.find((name) => fs.existsSync(path.join(folder, name)));
            if (!server) {
                fail(`Nothing to run: add a ${PLUGIN_SERVER_FILES.join(', ')} or a plugin.json with a "command".`);
                continue;
            }
            command = process.execPath;
            args = [path.join(folder, server), ...args];
        }
        plugins.push({
            from,
            entry: {
                id,
                name: file.name ?? id,
                icon: file.icon,
                description: file.description,
                command,
                args,
                cwd: file.cwd ? path.resolve(folder, file.cwd) : folder,
                env: file.env,
                timeout: file.timeout
            }
        });
    }
    return { plugins, issues };
}
