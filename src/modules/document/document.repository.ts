import prisma from "../../config/db.js";
import type { DocumentCreateData } from "./document.types.js";

export const createDocument = async (data: DocumentCreateData) => {
    return prisma.document.create({ data });
};

export const findDocumentsByTenant = async (tenantId: string) => {
    return prisma.document.findMany({
        where: {
            tenantId,
            deletedAt: null,
        },
        select: {
            id: true,
            tenantId: true,
            fileName: true,
            mimeType: true,
            fileSize: true,
            status: true,
            embeddingStatus: true,
            createdAt: true,
            updatedAt: true,
            _count: {
                select: { chunks: true },
            },
        },
        orderBy: {
            createdAt: "desc",
        },
    });
};

export const findDocumentById = async (documentId: string, tenantId: string) => {
    return prisma.document.findFirst({
        where: {
            id: documentId,
            tenantId,
            deletedAt: null,
        },
    });
};

export const findDocumentStatusById = async (documentId: string, tenantId: string) => {
    return prisma.document.findFirst({
        where: {
            id: documentId,
            tenantId,
            deletedAt: null,
        },
        select: {
            id: true,
            fileName: true,
            status: true,
            embeddingStatus: true,
            _count: {
                select: { chunks: true },
            },
        },
    });
};

export const softDeleteDocument = async (documentId: string) => {
    return prisma.document.update({
        where: { id: documentId },
        data: {
            deletedAt: new Date(),
        },
    });
};

export const deleteDocumentChunks = async (documentId: string) => {
    return prisma.documentChunk.deleteMany({
        where: { documentId },
    });
};

export const deleteChatDocumentRelations = async (documentId: string) => {
    return prisma.chatDocument.deleteMany({
        where: { documentId },
    });
};