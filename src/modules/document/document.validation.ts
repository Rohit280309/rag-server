import { z } from "zod"
import { MAX_DOCUMENT_SIZE } from "../../utils/commonUtils.js"

export const documentUploadSchema = z.object({
    fileName: z.string().min(1, "Please provide the filename"),
    mimeType: z.string().min(1, "Please provide mime type"),
    fileSize: z.number().positive("File size must be greater than 0").max(MAX_DOCUMENT_SIZE, "File size cannot exceed 50 MB"),
})