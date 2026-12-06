import type {
    DocumentUploadInput,
    DocumentUploadResponse,
    DocumentItemResponse,
    DocumentStatusResponse,
} from "./document.types.js";
import type { User } from "../../generated/prisma/index.js";
import { randomUUID } from "crypto";
import {
    createDocument,
    findDocumentsByTenant,
    findDocumentById,
    findDocumentStatusById,
    softDeleteDocument,
    deleteDocumentChunks,
    deleteChatDocumentRelations,
} from "./document.repository.js";
import { PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { s3Client } from "../../config/s3.js";
import { ApiError } from "../../utils/apiError.js";
import { invalidateDocumentCache } from "../../services/semanticCache.service.js";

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
    });

    const command = new PutObjectCommand({
        Bucket: process.env.S3_BUCKET!,
        Key: s3Key,
        ContentType: mimeType
    });

    const uploadUrl = await getSignedUrl(
        s3Client,
        command,
        { expiresIn: 900 }
    );

    return {
        documentId: document?.id,
        uploadUrl,
        expiresIn: 900
    };
};

export const getDocumentsService = async (
    user: User
): Promise<DocumentItemResponse[]> => {
    const tenantId = user?.id;
    const documents = await findDocumentsByTenant(tenantId);

    return documents.map((doc) => ({
        id: doc.id,
        fileName: doc.fileName,
        mimeType: doc.mimeType,
        fileSize: Number(doc.fileSize),
        status: doc.status,
        embeddingStatus: doc.embeddingStatus,
        chunkCount: doc._count.chunks,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
    }));
};

export const getDocumentStatusService = async (
    documentId: string,
    user: User
): Promise<DocumentStatusResponse> => {
    const tenantId = user?.id;
    const doc = await findDocumentStatusById(documentId, tenantId);

    if (!doc) {
        throw new ApiError(404, "Document not found");
    }

    return {
        id: doc.id,
        fileName: doc.fileName,
        status: doc.status,
        embeddingStatus: doc.embeddingStatus,
        chunkCount: doc._count.chunks,
    };
};

export const deleteDocumentService = async (
    documentId: string,
    user: User
): Promise<{ success: boolean; message: string }> => {
    const tenantId = user?.id;
    const doc = await findDocumentById(documentId, tenantId);

    if (!doc) {
        throw new ApiError(404, "Document not found");
    }

    // 1. Delete object from S3 storage
    try {
        await s3Client.send(
            new DeleteObjectCommand({
                Bucket: doc.s3Bucket,
                Key: doc.s3Key,
            })
        );
    } catch (s3Err) {
        console.warn(`Failed to delete S3 object for document ${documentId}:`, s3Err);
    }

    // 2. Cascade delete document chunk vectors
    await deleteDocumentChunks(documentId);

    // 3. Remove document links from active chats
    await deleteChatDocumentRelations(documentId);

    // 4. Soft-delete the document record
    await softDeleteDocument(documentId);

    // 5. Purge any cached answers referencing this document
    await invalidateDocumentCache(tenantId, documentId);

    return {
        success: true,
        message: "Document deleted successfully",
    };
};