import prisma from "../../config/db.js";

export const findUserChats = async (userId: string) => {
    return prisma.chat.findMany({
        where: { userId },
        orderBy: { updatedAt: "desc" },
        include: {
            documents: {
                include: {
                    document: {
                        select: {
                            id: true,
                            fileName: true,
                            mimeType: true,
                            fileSize: true,
                            status: true,
                            embeddingStatus: true,
                            createdAt: true,
                        },
                    },
                },
            },
            messages: {
                take: 1,
                orderBy: { createdAt: "desc" },
                select: {
                    content: true,
                    role: true,
                    createdAt: true,
                },
            },
        },
    });
};

export const findChatById = async (chatId: string, userId: string) => {
    return prisma.chat.findFirst({
        where: {
            id: chatId,
            userId,
        },
        include: {
            documents: {
                include: {
                    document: {
                        select: {
                            id: true,
                            fileName: true,
                            mimeType: true,
                            fileSize: true,
                            status: true,
                            embeddingStatus: true,
                            createdAt: true,
                        },
                    },
                },
            },
            messages: {
                orderBy: { createdAt: "asc" },
            },
        },
    });
};

export const createChat = async (userId: string, title?: string) => {
    return prisma.chat.create({
        data: {
            userId,
            title: title || "New Conversation",
        },
        include: {
            documents: {
                include: {
                    document: true,
                },
            },
            messages: true,
        },
    });
};

export const findOwnedDocumentIds = async (
    documentIds: string[],
    tenantId: string
): Promise<string[]> => {
    if (documentIds.length === 0) return [];
    const docs = await prisma.document.findMany({
        where: {
            id: { in: documentIds },
            tenantId,
            deletedAt: null,
        },
        select: { id: true },
    });
    return docs.map((d) => d.id);
};

export const attachDocumentsToChat = async (
    chatId: string,
    documentIds: string[]
) => {
    if (documentIds.length === 0) return { count: 0 };
    return prisma.chatDocument.createMany({
        data: documentIds.map((documentId) => ({
            chatId,
            documentId,
        })),
        skipDuplicates: true,
    });
};

export const attachDocumentToChat = async (chatId: string, documentId: string) => {
    return prisma.chatDocument.upsert({
        where: {
            chatId_documentId: {
                chatId,
                documentId,
            },
        },
        create: {
            chatId,
            documentId,
        },
        update: {},
        include: {
            document: {
                select: {
                    id: true,
                    fileName: true,
                    mimeType: true,
                    fileSize: true,
                    status: true,
                    embeddingStatus: true,
                },
            },
        },
    });
};

export const detachDocumentFromChat = async (chatId: string, documentId: string) => {
    return prisma.chatDocument.delete({
        where: {
            chatId_documentId: {
                chatId,
                documentId,
            },
        },
    });
};

export const deleteChat = async (chatId: string, userId: string) => {
    return prisma.chat.deleteMany({
        where: {
            id: chatId,
            userId,
        },
    });
};

export const createMessage = async (
    chatId: string,
    role: string,
    content: string,
    sources?: any
) => {
    return prisma.message.create({
        data: {
            chatId,
            role,
            content,
            sources: sources ? sources : undefined,
        },
    });
};

export const updateChatTitle = async (chatId: string, title: string) => {
    return prisma.chat.update({
        where: { id: chatId },
        data: {
            title,
            updatedAt: new Date(),
        },
    });
};
