const DEFAULT_STREAM_TIMEOUT_MS = 20_000;
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function chunkToBytes(chunk) {
    if (chunk instanceof Uint8Array) {
        return chunk;
    }
    return chunk.subarray();
}
async function withStreamTimeout(promise, timeoutMs, label) {
    if (timeoutMs <= 0) {
        return promise;
    }
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    });
    try {
        return await Promise.race([promise, timeout]);
    }
    finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}
export async function readStreamText(stream, timeoutMs = DEFAULT_STREAM_TIMEOUT_MS) {
    const decoder = new TextDecoder();
    const parts = [];
    const readAll = async () => {
        for await (const chunk of stream) {
            parts.push(decoder.decode(chunkToBytes(chunk)));
        }
    };
    await withStreamTimeout(readAll(), timeoutMs, 'Stream read');
    return parts.join('');
}
export async function writeStreamText(stream, text, timeoutMs = DEFAULT_STREAM_TIMEOUT_MS) {
    const data = new TextEncoder().encode(text);
    if (!stream.send(data)) {
        await withStreamTimeout(stream.onDrain(), timeoutMs, 'Stream drain');
    }
    await withStreamTimeout(stream.close(), timeoutMs, 'Stream close');
}
export async function writeStreamTextAndReadResponse(stream, text, timeoutMs = DEFAULT_STREAM_TIMEOUT_MS) {
    const responsePromise = readStreamText(stream, timeoutMs);
    const data = new TextEncoder().encode(text);
    if (!stream.send(data)) {
        await withStreamTimeout(stream.onDrain(), timeoutMs, 'Stream drain');
    }
    await withStreamTimeout(stream.close(), timeoutMs, 'Stream close');
    return responsePromise;
}
