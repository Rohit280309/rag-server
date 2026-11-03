export interface ChunkerOptions {
    chunkSize?: number;
    overlap?: number;
    separators?: string[];
    headerPrefix?: string;
}

const DEFAULT_CHUNK_SIZE = 1000;
const DEFAULT_OVERLAP = 200;
const DEFAULT_SEPARATORS = [
    "\n\n",       // Paragraphs / Markdown blocks
    "\n",         // Lines / List items
    ". ",         // Sentence boundaries
    "? ",
    "! ",
    "; ",         // Clauses
    ", ",
    " ",          // Words
];

/**
 * Finds the optimal split point within the buffer searching backwards from targetSize.
 * Evaluates separators in priority order (paragraphs > lines > sentences > words).
 */
function findSplitPoint(
    buffer: string,
    targetSize: number,
    minSize: number,
    separators: string[]
): number {
    if (buffer.length <= targetSize) {
        return buffer.length;
    }

    const searchWindow = buffer.slice(0, targetSize + 1);

    for (const sep of separators) {
        const lastIdx = searchWindow.lastIndexOf(sep);
        // Ensure the split point is within acceptable bounds
        if (lastIdx !== -1 && lastIdx >= minSize) {
            return lastIdx + sep.length;
        }
    }

    // Secondary fallback: find the last whitespace in the window if minSize wasn't satisfied
    const lastWhitespace = searchWindow.search(/\s+(?=\S*$)/);
    if (lastWhitespace !== -1 && lastWhitespace > 0) {
        return lastWhitespace + 1;
    }

    // Final fallback: hard slice at targetSize (e.g. continuous base64 / unbroken strings)
    return targetSize;
}

/**
 * Calculates a clean overlap start position that doesn't bisect words.
 */
function findCleanOverlapStart(
    buffer: string,
    splitIndex: number,
    overlap: number
): number {
    if (overlap <= 0 || splitIndex <= overlap) {
        return splitIndex;
    }

    const rawStart = Math.max(0, splitIndex - overlap);
    const candidate = buffer.slice(rawStart, splitIndex);

    // Look for the first whitespace in candidate to align overlap to a word boundary
    const firstSpace = candidate.search(/\s+/);
    if (firstSpace !== -1 && rawStart + firstSpace < splitIndex) {
        return rawStart + firstSpace + 1;
    }

    return rawStart;
}

/**
 * Synchronously splits a complete text string into boundary-aware recursive chunks.
 */
export function splitTextRecursive(
    text: string,
    options?: ChunkerOptions
): string[] {
    const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const overlap = options?.overlap ?? DEFAULT_OVERLAP;
    const separators = options?.separators ?? DEFAULT_SEPARATORS;
    const headerPrefix = options?.headerPrefix;

    if (overlap >= chunkSize) {
        throw new Error("Chunk overlap must be smaller than chunk size");
    }

    if (!text || text.trim().length === 0) {
        return [];
    }

    const minSize = Math.max(1, Math.floor(chunkSize * 0.4));
    const chunks: string[] = [];
    let remaining = text.trim();

    while (remaining.length > chunkSize) {
        const splitPoint = findSplitPoint(remaining, chunkSize, minSize, separators);
        const rawChunk = remaining.slice(0, splitPoint).trim();

        if (rawChunk.length > 0) {
            const formatted = headerPrefix ? `${headerPrefix}\n${rawChunk}` : rawChunk;
            chunks.push(formatted);
        }

        const overlapStart = findCleanOverlapStart(remaining, splitPoint, overlap);
        // Guarantee progress to prevent infinite loops
        const nextStart = Math.max(splitPoint > overlapStart ? overlapStart : splitPoint, 1);
        remaining = remaining.slice(nextStart).trimStart();
    }

    if (remaining.trim().length > 0) {
        const rawChunk = remaining.trim();
        const formatted = headerPrefix ? `${headerPrefix}\n${rawChunk}` : rawChunk;
        chunks.push(formatted);
    }

    return chunks;
}

/**
 * Asynchronously streams boundary-aware recursive chunks from an AsyncIterable<string>.
 * Preserves O(1) memory footprint while ensuring chunks split at natural paragraph,
 * sentence, and word boundaries.
 */
export async function* chunkTextStream(
    textStream: AsyncIterable<string>,
    options?: ChunkerOptions
): AsyncGenerator<string> {
    const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const overlap = options?.overlap ?? DEFAULT_OVERLAP;
    const separators = options?.separators ?? DEFAULT_SEPARATORS;
    const headerPrefix = options?.headerPrefix;

    if (overlap >= chunkSize) {
        throw new Error("Chunk overlap must be smaller than chunk size");
    }

    const minSize = Math.max(1, Math.floor(chunkSize * 0.4));
    let buffer = "";

    for await (const text of textStream) {
        buffer += text;

        while (buffer.length >= chunkSize) {
            const splitPoint = findSplitPoint(buffer, chunkSize, minSize, separators);
            const rawChunk = buffer.slice(0, splitPoint).trim();

            if (rawChunk.length > 0) {
                const formatted = headerPrefix ? `${headerPrefix}\n${rawChunk}` : rawChunk;
                yield formatted;
            }

            const overlapStart = findCleanOverlapStart(buffer, splitPoint, overlap);
            const nextStart = Math.max(splitPoint > overlapStart ? overlapStart : splitPoint, 1);
            buffer = buffer.slice(nextStart).trimStart();
        }
    }

    if (buffer.trim().length > 0) {
        const rawChunk = buffer.trim();
        const formatted = headerPrefix ? `${headerPrefix}\n${rawChunk}` : rawChunk;
        yield formatted;
    }
}