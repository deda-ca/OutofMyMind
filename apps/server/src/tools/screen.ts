import fs from 'node:fs/promises';
import path from 'node:path';
import z from 'zod';
import { MENU_SCREENS, SCREEN_OPEN_TOOL, SCREEN_PROVIDER_ID, menuScreenName, menuScreensOn, placeFilePath, type MenuScreen } from '@jarvis/shared';

import { FolderPathError, relativeInFolder, resolveInFolder, walkFolder } from '../utility/workspace-folder.ts';
import type { Id } from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** The most files with a name like the one asked for that an error names. */
const SIMILAR_MAX = 5;

/** What the Screen tool needs: the to-do lists, a conversation, and the modules that are on. */
export interface ScreenBackend {
    /** The to-do lists, in order. */
    lists(): Promise<{ _id: Id; name: string; icon: string }[]>;
    /** A conversation's title ('' for none yet), or null when there is no such conversation. */
    conversation(id: Id): Promise<{ title: string } | null>;
    /** The ids of the modules that are on: their screens can be opened. */
    modules(): string[];
}

/** The places that aren't a menu screen. */
const PLACE_KINDS = ['todo', 'file', 'conversation'];

/**
 * 🧭 Screen (docs/bubble.md, Step 3: opening places): `screen__open` moves the screen the user is talking from (the bubble)
 * to a place: a to-do list or the master to-do, a file, a conversation, or a menu screen. The server checks the place
 * exists and answers; the browser that asked follows the call (`ReplyHandlers.tool`) and opens it. It changes no data.
 * Offered only when the message carries a screen (`ToolModel.toolset`, `screen`).
 */
export class ScreenProvider extends BuiltInProvider {
    readonly id = SCREEN_PROVIDER_ID;
    readonly name = 'Screen';
    readonly icon = '🧭';
    readonly description = 'Opens a place in Jarvis on the screen the user is talking from: a to-do list, a file, a conversation, a menu screen.';
    readonly instructions =
        'screen__open moves the Jarvis screen {{user}} is talking from to a place. When you open one, say only a few words ("Opening your shopping list.") or nothing: they see the page change.';
    private readonly dir: string;
    private readonly backend: () => ScreenBackend;

