export interface ChunkerOptions {
    chunkSize: number;
    overlap: number;
}

export async function* chunkTextStream(
    textStream: AsyncIterable<string>,
    options: ChunkerOptions
): AsyncGenerator<string> {
    const { chunkSize, overlap } = options;

    if (overlap >= chunkSize) {
        throw new Error("Chunk overlap must be smaller than chunk size");
    }

    let buffer = "";

    for await (const text of textStream) {
        buffer += text;

        while (buffer.length >= chunkSize) {
            const chunk = buffer.slice(0, chunkSize);

            yield chunk;

            buffer = buffer.slice(chunkSize - overlap);
        }
    }

    if (buffer.trim().length > 0) {
        yield buffer;
    }
}