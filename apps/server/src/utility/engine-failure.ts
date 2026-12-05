// Why an engine refused a reply (docs/engines.md, Why a reply failed): the engine's own words, and the end of its log
// since the request, read for a cause Jarvis can name and give a hint for.

/** A refusal's cause: the GPU is out of memory, the conversation is too long for the model's context, or something else. */
export type ReplyFailureCause = 'outOfMemory' | 'contextFull' | 'other';

/** Out of GPU memory: llama.cpp's `cudaMalloc failed: out of memory`, PyTorch's `CUDA out of memory`, Basalt's `needs X GiB, Y GiB free`. */
const OUT_OF_MEMORY = [/out of memory/i, /needs [\d.]+ ?GiB, [\d.]+ ?GiB free/i];

/** The prompt doesn't fit: Basalt's `exceeds the context window`, llama.cpp's `exceeds the available context size` (`exceed_context_size_error`), OpenAI's `context_length_exceeded` and `maximum context length`. */
const CONTEXT_FULL = [/exceeds? the context window/i, /exceeds? the (available )?context size/i, /exceed_context_size/i, /context[ _]length/i];

/**
 * Why an engine refused a reply. `reason` is what it answered (its error's text, or the whole body); `log` the end of
 * its own log written since the request, where llama.cpp says why a model failed to load. Out of memory is checked
 * first: a model that couldn't load says nothing of the context.
 */
export function replyFailureCause(reason: string, log = ''): ReplyFailureCause {
    if (OUT_OF_MEMORY.some((pattern) => pattern.test(reason) || pattern.test(log))) return 'outOfMemory';
    if (CONTEXT_FULL.some((pattern) => pattern.test(reason))) return 'contextFull';
    return 'other';
}
