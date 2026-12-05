import { computed } from 'vue';

import { failedChecks } from '../core/checks.ts';
import type { Scope } from '../core/data.ts';
import type { A2uiComponent, CheckRule } from '../core/types.ts';
import { ariaOf, bound, domId, evalContext, textOf, useSurface, write } from './context.ts';

/**
 * What an input shares: its DOM id, label, value (read from and written to its binding as the user types), and the
 * messages of its checks that fail, shown once it was changed or a send was tried.
 */
export function useInput(props: { component: A2uiComponent; scope: Scope }) {
    const surface = useSurface();
    const id = computed(() => domId(surface, props.component, props.scope));
    const label = computed(() => (props.component.label !== undefined ? textOf(surface, props.component.label, props.scope) : ''));
    const value = computed({
        get: () => bound(surface, props.component.value, props.scope),
        set: (next: unknown) => {
            write(surface, props.component.value, props.scope, next);
            surface.touched.add(id.value);
        }
    });
    const errors = computed(() => (surface.tried.value || surface.touched.has(id.value) ? failedChecks(props.component, evalContext(surface, props.scope)) : []));
    const required = computed(() => ((props.component['@checks'] ?? []) as CheckRule[]).some((check) => (check.condition as { '@call'?: string })['@call'] === 'required'));
    const aria = computed(() => ariaOf(surface, props.component, props.scope));
    return { surface, id, label, value, errors, required, aria };
}
