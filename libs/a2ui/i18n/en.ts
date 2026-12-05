// The renderer's own text (docs/a2ui.md, The renderer): `domain.leaf` keys to English, `{name}` placeholders. A host puts
// it under `a2ui` in its catalog; a component given no `t` uses it as it is. A surface's own words (its labels, its
// titles) are data, shown as written, never through this.

export default {
    surface: {
        unknown: 'This can’t be shown: {type}.',
        empty: 'Nothing to show.',
        label: 'Form'
    },
    input: {
        required: 'Required',
        choose: 'Choose…',
        filter: 'Filter…',
        none: 'None',
        on: 'On',
        off: 'Off'
    },
    secret: {
        show: 'Show',
        hide: 'Hide',
        note: 'Goes straight to where it is kept. The model never sees it.'
    },
    table: {
        empty: 'No rows.',
        total: 'Total',
        count: '{count} rows',
        actions: 'Actions',
        select: 'Select this row'
    },
    chart: {
        drawing: 'Drawing the chart…',
        failed: 'The chart couldn’t be drawn: its rows are below.',
        none: 'No rows to draw.'
    },
    stat: {
        none: '—'
    }
};
