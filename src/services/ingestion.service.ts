import prisma from "../config/db.js";
import { chunkTextStream } from "./chunker.service.js";
import { parseDocument } from "./parser.service.js";
import { processDocumentEmbeddings } from "./embedding.service.js";

interface IngestionInput {
    documentId: string;
    fileName: string;
    mimeType: string;
    stream: NodeJS.ReadableStream;
}

const BATCH_SIZE = 100;

export const ingestDocument = async ({
    documentId,
    fileName,
    mimeType,
    stream,
}: IngestionInput) => {
    console.log("📥 Starting ingestion");
    console.log("Document:", documentId);
    console.log("File:", fileName);
    console.log("MIME:", mimeType);

    // 1. Parser streams text chunks (AsyncIterable<string>)
    const textStream = parseDocument({
        stream,
        fileName,
        mimeType,
    });

    // 2. Chunker streams windowed chunks (AsyncIterable<string>)
    const chunkStream = chunkTextStream(textStream, {
        chunkSize: 1000,
        overlap: 200,
    });

    let chunkIndex = 0;
    let totalChars = 0;
    let chunkBatch: {
        documentId: string;
        chunkIndex: number;
        content: string;
    }[] = [];

    const flushBatch = async () => {
        if (chunkBatch.length === 0) return;

        // Next:
        // 1. generate embeddings for chunkBatch (e.g., with Gemini batchEmbedContents)
        // 2. persist chunks + embeddings

        await prisma.documentChunk.createMany({
            data: chunkBatch,
            skipDuplicates: true,
        });

        console.log(
            `📦 Saved batch of ${chunkBatch.length} chunks (up to chunk #${chunkIndex})`
        );

        chunkBatch = [];
    };

    // 3. Consume chunkStream and buffer into micro-batches
    for await (const chunk of chunkStream) {
        totalChars += chunk.length;

        chunkBatch.push({
            documentId,
            chunkIndex: chunkIndex++,
            content: chunk,
        });

        if (chunkBatch.length >= BATCH_SIZE) {
            await flushBatch();
        }
    }

    // 4. Flush remaining chunks
    await flushBatch();

    console.log(
        `✅ Ingestion complete: ${chunkIndex} chunks created (${totalChars} characters total)`
    );

    // 5. Process embeddings for only PENDING chunks -> Gemini batch -> pgvector -> READY
    await processDocumentEmbeddings(documentId);

    return {
        documentId,
        totalChunks: chunkIndex,
        totalChars,
    };
};


