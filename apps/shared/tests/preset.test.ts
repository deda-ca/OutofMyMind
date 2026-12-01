import { describe, expect, it } from 'vitest';
import { PRESET_COMMENT, aliasList, parsePresetIni, parsePresetParams, presetEffective, presetIni, presetParamsIni, type PresetData, type PresetModel, type PresetParam } from '../index.ts';

// The llama.cpp router preset (docs/engines.md, llama.cpp models): the INI writer and reader.

const param = (key: string, value = '', enabled = true): PresetParam => ({ key, value, enabled });
const header = (value: string): PresetParam => ({ key: '', value, enabled: true, header: true });
const model = (name: string, fields: Partial<PresetModel> = {}): PresetModel => ({ name, alias: '', model: `/m/${name}.gguf`, mmproj: '', notes: '', enabled: true, params: [], ...fields });

describe('presetIni', () => {
    it('writes version 1, the shared settings, then a section per model that is on, with its alias after its files', () => {
        const preset: PresetData = {
            global: [header('Everyone'), param('ctx-size', '8192'), param('jinja')],
            models: [
                model('Qwen-a', {
                    alias: ' Qwen3.6 , Qwen ',
                    mmproj: '/m/mm.gguf',
                    notes: 'Fast\n\nSecond',
                    params: [header('GPU'), param('device', 'CUDA2'), param('temp', '0.6', false), param('-ngl', '999')]
                }),
                model('Off', { enabled: false })
            ]
        };
        expect(presetIni(preset)).toBe(
            [
                'version = 1',
                PRESET_COMMENT,
                '',
                '[*]',
                '## Everyone',
                'ctx-size = 8192',
                'jinja = true',
                '',
                '[Qwen-a]',
                '; Fast',
                '; Second',
                'model = /m/Qwen-a.gguf',
                'mmproj = /m/mm.gguf',
                'alias = Qwen3.6,Qwen',
                '## GPU',
                'device = CUDA2',
                '; temp = 0.6',
                '-ngl = 999',
                ''
            ].join('\n')
        );
        expect(presetIni({ global: [], models: [] })).toBe(`version = 1\n${PRESET_COMMENT}\n`);
    });

    it('writes a blank header as ## and no alias line for an empty alias', () => {
        const text = presetIni({ global: [], models: [model('A', { alias: ' , ', params: [header('')] })] });
        expect(text).toContain('model = /m/A.gguf\n##\n');
        expect(text).not.toContain('alias');
    });
});

describe('presetEffective', () => {
    it('drops comment lines, whatever their indent', () => {
        expect(presetEffective('version = 1\n; note\n[A]\n## Group\n  # indented\nctx-size = 8\n; temp = 1\n')).toBe('version = 1\n[A]\nctx-size = 8\n');
    });
});

