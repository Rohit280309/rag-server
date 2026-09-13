import type { DocumentUploadInput, DocumentUploadResponse } from "./document.types.js";
import type { User } from "../../generated/prisma/index.js";
import { randomUUID } from "crypto";
import { createDocument } from "./document.repository.js";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { s3Client } from "../../config/s3.js";

export const documentUploadService = async (
    fileData: DocumentUploadInput,
    user: User
): Promise<DocumentUploadResponse> => {

    const { fileName, fileSize, mimeType } = fileData;
    const tenantId = user?.id;
    const documentId = randomUUID();
    const s3Key = `${tenantId}/${documentId}/${fileName}`;

    const document = await createDocument({
        id: documentId,
        tenantId,
        fileName,
        fileHash: null,
        mimeType,
        fileSize: BigInt(fileSize),
        s3Bucket: process.env.S3_BUCKET!,
        s3Key,
        status: "PENDING",
    })

    const command = new PutObjectCommand({
        Bucket: process.env.S3_BUCKET!,
        Key: s3Key,
        ContentType: mimeType
    });

    const uploadUrl = await getSignedUrl(
        s3Client,
        command,
        { expiresIn: 900 }
    )

    return {
        documentId: document?.id,
        uploadUrl,
        expiresIn: 900
    }
}