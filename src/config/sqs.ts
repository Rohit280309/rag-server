import "dotenv/config"
import { SQSClient } from "@aws-sdk/client-sqs";

export const sqsClient = new SQSClient({
    region: process.env.S3_REGION!,
    endpoint: process.env.S3_ENDPOINT!,
    credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY!,
        secretAccessKey: process.env.S3_SECRET_KEY!,
    },
})