describe('parsePresetIni', () => {
    it('reads what presetIni writes, back into the same preset', () => {
        const preset: PresetData = {
            global: [header('Everyone'), param('ctx-size', '8192'), param('jinja')],
            models: [
                model('Qwen-a', {
                    alias: 'Qwen3.6',
                    notes: 'Fast\nSecond',
                    params: [param('mmproj', '/m/mm.gguf'), header('GPU'), param('device', 'CUDA2'), param('temp', '0.6', false), param('no-warmup')]
                }),
                model('Qwen-b', { alias: 'Qwen3.6' })
            ]
        };
        const parsed = parsePresetIni(presetIni(preset));
        expect(parsed.errors).toEqual([]);
        expect(parsed.warnings).toEqual([]);
        expect({ global: parsed.global, models: parsed.models }).toEqual(preset);
        // And writing that gives the same file.
        expect(presetIni(parsed)).toBe(presetIni(preset));
    });

    it('reads the old GUI style: dashes, short forms, bare flags, settings before any section, # comments', () => {
        const parsed = parsePresetIni(`version = 1
c = 8192
[*]
--threads = 8
[Qwen]
# Very fast coding model
m = /m/q.gguf
mm = /m/mm.gguf
a = fast
## GPU & Offload
n-gpu-layers = 999
# load-on-startup = off
no-warmup
--jinja
`);
        expect(parsed.errors).toEqual([]);
        expect(parsed.global).toEqual([param('c', '8192'), param('threads', '8')]);
        expect(parsed.models).toEqual([
            model('Qwen', {
                model: '/m/q.gguf',
                alias: 'fast',
                notes: 'Very fast coding model',
                params: [param('mm', '/m/mm.gguf'), header('GPU & Offload'), param('n-gpu-layers', '999'), param('load-on-startup', 'off', false), param('no-warmup'), param('jinja')]
            })
        ]);
    });

    it('reads a flag written true as a flag, and keeps any other value as it is', () => {
        const parsed = parsePresetIni('[A]\njinja = true\nflash-attn = on\nx = TRUE\ny =\n');
        expect(parsed.models[0]!.params).toEqual([param('jinja'), param('flash-attn', 'on'), param('x'), param('y')]);
    });

    it('reports a line it cannot read with its number, and an empty or repeated name, and still reads the rest', () => {
        const parsed = parsePresetIni('[A]\nmodel = /m/a.gguf\nthis is not a setting\n[ ]\n[a]\n[A2]\nalias\n');
        expect(parsed.errors).toEqual([
            { line: 3, message: 'Expected "key = value", a [section], or a ; comment' },
            { line: 4, message: 'A section needs a name: [Name]' },
            { line: 5, message: 'Another model is called "a" already' },
            { line: 7, message: 'alias needs a value: alias = …' }
        ]);
        // A name is the same whatever its case.
        const repeated = parsePresetIni('[A]\n[a]\n');
        expect(repeated.errors).toEqual([{ line: 2, message: 'Another model is called "a" already' }]);
        expect(parsed.models.map((item) => item.name)).toEqual(['A', 'a', 'A2']);
    });

    it('warns about a commented-out model line, and takes the CRLF line ends of a file from elsewhere', () => {
        const parsed = parsePresetIni('[A]\r\n; model = /old.gguf\r\nmodel = /new.gguf\r\n');
        expect(parsed.warnings).toEqual([{ line: 2, message: 'A commented-out model line is ignored' }]);
        expect(parsed.models[0]!.model).toBe('/new.gguf');
        expect(parsed.errors).toEqual([]);
    });

    it('lists no models for an empty text, and tolerates a free comment before the first section', () => {
        expect(parsePresetIni('')).toEqual({ global: [], models: [], errors: [], warnings: [] });
        expect(parsePresetIni('; just a note\n[A]\n').models).toHaveLength(1);
    });
});

describe('aliasList', () => {
    it('splits on commas, trims, and drops empties', () => {
        expect(aliasList(' a, b ,, c ')).toEqual(['a', 'b', 'c']);
        expect(aliasList('')).toEqual([]);
    });
});

describe('one model’s settings as INI lines', () => {
    it('writes the rows as a section’s lines, and reads them back the same', () => {
        const params = [header('GPU'), param('n-gpu-layers', '999'), param('jinja'), param('ctx-size', '8192', false), header('')];
        const text = presetParamsIni(params);
        expect(text).toBe('## GPU\nn-gpu-layers = 999\njinja = true\n; ctx-size = 8192\n##\n');
        expect(parsePresetParams(text)).toEqual({ params, errors: [], warnings: [] });
        expect(presetParamsIni([])).toBe('');
    });

    it('reads a bare flag and drops dashes; refuses a section and the model’s own fields; drops a plain comment with a warning', () => {
        const parsed = parsePresetParams('--flash-attn = on\nno-mmap\n[Other]\nmodel = /x.gguf\na = fast\n; just a note\n; alias = x\nnot a line!');
        expect(parsed.params).toEqual([param('flash-attn', 'on'), param('no-mmap')]);
        expect(parsed.errors.map((issue) => issue.line)).toEqual([3, 4, 5, 8]);
        expect(parsed.warnings.map((issue) => issue.line)).toEqual([6, 7]);
    });
});
