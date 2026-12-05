// The Basalt plugin's text (docs/plugins.md, Its text): the client puts it under `plugin.basalt`. English only, as the rest.
// A key named as one of the models dialog's (`ai.models.*`) is Basalt's own word there (docs/engine-plugins.md).

export default {
    sharedHint:
        'Basalt’s engine block: settings every model starts with; a model’s own with the same name wins. A setting named server.<name> goes to its server block: server.model-cache-mib = 65536.',
    nameHint: 'Its identity here: in the list, and to tell variants apart. Basalt serves it by its alias, else by this name.',
    aliasHint: 'Optional: the name Basalt serves it by (else its name). One only. Variants of one model can share an alias while one of them is On.',
    model: 'Model file (.basalt)',
    modelPlaceholder: 'Qwen3.8-FN-UD-IQ4_XS.basalt',
    modelRelative: 'Relative to {dir}. tokenizer and image-dir can start with ./ for this file’s folder.',
    modelAbsolute: 'tokenizer and image-dir can start with ./ for this file’s folder.',
    settingsHint:
        'Basalt’s settings for this model, named as in its config: gpu = 2,3, kv = fp8, max-context = 262144. Leave the value empty for a switch that is on; false for one that is off. Off: kept here, left out of the file.',
    keyPlaceholder: 'max-context',
    importFile: 'Basalt’s config file (basalt_config.json)',
    importPlaceholder: '/home/me/basalt/basalt_config.json'
} as const;
