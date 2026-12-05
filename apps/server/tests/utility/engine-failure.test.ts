import { describe, expect, it } from 'vitest';

import { replyFailureCause } from '../../src/utility/engine-failure.ts';
import { AppError, StatusCode } from '../../src/utility/index.ts';
import { sorry } from '../../src/utility/sorry.ts';

// Why an engine refused a reply, over what real engines said.

describe('replyFailureCause', () => {
    it('finds out of memory in the log since the request, where llama.cpp says why a model failed to load', () => {
        const log = [
            'load_tensors: offloading 40 repeating layers to GPU',
            '[48119] 0.01.300.131 E ggml_backend_cuda_buffer_type_alloc_buffer: allocating 10745.20 MiB on device 2: cudaMalloc failed: out of memory',
            '21.12.423.294 W srv    operator(): got exception: {"error":{"code":500,"message":"model name=Qwen3.6-35B-A3B failed to load","type":"server_error"}}'
        ].join('\n');
        expect(replyFailureCause('model name=Qwen3.6-35B-A3B failed to load', log)).toBe('outOfMemory');
        expect(replyFailureCause('model name=Qwen3.6-35B-A3B failed to load')).toBe('other');
    });

    it('finds out of memory in the reason', () => {
        expect(replyFailureCause('CUDA out of memory. Tried to allocate 2.00 GiB')).toBe('outOfMemory');
        expect(replyFailureCause('the model needs 21.4 GiB, 9.8 GiB free')).toBe('outOfMemory');
    });

    it('finds a full context', () => {
        expect(replyFailureCause('request exceeds the context window: prompt (81189 tokens) leaves no room to answer in the context (16384); requests are never truncated')).toBe('contextFull');
        expect(replyFailureCause('request (20000 tokens) exceeds the available context size (16384 tokens), try increasing it')).toBe('contextFull');
        expect(replyFailureCause('{"error":{"code":400,"type":"exceed_context_size_error"}}')).toBe('contextFull');
        expect(replyFailureCause("This model's maximum context length is 8192 tokens.")).toBe('contextFull');
        expect(replyFailureCause('{"error":{"code":"context_length_exceeded"}}')).toBe('contextFull');
    });

    it('checks out of memory first, and names nothing else', () => {
        expect(replyFailureCause('request exceeds the context window', 'cudaMalloc failed: out of memory')).toBe('outOfMemory');
        expect(replyFailureCause('tools param requires --jinja flag', 'srv  load_model: loaded')).toBe('other');
        expect(replyFailureCause('')).toBe('other');
    });
});

describe('sorry', () => {
    it('says the cause in a few words', () => {
        expect(sorry(new AppError(StatusCode.BadGateway, 'api.engine.outOfMemoryShared', { params: { name: 'llama.cpp', model: 'm', others: 'Basalt' } }))).toBe('llama.cpp ran out of GPU memory.');
        expect(sorry(new AppError(StatusCode.BadGateway, 'api.engine.contextFull', { params: { name: 'Basalt', reason: 'r' } }))).toBe('The conversation is too long for the model. Start a new one.');
    });
});
