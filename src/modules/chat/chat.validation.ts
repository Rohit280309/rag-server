import { z } from "zod";

export const chatQuestionValidation = z.object({
    question: z.string().min(2, "Question should be minimum 2 chars")
})