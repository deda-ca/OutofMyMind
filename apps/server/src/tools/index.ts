import { CalculatorProvider } from './calculator.ts';
import { ClockProvider } from './clock.ts';
import { WorkspaceProvider, type AttachmentBackend, type WorkspaceFilesBackend } from './workspace.ts';
import { NotifyProvider, type NotifyBackend } from './notify.ts';
import { MemoryProvider, type MemoryBackend } from './memory.ts';
import { PeopleProvider, type PeopleBackend } from './people.ts';
import { SkillsProvider, type SkillBackend } from './skills.ts';
import { ScheduleProvider, type ScheduleBackend } from './schedule.ts';
import { TodoProvider, type TodoBackend } from './todo.ts';
import { TranscriptProvider, type TranscriptBackend } from './transcript.ts';
import { ScreenProvider, type ScreenBackend } from './screen.ts';
import { ScriptsProvider, type ScriptBackend } from './scripts.ts';
import { ChangeProvider, type ChangeBackend } from './change.ts';
import { FormProvider, type FormBackend } from './form.ts';
import { SettingsProvider, type SettingsBackend } from './settings.ts';
import { VaultProvider, type VaultBackend } from './vault.ts';
import { RecordsProvider, type RecordBackend } from './records.ts';
import type { ToolProvider } from './tool.ts';

export * from './tool.ts';
export * from './clock.ts';
export * from './calculator.ts';
export * from './workspace.ts';
export * from './notify.ts';
export * from './schedule.ts';
export * from './todo.ts';
export * from './skills.ts';
export * from './memory.ts';
export * from './people.ts';
export * from './transcript.ts';
export * from './screen.ts';
export * from './scripts.ts';
export * from './change.ts';
export * from './form.ts';
export * from './settings.ts';
export * from './vault.ts';
export * from './records.ts';
export * from './mcp.ts';
export * from './mcp-folder.ts';
export * from './toolset.ts';

/** What the built-in providers need. */
export interface BuiltInProviderContext {
    /** The Workspace tools' folder. */
    workspaceDir: string;
    /** The files given in conversations, for `workspace__save_attachment`: a getter too; without it there is no such tool (tests). */
    attachments?: () => AttachmentBackend;
    /** A file in the workspace was changed by the Workspace tools, by its path there: told to the open screens. */
    onFileChange?: (path: string) => void;
    /** The files' history, which the Workspace tools write through (a getter: it is made after the tools); without it, straight to disk (tests). */
    workspaceFiles?: () => WorkspaceFilesBackend;
    /** The notifications, for the Notify tools; without it there are none (tests). */
    notify?: NotifyBackend;
    /** The schedules, for the Schedule tools: a getter, as they are made after the tools; without it there are none (tests). */
    schedule?: () => ScheduleBackend;
    /** The to-do lists, for the To-do tools: a getter too; without it there are none (tests). */
    todo?: () => TodoBackend;
    /** The skills, for the Skills tools: a getter too; without it there are none (tests). */
    skill?: () => SkillBackend;
    /** The memories, for the Memory tools: a getter too; without it there are none (tests). */
    memory?: () => MemoryBackend;
    /** The people known by voice, for the People tools: a getter too; without it there are none (tests). */
    people?: () => PeopleBackend;
    /** The transcripts, for the Transcript tools: a getter too; without it there are none (tests). */
    transcript?: () => TranscriptBackend;
    /** The to-do lists, the conversations and the plugins on, for the Screen tool: a getter too; without it there is none (tests). */
    screen?: () => ScreenBackend;
    /** Scripts and commands, for the Scripts tools: a getter too; without it there are none (tests). How long a conversation waits for a run. */
    script?: () => ScriptBackend;
    scriptWait?: number | (() => number);
    /** The changes, for the History tools (docs/undo.md): a getter too; without it there are none (tests). */
    change?: () => ChangeBackend;
    /** The wait for a form's answer, for the Form tool (docs/a2ui.md): a getter too; without it there is none (tests). */
    form?: () => FormBackend;
    /** The settings, the plugins and the engines, for the Settings tools (docs/setup-by-talking.md): a getter too; without it there are none (tests). */
    settings?: () => SettingsBackend;
    /** The Vault's Add account, for the Vault tools (docs/setup-by-talking.md): a getter too; without it there are none (tests). */
    vault?: () => VaultBackend;
    /** The collections the owner keeps by talking, for the Records tools (docs/records.md): a getter too; without it there are none (tests). */
    record?: () => RecordBackend;
}

/**
 * The built-in providers, in the order the Tools screen shows them. Their ids are `BUILTIN_PROVIDER_IDS`. Add a new one
 * here (docs/tools.md, Built-in tools).
 */
export function builtInProviders(ctx: BuiltInProviderContext): ToolProvider[] {
    return [
        new WorkspaceProvider(ctx.workspaceDir, ctx.attachments, ctx.onFileChange, ctx.workspaceFiles),
        new CalculatorProvider(),
        new ClockProvider(),
        ...(ctx.notify ? [new NotifyProvider(ctx.notify)] : []),
        ...(ctx.schedule ? [new ScheduleProvider(ctx.schedule)] : []),
        ...(ctx.todo ? [new TodoProvider(ctx.todo)] : []),
        ...(ctx.skill ? [new SkillsProvider(ctx.skill)] : []),
        ...(ctx.memory ? [new MemoryProvider(ctx.memory)] : []),
        ...(ctx.people ? [new PeopleProvider(ctx.people)] : []),
        ...(ctx.transcript ? [new TranscriptProvider(ctx.transcript)] : []),
        ...(ctx.screen ? [new ScreenProvider(ctx.workspaceDir, ctx.screen)] : []),
        ...(ctx.script ? [new ScriptsProvider(ctx.script, ctx.scriptWait)] : []),
        ...(ctx.change ? [new ChangeProvider(ctx.change)] : []),
        ...(ctx.record ? [new RecordsProvider(ctx.record)] : []),
        ...(ctx.form ? [new FormProvider(ctx.form)] : []),
        ...(ctx.settings ? [new SettingsProvider(ctx.settings)] : []),
        ...(ctx.vault ? [new VaultProvider(ctx.vault)] : [])
    ];
}