    /** `dir`: the workspace. `backend` is a getter: the to-do and conversation models are made after the tools. */
    constructor(dir: string, backend: () => ScreenBackend) {
        super();
        this.dir = path.resolve(dir);
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: SCREEN_OPEN_TOOL,
                effect: 'read',
                description: `${OPEN_DESCRIPTION} ${PLACES_HELP}`,
                describe: () => this.describeOpen(),
                args: z.object({
                    place: z.string().trim().min(1).max(60).describe('"todo", "file", "conversation", or a screen’s name ("assistant-schedule").'),
                    list: z.number().int().positive().optional().describe('With "todo": the list’s id. Without: the master to-do.'),
                    path: z.string().trim().min(1).max(200).optional().describe('With "file": its path in the workspace, as the Workspace tools give it ("lists/shopping.md").'),
                    id: z.number().int().positive().optional().describe('With "conversation": its id.')
                }),
                run: async (args) => `Opened: ${await this.check(args)}.`
            })
        ];
    }

    /** The description with the to-do lists and the screens as they are now, so a list or a screen opens in one call. */
    private async describeOpen(): Promise<string> {
        const lists = await this.backend().lists();
        const listLine = lists.length ? lists.map((list) => `${list.name} (${list._id})`).join(', ') : 'none yet';
        const screens = this.screens().map((screen) => `${menuScreenName(screen)} (${screen.about})`);
        return [`${OPEN_DESCRIPTION} ${PLACES_HELP}`, `To-do lists: ${listLine}.`, `Screens: ${screens.join(', ')}.`].join('\n');
    }

    /** The menu's screens that can be opened now: a module's only while it is on. */
    private screens(): MenuScreen[] {
        return menuScreensOn(new Set(this.backend().modules()));
    }

    /** Checks the place exists; what was opened, in words. Throws `ToolFailure` with what the model can do instead. */
    private async check(args: { place: string; list?: number | undefined; path?: string | undefined; id?: number | undefined }): Promise<string> {
        switch (args.place) {
            case 'todo': {
                if (args.list === undefined) return 'the master to-do';
                const lists = await this.backend().lists();
                const list = lists.find((item) => item._id === args.list);
                if (!list) throw new ToolFailure(`There is no to-do list ${args.list}. The lists: ${lists.map((item) => `${item.name} (${item._id})`).join(', ') || 'none'}.`);
                return `the to-do list ${list.name}`;
            }
            case 'file':
                if (!args.path) throw new ToolFailure('Give the file’s path with place "file": find it with the Workspace tools first.');
                return this.checkFile(args.path);
            case 'conversation': {
                if (args.id === undefined) throw new ToolFailure('Give the conversation’s id with place "conversation".');
                const conversation = await this.backend().conversation(args.id);
                if (!conversation) throw new ToolFailure(`There is no conversation ${args.id}.`);
                return conversation.title ? `the conversation “${conversation.title}”` : `conversation ${args.id}`;
            }
        }
        const screen = MENU_SCREENS.find((item) => menuScreenName(item) === args.place);
        const open = this.screens();
        if (screen && open.includes(screen)) return `the ${args.place} screen`;
        if (screen) throw new ToolFailure(`${args.place} can’t be opened: its module is turned off.`);
        throw new ToolFailure(`There is no place "${args.place}". A place is ${PLACE_KINDS.map((kind) => `"${kind}"`).join(', ')}, or a screen: ${open.map(menuScreenName).join(', ')}.`);
    }

    /** A file in the workspace, by the path the client will open; else an error naming files with a name like it. */
    private async checkFile(asked: string): Promise<string> {
        const wanted = placeFilePath(asked);
        let file: string;
        try {
            file = await resolveInFolder(this.dir, wanted);
        } catch (error) {
            if (error instanceof FolderPathError) throw new ToolFailure(`"${asked}" is not in the workspace: use a path like "shopping.md" or "recipes/soup.md".`);
            throw error;
        }
        const stat = await fs.lstat(file).catch(() => null);
        if (stat?.isFile()) {
            // The client opens the path as written: it must be the file's own (no "a//b").
            const own = relativeInFolder(this.dir, file);
            if (own !== wanted) throw new ToolFailure(`Use the file’s path as the Workspace tools give it: "${own}".`);
            return own;
        }
        if (stat) throw new ToolFailure(`"${wanted}" is a folder: give a file in it.`);
        const similar = await this.similarFiles(wanted);
        const hint = similar.length ? `Files with a name like it: ${similar.join(', ')}.` : 'Find it with workspace__search or workspace__list.';
        throw new ToolFailure(`There is no file "${wanted}". ${hint}`);
    }

    /** Files whose name (without folder and extension) holds the one asked for, or is held in it. */
    private async similarFiles(wanted: string): Promise<string[]> {
        const stem = (name: string) => path.basename(name, path.extname(name)).toLowerCase();
        const want = stem(wanted);
        if (!want) return [];
        const files = await walkFolder(this.dir, this.dir);
        return files
            .filter((entry) => {
                const own = stem(entry.name);
                return own.includes(want) || want.includes(own);
            })
            .map((entry) => entry.name)
            .sort()
            .slice(0, SIMILAR_MAX);
    }
}

const OPEN_DESCRIPTION =
    'Opens a place in Jarvis on the screen the user is talking from (it only moves the screen, nothing is changed): for "open", "show me", "go to". Then what is there is on the screen.';
const PLACES_HELP =
    'place "todo" with list (its id) opens a to-do list, "todo" alone the master to-do; "file" with path opens a file (find its path with the Workspace tools first); "conversation" with id; or a screen by its name.';
