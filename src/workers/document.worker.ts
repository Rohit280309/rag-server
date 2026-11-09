import {
    DeleteMessageCommand,
    ReceiveMessageCommand,
} from "@aws-sdk/client-sqs";
import { sqsClient } from "../config/sqs.js";
import prisma from "../config/db.js";
import { logger } from "../config/logger.js";
import { s3Client } from "../config/s3.js";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { ingestDocument } from "../services/ingestion.service.js";
import { Readable } from "stream";

const queueUrl = process.env.SQS_DOCUMENT_INGESTION_URL!;

const processMessage = async (messageBody: string) => {
    try {

        const event = JSON.parse(messageBody);

        for (const record of event.Records ?? []) {
            const bucket = record.s3.bucket.name;

            const key = decodeURIComponent(
                record.s3.object.key.replace(/\+/g, " ")
            );
            const parts = key.split("/");
            const tenantId = parts[0];
            const documentId = parts[1];

            const document = await prisma.document.findUnique({
                where: {
                    id: documentId!,
                },
            });

            if (!document) {
                throw new Error(`Document not found: ${documentId}`);
            }

            await prisma.document.update({
                where: {
                    id: documentId!,
                },
                data: {
                    status: "PROCESSING",
                },
            });

            const response = await s3Client.send(
                new GetObjectCommand({
                    Bucket: document.s3Bucket,
                    Key: document.s3Key,
                })
            );

            if (!response.Body) {
                throw new Error("S3 object has no body");
            }

            await ingestDocument({
                documentId: document.id,
                fileName: document.fileName,
                mimeType: document.mimeType,
                tenantId: document.tenantId,
                stream: Readable.from(
                    response.Body as AsyncIterable<Uint8Array>
                ),
            });

            // Later:
            // 1. Find Document
            // 2. Download from S3
            // 3. Calculate hash
            // 4. Parse
            // 5. Chunk
            // 6. Generate embeddings
        }
    } catch (error) {
        logger.error("Error processing:", error);
        throw error;
    }
}

async function startWorker() {
    console.log("🚀 Document worker started");
    console.log("Listening to:", queueUrl);

    while (true) {
        try {
            const response = await sqsClient.send(
                new ReceiveMessageCommand({
                    QueueUrl: queueUrl,
                    MaxNumberOfMessages: 10,
                    WaitTimeSeconds: 20,
                    VisibilityTimeout: 300,
                })
            );

            if (!response.Messages?.length) {
                continue;
            }

            for (const message of response.Messages) {
                try {
                    await processMessage(message.Body!);
                    await sqsClient.send(
                        new DeleteMessageCommand({
                            QueueUrl: queueUrl,
                            ReceiptHandle: message.ReceiptHandle!,
                        })
                    );

                    console.log("✅ Message processed");
                } catch (error) {
                    console.error("❌ Failed to process message:", error);
                }
            }
        } catch (error) {
            console.error("❌ SQS polling error:", error);

            // Prevent tight retry loop if Floci is temporarily unavailable
            await new Promise((resolve) => setTimeout(resolve, 5000));
        }
    }
}

startWorker().catch((error) => {
    console.error("Worker crashed:", error);
    process.exit(1);
});