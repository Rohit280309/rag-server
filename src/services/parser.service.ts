import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { parse as parseCsv } from "csv-parse";
import { PDFParse } from "pdf-parse";
import { logger } from "../config/logger.js";

export interface ParseDocumentInput {
    stream: NodeJS.ReadableStream;
    fileName: string;
    mimeType?: string;
}

export const SUPPORTED_EXTENSIONS = [
    ".md",
    ".ts",
    ".txt",
    ".json",
    ".py",
    ".csv",
    ".pdf",
] as const;

export type SupportedExtension = (typeof SUPPORTED_EXTENSIONS)[number];

/**
 * Streams plain text, markdown, code, or JSON line-by-line.
 * Maintains O(1) memory footprint regardless of file size.
 */
export async function* parseLineStream(
    stream: NodeJS.ReadableStream
): AsyncGenerator<string, void, unknown> {
    const rl = readline.createInterface({
        input: stream,
        crlfDelay: Infinity,
    });

    for await (const line of rl) {
        yield line + "\n";
    }
}

/**
 * Streams CSV rows one-by-one directly from the S3 stream.
 * Converts each row into a self-contained "Column: Value" string to retain
 * semantic header context when processed by downstream streaming chunkers.
 */
export async function* parseCsvStream(
    stream: NodeJS.ReadableStream
): AsyncGenerator<string, void, unknown> {
    const parser = stream.pipe(
        parseCsv({
            columns: true,
            skip_empty_lines: true,
            trim: true,
            relax_quotes: true,
            relax_column_count: true,
        })
    );

    let rowIndex = 0;
    for await (const record of parser) {
        rowIndex++;
        const fields = Object.entries(record as Record<string, string>)
            .map(([col, val]) => `${col}: ${val}`)
            .join(", ");
        yield `Row ${rowIndex}: ${fields}\n`;
    }
}

/**
 * Spools the incoming PDF stream to a temporary disk file to avoid loading
 * large binaries into Node's V8 heap, extracts text page-by-page, and cleans up.
 */
export async function* parsePdfStream(
    stream: NodeJS.ReadableStream
): AsyncGenerator<string, void, unknown> {
    const tempFilePath = path.join(os.tmpdir(), `rag-pdf-${randomUUID()}.pdf`);

    try {
        // Stream network bytes directly to disk (bounded RAM usage)
        await pipeline(stream, fs.createWriteStream(tempFilePath));

        const parser = new PDFParse({ url: pathToFileURL(tempFilePath).href });

        try {
            const result = await parser.getText();
            for (const page of result.pages) {
                if (page.text?.trim()) {
                    yield page.text + "\n";
                }
            }
        } finally {
            await parser.destroy();
        }
    } finally {
        await fs.promises.unlink(tempFilePath).catch((err) => {
            logger.warn(`Failed to remove temporary PDF file ${tempFilePath}: ${err}`);
        });
    }
}

/**
 * Main streaming dispatcher.
 * Transforms an S3 stream into an AsyncGenerator<string> without buffering the whole file in RAM.
 */
export async function* parseDocument({
    stream,
    fileName,
    mimeType,
}: ParseDocumentInput): AsyncGenerator<string, void, unknown> {
    const extension = path.extname(fileName).toLowerCase() as SupportedExtension;

    switch (extension) {
        case ".pdf":
            yield* parsePdfStream(stream);
            break;

        case ".csv":
            yield* parseCsvStream(stream);
            break;

        case ".txt":
        case ".md":
        case ".ts":
        case ".py":
        case ".json":
            yield* parseLineStream(stream);
            break;

        default: {
            if (mimeType === "application/pdf") {
                yield* parsePdfStream(stream);
                break;
            }
            if (mimeType === "text/csv") {
                yield* parseCsvStream(stream);
                break;
            }
            if (mimeType === "application/json" || mimeType?.startsWith("text/")) {
                yield* parseLineStream(stream);
                break;
            }

            throw new Error(
                `Unsupported file type for "${fileName}". Supported extensions: ${SUPPORTED_EXTENSIONS.join(
                    ", "
                )}`
            );
        }
    }
}
