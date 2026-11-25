export interface DocumentUploadInput {
    fileName: string;
    mimeType: string;
    fileSize: number;
}

export interface DocumentUploadResponse {
    documentId: string;
    uploadUrl: string;
    expiresIn: number;
}

export interface DocumentCreateData {
    id: string,
    tenantId: string,
    fileName: string,
    fileHash: null,
    mimeType: string,
    fileSize: bigint,
    s3Bucket: string,
    s3Key: string,
    status: "PENDING",
}

export interface DocumentItemResponse {
    id: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
    status: string;
    embeddingStatus: string;
    chunkCount: number;
    createdAt: Date;
    updatedAt: Date;
}

export interface DocumentStatusResponse {
    id: string;
    fileName: string;
    status: string;
    embeddingStatus: string;
    chunkCount: number;
}