import z from 'zod';
import { LIMITS, buildForm, componentSignatures, errorsText, jsonBytes, nestedComponentSchema, type A2uiAction, type SurfaceMessage } from '@jarvis/a2ui';

import { FORM_PROVIDER_ID, FORM_SURFACE_BYTES_MAX, FORM_TITLE_MAX, FORM_WAIT_MS, type ToolFormOutcome } from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** How a form shown under a call ended: the answer (checked against the form) when it was answered or cancelled. */
export interface FormEnd {
    outcome: ToolFormOutcome;
    action?: A2uiAction;
}

/** What the Form tool needs: the conversation model's wait for a form's answer. */
export interface FormBackend {
    /** Waits for the answer to the form under call `callId`, at most `FORM_WAIT_MS`; a stopped reply stops waiting (`stopped`). */
    awaitForm(conversationId: number, callId: string, form: { title: string; surface: SurfaceMessage }, signal: AbortSignal): Promise<FormEnd>;
}

/** Failed tries in one reply after which `form__ask` says to ask in words (docs/a2ui.md, Local models). */
export const FORM_TRIES_MAX = 3;

/** The arguments as the model is shown them: components a `oneOf` of the `form` profile's, so an engine's grammar can enforce them. */
const ShownArgs = z.object({
    title: z.string().min(1).max(FORM_TITLE_MAX).describe('What the form is for, a few words: "Log a workout".'),
    components: z.array(nestedComponentSchema('form')).min(1).max(LIMITS.components.form).describe('The form: one component or several (a Column is made round them). Children inline; ids optional.'),
    data: z.record(z.string(), z.unknown()).optional().describe('Starting values, by the paths the inputs are bound to: {"exercise": "Bench press", "sets": 3}.'),
    submit: z.string().max(40).optional().describe('The Submit button’s label, when you add no Button: "Log it".'),
    cancel: z.string().max(40).optional().describe('The Cancel button’s label.')
});

/** The arguments as they are checked: loosely, so a component that isn't right is told in A2UI's words by the form's own check. */
const Args = z.object({
    title: z.string().trim().min(1).max(FORM_TITLE_MAX),
    components: z.array(z.unknown()).min(1).max(LIMITS.components.form),
    data: z.record(z.string(), z.unknown()).optional(),
    submit: z.string().trim().max(40).optional(),
    cancel: z.string().trim().max(40).optional()
});

const EXAMPLE = JSON.stringify({
    title: 'Log a workout',
    components: [
        { component: 'TextField', label: 'Exercise', value: { '@path': '/exercise' } },
        {
            component: 'Row',
            children: [
                { component: 'TextField', label: 'Sets', variant: 'number', value: { '@path': '/sets' } },
                { component: 'TextField', label: 'Weight (lb)', variant: 'number', value: { '@path': '/weight' } }
            ]
        }
    ],
    data: { exercise: 'Bench press', sets: 3 },
    submit: 'Log it'
});

const DESCRIPTION = [
    'Shows the user a form in the conversation and waits for their answer (up to 10 minutes): one form instead of several questions. Use it when you need two or more answers at once (an account’s details, a workout, last night’s sleep); for one question, just ask. Never for a password: the tools ask for one in a box of their own.',
    'Components (A2UI; children inline, ids optional):',
    ...componentSignatures('form').map((line) => `- ${line}`),
    'Rules: bind every input to its own path ("value": {"@path": "/sets"}) and put starting values in data; a ChoicePicker’s value is a list of option values; a DateTimeInput sets enableDate, enableTime or both. Submit and Cancel are added when you add no Button; a Button of yours ends the form with its event’s name.',
    `Example: ${EXAMPLE}`
].join('\n');

/** What the model reads when the form was answered: the button, and every input's value. */
export function answeredText(title: string, action: A2uiAction): string {
    const pressed = action.userMessage?.trim() || action.name;
    return `The user filled in the form "${title}" and pressed "${pressed}":\n${JSON.stringify(action.context)}`;
}

/**
 * 📝 Form (docs/a2ui.md, Forms in a conversation): `form__ask`, a form the model writes, drawn under the call on the
 * screens, and its answer the call's result. Effect `read`: it changes nothing. Every agent has it. Refused after the
 * reply has read from outside, and unattended; a form that isn't valid is a failed result with its errors, and after
 * three in a reply the model is told to ask in words.
 */
export class FormProvider extends BuiltInProvider {
    readonly id = FORM_PROVIDER_ID;
    readonly name = 'Form';
    readonly icon = '📝';
    readonly description = 'Forms in a conversation: when Jarvis needs several answers at once, {{user}} fills in one form instead of answering question after question.';
    readonly instructions =
        'form__ask shows {{user}} a form when you need several answers at once ("set up my email", "log a workout", "how did you sleep?"); its answer is the result. A form not answered in time stays in the conversation: their answer then comes as their next message, in a <form> block.';
    private readonly backend: () => FormBackend;

    /** `backend` is a getter: the conversation model is made after the tools. */
    constructor(backend: () => FormBackend) {
        super();
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        const { $schema: _schema, ...parameters } = z.toJSONSchema(ShownArgs, { io: 'input', reused: 'ref' }) as Record<string, unknown>;
        const ask = defineTool({
            name: 'ask',
            effect: 'read',
            description: DESCRIPTION,
            args: Args,
            run: async (args, context) => {
                // What a page or a server said can't plant a form (a password asked for, docs/a2ui.md, Safety).
                if (context.readOutside)
                    throw new ToolFailure(
                        'Not shown: this reply has read from outside (a web page, an email, an MCP server), and a form can’t be asked from what that said. Ask the user in words, or ask them to ask again in a new message.'
                    );
                if (context.unattended) throw new ToolFailure('Not shown: no one is here to fill in a form (a scheduled task). Say what you would have asked.');
                if (context.conversationId === undefined || context.callId === undefined || !context.form) throw new ToolFailure('Not shown: a form can only be shown in a conversation.');
                if ((context.attempt ?? 0) >= FORM_TRIES_MAX) throw new ToolFailure('Ask in words instead: the form failed too many times in this reply.');

                const built = buildForm(
                    {
                        surfaceId: `form_${context.callId}`,
                        components: args.components,
                        ...(args.data ? { data: args.data } : {}),
                        ...(args.submit ? { submit: args.submit } : {}),
                        ...(args.cancel ? { cancel: args.cancel } : {})
                    },
                    'form'
                );
                if (built.errors.length) throw new ToolFailure(`VALIDATION_FAILED: the form wasn’t shown.\n${errorsText(built.errors)}\nFix these and call form__ask again.`);
                if (jsonBytes(built.message) > FORM_SURFACE_BYTES_MAX) throw new ToolFailure('VALIDATION_FAILED: the form is too big. Ask for less at once.');

                const form = { title: args.title, surface: built.message };
                context.form(form);
                const end = await this.backend().awaitForm(context.conversationId, context.callId, form, context.signal);
                context.form({ ...form, ...(end.action ? { answer: end.action } : {}), outcome: end.outcome });
                switch (end.outcome) {
                    case 'answered':
                        // The owner's own answers: not outside text.
                        return answeredText(args.title, end.action!);
                    case 'cancelled':
                        return 'The user cancelled the form: nothing was entered.';
                    case 'expired':
                        return `The form wasn’t answered in ${FORM_WAIT_MS / 60_000} minutes. It stays in the conversation; if they fill it in, it comes as their next message. Tell them so in a few words.`;
                    default:
                        return { text: 'Stopped before the form was answered.', isError: true };
                }
            }
        });
        return [{ ...ask, parameters }];
    }
}
