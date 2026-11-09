import prisma from "../config/db.js";
import { chunkTextStream } from "./chunker.service.js";
import { parseDocument } from "./parser.service.js";
import { processDocumentEmbeddings } from "./embedding.service.js";
import { isAstSupported, chunkCodeAST } from "./astParser.service.js";

interface IngestionInput {
    documentId: string;
    fileName: string;
    mimeType: string;
    stream: NodeJS.ReadableStream;
    tenantId?: string;
}

const BATCH_SIZE = 100;

async function streamToString(stream: NodeJS.ReadableStream): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString("utf-8");
}

export const ingestDocument = async ({
    documentId,
    fileName,
    mimeType,
    stream,
    tenantId,
}: IngestionInput) => {
    console.log("📥 Starting ingestion");
    console.log("Document:", documentId);
    console.log("File:", fileName);
    console.log("MIME:", mimeType);

    let resolvedTenantId = tenantId;
    if (!resolvedTenantId) {
        const doc = await prisma.document.findUnique({
            where: { id: documentId },
            select: { tenantId: true },
        });
        if (!doc) {
            throw new Error(`Document with id ${documentId} not found`);
        }
        resolvedTenantId = doc.tenantId;
    }

    let chunkIndex = 0;
    let totalChars = 0;
    let chunkBatch: {
        tenantId: string;
        documentId: string;
        chunkIndex: number;
        content: string;
    }[] = [];

    const flushBatch = async () => {
        if (chunkBatch.length === 0) return;

        await prisma.documentChunk.createMany({
            data: chunkBatch,
            skipDuplicates: true,
        });

        console.log(
            `📦 Saved batch of ${chunkBatch.length} chunks (up to chunk #${chunkIndex})`
        );

        chunkBatch = [];
    };

    if (isAstSupported(fileName)) {
        console.log(`🌲 Using Tree-sitter AST chunker for code file: ${fileName}`);
        const code = await streamToString(stream);
        const codeChunks = await chunkCodeAST(code, fileName, {
            maxChunkChars: 1200,
            overlapChars: 200,
        });

        console.log(`✨ Tree-sitter extracted ${codeChunks.length} semantic AST code chunks`);

        for (const codeChunk of codeChunks) {
            totalChars += codeChunk.content.length;
            chunkBatch.push({
                tenantId: resolvedTenantId,
                documentId,
                chunkIndex: chunkIndex++,
                content: codeChunk.content,
            });

            if (chunkBatch.length >= BATCH_SIZE) {
                await flushBatch();
            }
        }

        await flushBatch();
    } else {
        // Standard document processing (PDF, CSV, TXT, MD)
        const textStream = parseDocument({
            stream,
            fileName,
            mimeType,
        });

        const chunkStream = chunkTextStream(textStream, {
            chunkSize: 1000,
            overlap: 200,
            headerPrefix: `// File: ${fileName}`,
        });

        for await (const chunk of chunkStream) {
            totalChars += chunk.length;

            chunkBatch.push({
                tenantId: resolvedTenantId,
                documentId,
                chunkIndex: chunkIndex++,
                content: chunk,
            });

            if (chunkBatch.length >= BATCH_SIZE) {
                await flushBatch();
            }
        }

        await flushBatch();
    }

    console.log(
        `✅ Ingestion complete: ${chunkIndex} chunks created (${totalChars} characters total)`
    );

    // Process embeddings for pending chunks -> Gemini batch -> pgvector -> READY
    await processDocumentEmbeddings(documentId);

    return {
        documentId,
        totalChunks: chunkIndex,
        totalChars,
    };
};


