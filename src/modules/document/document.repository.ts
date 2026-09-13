import prisma from "../../config/db.js";
import type { DocumentCreateData } from "./document.types.js";

export const createDocument = async (data: DocumentCreateData) => {
    return prisma.document.create({ data })
}