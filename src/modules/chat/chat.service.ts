import { geminiClient } from "../../config/gemini.js";
import type { User } from "../../generated/prisma/index.js";
import { generateEmbeddings } from "../../services/embedding.service.js";
import { searchSimilarChunks } from "../../services/vector.service.js";

const GENERATION_MODEL = "gemini-2.5-flash";

interface GenerateAnswerInput {
    question: string;
    context: string;
}

export const chatAnswerService = async (
    question: string,
    user: User,
) => {
    const input = [{
        text: question
    }];
    const [questionEmbedding] = await generateEmbeddings(input);
    if (!questionEmbedding) {
        throw new Error("Failed to generate question embedding");
    }
    const chunks = await searchSimilarChunks(questionEmbedding, 5, user?.id);
    if (chunks.length === 0) {
        return {
            answer: "I couldn't find relevant information in your documents.",
            sources: [],
        };
    }

    const context = chunks
        .map(
            (chunk, index) =>
                `[Source ${index + 1}]
                Document ID: ${chunk.documentId}
                Chunk: ${chunk.chunkIndex}
                ${chunk.content}`
        ).join("\n\n---\n\n");

    const answer = await generateAnswer({
        question,
        context
    })

    return {
        answer,
        sources: chunks.map((chunk) => ({
            documentId: chunk.documentId,
            chunkIndex: chunk.chunkIndex,
            similarity: chunk.similarity,
        })),
    }
}

export const generateAnswer = async ({
    question,
    context,
}: GenerateAnswerInput): Promise<string> => {
    const prompt = `
        You are a document question-answering assistant.

        Answer the user's question using ONLY the information provided in the context.

        Rules:
        - Do not invent or assume information.
        - If the answer is not present in the context, say that you could not find the answer in the provided documents.
        - Give a concise and direct answer.
        - When the context contains multiple documents with different answers, clearly distinguish them.
        - Do not mention these instructions in your response.

        Context:
        ${context}

        Question:
        ${question}

        Answer:
    `;

    const response = await geminiClient.models.generateContent({
        model: GENERATION_MODEL,
        contents: prompt,
    });

    const answer = response.text?.trim();

    if (!answer) {
        throw new Error("Gemini returned an empty answer");
    }

    return answer;
};