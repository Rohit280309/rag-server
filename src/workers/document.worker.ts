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

const isS3NotFoundError = (error: unknown): boolean => {
    if (!error || typeof error !== "object") return false;
    const err = error as {
        name?: string;
        Code?: string;
        $metadata?: { httpStatusCode?: number };
    };
    return (
        err.name === "NoSuchKey" ||
        err.Code === "NoSuchKey" ||
        err.$metadata?.httpStatusCode === 404
    );
};

const processMessage = async (messageBody: string) => {
    try {
        const event = JSON.parse(messageBody);

        if (event.Event === "s3:TestEvent") {
            logger.info("Skipping S3 test notification event");
            return;
        }

        for (const record of event.Records ?? []) {
            if (
                typeof record.eventName === "string" &&
                record.eventName.startsWith("ObjectRemoved")
            ) {
                continue;
            }

            const rawKey = record?.s3?.object?.key;
            if (!rawKey) {
                logger.warn("Skipping SQS record without S3 object key");
                continue;
            }

            const key = decodeURIComponent(rawKey.replace(/\+/g, " "));
            const parts = key.split("/");
            const documentId = parts[1];

            if (!documentId) {
                logger.warn(`Skipping S3 key with unexpected format: ${key}`);
                continue;
            }

            const document = await prisma.document.findUnique({
                where: {
                    id: documentId,
                },
            });

            if (!document || document.deletedAt !== null) {
                logger.info(
                    `Skipping ingestion for missing or deleted document: ${documentId}`
                );
                continue;
            }

            await prisma.document.update({
                where: {
                    id: document.id,
                },
                data: {
                    status: "PROCESSING",
                },
            });

            let response;
            try {
                response = await s3Client.send(
                    new GetObjectCommand({
                        Bucket: document.s3Bucket,
                        Key: document.s3Key,
                    })
                );
            } catch (s3Err) {
                if (isS3NotFoundError(s3Err)) {
                    logger.warn(
                        `S3 object not found for document ${document.id} (${document.s3Key}); marking FAILED and acknowledging SQS message`
                    );
                    await prisma.document.updateMany({
                        where: {
                            id: document.id,
                            deletedAt: null,
                        },
                        data: {
                            status: "FAILED",
                        },
                    });
                    continue;
                }
                throw s3Err;
            }

            if (!response.Body) {
                throw new Error("S3 object has no body");
            }

            try {
                await ingestDocument({
                    documentId: document.id,
                    fileName: document.fileName,
                    mimeType: document.mimeType,
                    tenantId: document.tenantId,
                    stream: Readable.from(
                        response.Body as AsyncIterable<Uint8Array>
                    ),
                });
            } catch (ingestErr) {
                await prisma.document.updateMany({
                    where: {
                        id: document.id,
                        deletedAt: null,
                    },
                    data: {
                        status: "FAILED",
                    },
                });
                throw ingestErr;
            }
        }
    } catch (error) {
        logger.error("Error processing:", error);
        throw error;
    }
};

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