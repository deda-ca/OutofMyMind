import fs from 'node:fs';
import path from 'node:path';

import { formatPath, readConfigFile } from '../config.ts';
import { McpFileSchema, ProviderIdSchema, RESERVED_PROVIDER_IDS, type McpEntry, type ToolIssue } from '../types/index.ts';

/** The files an MCP server's folder may run without an `mcp.json` that names a command, in order. */
export const MCP_SERVER_FILES = ['server.ts', 'server.js', 'index.ts', 'index.js'];

/** An MCP server found in the MCP folder: its entry, as a `tools.mcp` one, and where it is (`mcp/stocks`). */
export interface FoundMcpServer {
    entry: McpEntry;
    from: string;
}

/**
 * The MCP servers in the MCP folder (docs/tools.md, The MCP folder): a folder each, named by its id, with a
 * `mcp.json` (optional: how to run it and show it; `${NAME}` replaced from `env`) and, without a command there, a
 * server file run with Jarvis's own Node. Folders starting with a dot are skipped. A folder that can't be an MCP server is an
 * issue, and left out. Ids in `taken` (the settings' MCP servers, `tools.mcp`) are refused.
 */
export function findMcpServers(dir: string, taken: ReadonlySet<string>, env: NodeJS.ProcessEnv = process.env): { servers: FoundMcpServer[]; issues: ToolIssue[] } {
    const servers: FoundMcpServer[] = [];
    const issues: ToolIssue[] = [];
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { servers, issues };
        return { servers, issues: [{ path: 'mcp', message: (error as Error).message, level: 'error' }] };
    }
    for (const item of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (item.name.startsWith('.') || !item.isDirectory()) continue;
        const id = item.name;
        const from = `mcp/${id}`;
        const folder = path.join(dir, id);
        const fail = (message: string) => issues.push({ path: from, message, level: 'error' });
        if (!ProviderIdSchema.safeParse(id).success) {
            fail('The folder’s name is the MCP server’s id: lower-case letters, digits and -, up to 30.');
            continue;
        }
        if (RESERVED_PROVIDER_IDS.includes(id)) {
            fail(`"${id}" is a built-in provider: rename the folder.`);
            continue;
        }
        if (taken.has(id)) {
            fail(`"${id}" is an MCP server in the settings already (tools.mcp): rename the folder.`);
            continue;
        }

        const manifest = path.join(folder, 'mcp.json');
        let settings: unknown = {};
        if (fs.existsSync(manifest)) {
            try {
                settings = readConfigFile(manifest, env);
            } catch (error) {
                fail((error as Error).message);
                continue;
            }
        }
        const parsed = McpFileSchema.safeParse(settings);
        if (!parsed.success) {
            for (const issue of parsed.error.issues) fail(`mcp.json${issue.path.length ? ` ${formatPath(issue.path)}` : ''}: ${issue.message}`);
            continue;
        }
        const file = parsed.data;
        let command = file.command;
        let args = file.args;
        if (!command) {
            const server = MCP_SERVER_FILES.find((name) => fs.existsSync(path.join(folder, name)));
            if (!server) {
                fail(`Nothing to run: add a ${MCP_SERVER_FILES.join(', ')} or an mcp.json with a "command".`);
                continue;
            }
            command = process.execPath;
            args = [path.join(folder, server), ...args];
        }
        servers.push({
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
    return { servers, issues };
}
