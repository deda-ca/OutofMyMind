import { describe, expect, it } from 'vitest';
import { reactive } from 'vue';
import type { LlamaModel, LlamaParam } from '@jarvis/api';
import {
    blankHeader,
    blankModel,
    copyModel,
    findModel,
    applyParamsIni,
    hasIssueUnder,
    isAbsolutePath,
    issuesByPath,
    moveItem,
    nameFromFile,
    newName,
    paramsIni,
    settingCount,
    warningPath,
    warningsByPath
} from '../src/pages/ai/common/llama-preset.ts';

// The llama.cpp models dialog's logic (docs/engines.md, llama.cpp models).

const param = (key: string, value = '', enabled = true): LlamaParam => ({ key, value, enabled });
const model = (name: string, fields: Partial<LlamaModel> = {}): LlamaModel => ({ ...blankModel(name), model: `/m/${name}.gguf`, ...fields });

describe('names', () => {
    it('finds a free name, takes one from a file, and finds a model by its name or alias', () => {
        const models = [blankModel('New model'), blankModel('new model 2')];
        expect(newName(models, 'New model')).toBe('New model 3');
        expect(newName(models, 'Qwen')).toBe('Qwen');
        expect(nameFromFile(' /m/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf ')).toBe('Qwen3.6-35B-A3B-UD-Q4_K_XL');

        const list = [model('Qwen-a', { alias: 'Qwen, q' }), model('Qwen')];
        expect(findModel(list, 'Qwen-a')).toBe(0);
        expect(findModel(list, 'q')).toBe(0);
        // A name wins over an alias.
        expect(findModel(list, 'Qwen')).toBe(1);
        expect(findModel(list, 'nope')).toBe(-1);
    });

    it('copies a model under a new name, off when it has an alias (two that are on cannot share it)', () => {
        const withAlias = model('Qwen', { alias: 'fast', params: [param('c', '1')] });
        const copy = copyModel(withAlias, [withAlias]);
        expect(copy).toMatchObject({ name: 'Qwen copy', alias: 'fast', enabled: false, params: [param('c', '1')] });
        // A real copy: changing it leaves the original alone.
        copy.params[0]!.value = '2';
        expect(withAlias.params[0]!.value).toBe('1');
        expect(copyModel(model('Plain'), [model('Plain')])).toMatchObject({ name: 'Plain copy', enabled: true });
        expect(copyModel(model('Off', { enabled: false }), [])).toMatchObject({ enabled: false });
    });
});

describe('with Vue reactive models, as the dialog has them', () => {
    // The dialog's models are proxies: `structuredClone` throws on them, which once made Duplicate do nothing.
    it('copies a reactive model', () => {
        const original = reactive(model('Qwen', { alias: 'fast', params: [param('c', '1')] }));
        const copy = copyModel(original, [original]);
        expect(copy).toMatchObject({ name: 'Qwen copy', alias: 'fast', enabled: false, params: [param('c', '1')] });
        copy.params[0]!.value = '2';
        expect(original.params[0]!.value).toBe('1');
    });

    it('applies INI text to a reactive model’s settings in place', () => {
        const current = reactive(model('Qwen', { params: [param('ctx-size', '4096')] }));
        const list = current.params;
        expect(applyParamsIni(current.params, 'ctx-size = 8192\n; jinja = true\n')).toEqual({ errors: [], warnings: [] });
        expect(current.params).toBe(list);
        expect(current.params).toEqual([param('ctx-size', '8192'), param('jinja', '', false)]);
    });
});

describe('issues', () => {
    it('keys the server issues by path, and finds those under a model', () => {
        const issues = issuesByPath([
            { path: ['models', 1, 'alias'], message: 'No brackets' },
            { path: ['models', 1, 'alias'], message: 'Second' },
            { path: ['global', 0, 'key'], message: 'Bad key' },
            { nothing: true }
        ]);
        expect(issues).toEqual({ 'models.1.alias': 'No brackets', 'global.0.key': 'Bad key' });
        expect(hasIssueUnder(issues, 'models.1')).toBe(true);
        expect(hasIssueUnder(issues, 'models.10')).toBe(false);
        expect(issuesByPath('nope')).toEqual({});
        expect(warningPath('models[2].mmproj')).toBe('models.2.mmproj');
    });
});

describe('headers and order', () => {
    it('moves a row to a place, in place, and ignores a move that goes nowhere', () => {
        const list = ['a', 'b', 'c', 'd'];
        expect(moveItem(list, 0, 2)).toBe(true);
        expect(list).toEqual(['b', 'c', 'a', 'd']);
        expect(moveItem(list, 3, 0)).toBe(true);
        expect(list).toEqual(['d', 'b', 'c', 'a']);
        expect(moveItem(list, 1, 1)).toBe(false);
        expect(moveItem(list, 1, 9)).toBe(false);
        expect(moveItem(list, -1, 0)).toBe(false);
        expect(list).toEqual(['d', 'b', 'c', 'a']);
    });

    it('counts only the settings', () => {
        expect(settingCount([blankHeader('GPU'), param('ctx-size', '1')])).toBe(1);
    });
});

describe('a model’s settings as INI text', () => {
    const params = [blankHeader('GPU'), param('device', 'CUDA2'), param('temp', '0.6', false), param('jinja')];

    it('shows the settings as their INI lines, and reads them back the same', () => {
        const text = paramsIni(params);
        expect(text).toBe('## GPU\ndevice = CUDA2\n; temp = 0.6\njinja = true\n');
        const list = params.map((item) => ({ ...item }));
        applyParamsIni(list, text);
        expect(list).toEqual(params);
    });

    it('takes an edit, and leaves the rows as they were while a line can’t be read', () => {
        const list = params.map((item) => ({ ...item }));
        expect(applyParamsIni(list, paramsIni(params).replace('CUDA2', 'CUDA3')).errors).toEqual([]);
        expect(list.find((item) => item.key === 'device')!.value).toBe('CUDA3');

        const bad = applyParamsIni(list, 'ctx-size = 1\nnot a setting!\nmodel = /x.gguf\n');
        expect(bad.errors.map((issue) => issue.line)).toEqual([2, 3]);
        expect(list.find((item) => item.key === 'device')!.value).toBe('CUDA3');
    });
});

describe('paths', () => {
    it('tells an absolute model file from one relative to the engine’s model folder', () => {
        expect(isAbsolutePath('/m/a.gguf')).toBe(true);
        expect(isAbsolutePath('~/m/a.gguf')).toBe(true);
        expect(isAbsolutePath('')).toBe(true);
        expect(isAbsolutePath('Qwen/a.gguf')).toBe(false);
    });

    it('keys the missing-file warnings by path, as the fields look them up', () => {
        expect(
            warningsByPath([
                { path: 'models[0].params[2].value', message: 'No such file: /x' },
                { path: 'global[1].value', message: 'No such file: /y' }
            ])
        ).toEqual({
            'models.0.params.2.value': 'No such file: /x',
            'global.1.value': 'No such file: /y'
        });
    });
});
