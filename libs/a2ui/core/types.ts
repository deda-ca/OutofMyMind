// The A2UI 1.0 wire messages as plain interfaces (docs/a2ui.md, The messages), written once: the server checks them
// with the zod in schema.ts, the renderer draws them, and a host's API client imports these types only.

/** The protocol version every message carries. */
export const A2UI_VERSION = '1.0';

/** The catalog this package draws: one id, not an address (the spec says it needn't resolve). */
export const CATALOG_ID = 'jarvis:catalog/1';

/** Any JSON value. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** A binding to the data model: a JSON Pointer, absolute (`/draft/food`) or, inside a template, relative to the item (`food`). */
export interface DataBinding {
    '@path': string;
}

/** A function called by name with named arguments (`{ "@call": "formatNumber", "args": { "value": 3 } }`). */
export interface FunctionCall {
    '@call': string;
    args?: Record<string, unknown>;
    catalogId?: string;
}

/** A literal, a binding or a function call. */
export type DynamicValue = string | number | boolean | unknown[] | Record<string, unknown> | DataBinding | FunctionCall;
export type DynamicString = string | DataBinding | FunctionCall;
export type DynamicNumber = number | DataBinding | FunctionCall;
export type DynamicBoolean = boolean | DataBinding | FunctionCall;
export type DynamicStringList = string[] | DataBinding | FunctionCall;

/** A template: one component drawn for each item of a list in the data model (`path` is bare: not a binding). */
export interface ChildTemplate {
    componentId: string;
    path: string;
}

/** A container's children: ids, or a template. */
export type ChildList = string[] | ChildTemplate;

/** One check on an input or a button: a condition (a binding or a function) and the message when it fails. */
export interface CheckRule {
    condition: DataBinding | FunctionCall;
    message?: string;
}

/** What a function that checks returns. */
export interface ValidationResult {
    valid: boolean;
    code?: string;
    message?: string;
    severity?: 'error' | 'warning' | 'info';
}

/** A button's event: sent to the agent as an `action`. */
export interface ActionEvent {
    name: string;
    context?: Record<string, DynamicValue>;
    userMessage?: DynamicString;
}

/** What a button does: an event for the agent, or a function (run by the renderer, or sent as `callAgentFunction`). */
export type ComponentAction = { event: ActionEvent } | { functionCall: FunctionCall };

/** `@accessibility` on a component. */
export interface AccessibilityAttributes {
    label?: DynamicString;
    description?: DynamicString;
    live?: 'off' | 'polite' | 'assertive';
    hidden?: DynamicBoolean;
}

/** One component of a surface, as the wire carries it: its id, its type, and the type's properties. */
export interface A2uiComponent {
    id: string;
    component: string;
    weight?: number;
    '@accessibility'?: AccessibilityAttributes;
    '@checks'?: CheckRule[];
    [property: string]: unknown;
}

/** `createSurface`: a surface's components and data in one message. */
export interface CreateSurface {
    surfaceId: string;
    catalogId?: string;
    sendDataModel?: boolean;
    components?: A2uiComponent[];
    dataModel?: Record<string, unknown>;
    metadata?: { extensions?: Record<string, unknown> };
}

/** A surface as this package draws and checks it: `createSurface` with its components and data. */
export interface Surface extends CreateSurface {
    components: A2uiComponent[];
    dataModel: Record<string, unknown>;
}

export interface CreateSurfaceMessage {
    version: typeof A2UI_VERSION;
    createSurface: CreateSurface;
}

/** A `createSurface` message whose surface is whole (its components and data model there): what a host builds and keeps. */
export interface SurfaceMessage {
    version: typeof A2UI_VERSION;
    createSurface: Surface;
}

export interface UpdateComponentsMessage {
    version: typeof A2UI_VERSION;
    updateComponents: { surfaceId: string; components: A2uiComponent[] };
}

export interface UpdateDataModelMessage {
    version: typeof A2UI_VERSION;
    /** `value: null` deletes the key at `path`; no path, or `/`: the whole data model. */
    updateDataModel: { surfaceId: string; path?: string; value: unknown };
}

export interface DeleteSurfaceMessage {
    version: typeof A2UI_VERSION;
    deleteSurface: { surfaceId: string };
}

/** The answer to a `callAgentFunction`: its value, or why it failed. */
export interface FunctionResponse {
    functionCallId: string;
    value?: unknown;
    error?: { code: string; message: string };
}

export interface AgentFunctionResponseMessage {
    version: typeof A2UI_VERSION;
    agentFunctionResponse: FunctionResponse;
}

/** A message from the agent to the renderer (those this package uses: not `callRendererFunction`). */
export type AgentMessage = CreateSurfaceMessage | UpdateComponentsMessage | UpdateDataModelMessage | DeleteSurfaceMessage | AgentFunctionResponseMessage;

/** `action`: a button's event, its context resolved, as the renderer sends it. */
export interface A2uiAction {
    name: string;
    surfaceId: string;
    sourceComponentId: string;
    /** ISO 8601. */
    timestamp: string;
    context: Record<string, unknown>;
    userMessage?: string;
    metadata?: { extensions?: Record<string, unknown> };
}

export interface ActionMessage {
    version: typeof A2UI_VERSION;
    action: A2uiAction;
}

/** `callAgentFunction`: a function the renderer doesn't implement, its arguments resolved, sent to the agent. */
export interface CallAgentFunction {
    surfaceId: string;
    functionCallId: string;
    callFunction: FunctionCall & { catalogId?: string };
}

export interface CallAgentFunctionMessage {
    version: typeof A2UI_VERSION;
    callAgentFunction: CallAgentFunction;
}

/** The codes of a validation error. */
export type A2uiErrorCode = 'VALIDATION_FAILED' | 'UNALLOWED_PARENT' | 'UNALLOWED_CHILD';

/** A validation error, in the spec's form (`renderer_to_agent.json`, `error`): where, and why, in words a model can act on. */
export interface A2uiError {
    code: A2uiErrorCode;
    surfaceId: string;
    /** A JSON Pointer into the message checked (`/components/4/options`). */
    path: string;
    message: string;
}

export interface ErrorMessage {
    version: typeof A2UI_VERSION;
    error: A2uiError;
}

/** A message from the renderer to the agent. */
export type RendererMessage = ActionMessage | CallAgentFunctionMessage | ErrorMessage;
