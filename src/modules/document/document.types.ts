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