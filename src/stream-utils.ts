import type { Stream } from '@libp2p/interface';

const DEFAULT_STREAM_TIMEOUT_MS = 20_000;

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunkToBytes(chunk: Uint8Array | { subarray: () => Uint8Array }): Uint8Array {
    if (chunk instanceof Uint8Array) {
        return chunk;
    }
    return chunk.subarray();
}

async function withStreamTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    label: string
): Promise<T> {
    if (timeoutMs <= 0) {
        return promise;
    }

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
            timeoutMs
        );
    });

    try {
        return await Promise.race([promise, timeout]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

export async function readStreamText(
    stream: Stream,
    timeoutMs = DEFAULT_STREAM_TIMEOUT_MS
): Promise<string> {
    const decoder = new TextDecoder();
    const parts: string[] = [];

    const readAll = async (): Promise<void> => {
        for await (const chunk of stream) {
            parts.push(decoder.decode(chunkToBytes(chunk)));
        }
    };

    await withStreamTimeout(readAll(), timeoutMs, 'Stream read');
    return parts.join('');
}

export async function writeStreamText(
    stream: Stream,
    text: string,
    timeoutMs = DEFAULT_STREAM_TIMEOUT_MS
): Promise<void> {
    const data = new TextEncoder().encode(text);
    if (!stream.send(data)) {
        await withStreamTimeout(stream.onDrain(), timeoutMs, 'Stream drain');
    }
    await withStreamTimeout(stream.close(), timeoutMs, 'Stream close');
}

export async function writeStreamTextAndReadResponse(
    stream: Stream,
    text: string,
    timeoutMs = DEFAULT_STREAM_TIMEOUT_MS
): Promise<string> {
    const responsePromise = readStreamText(stream, timeoutMs);

    const data = new TextEncoder().encode(text);
    if (!stream.send(data)) {
        await withStreamTimeout(stream.onDrain(), timeoutMs, 'Stream drain');
    }
    await withStreamTimeout(stream.close(), timeoutMs, 'Stream close');

    return responsePromise;
}
