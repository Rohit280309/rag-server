import { Redis } from "ioredis";
import { logger } from "./logger.js";

const REDIS_HOST = process.env.REDIS_HOST || "127.0.0.1";
const REDIS_PORT = Number(process.env.REDIS_PORT || 6379);
const REDIS_PASSWORD = process.env.REDIS_PASSWORD;

export const redis = new Redis({
    host: REDIS_HOST,
    port: REDIS_PORT,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    retryStrategy: (times) => {
        if (times > 5) {
            return Math.min(times * 2000, 15000);
        }
        return Math.min(times * 500, 3000);
    },
    ...(REDIS_PASSWORD && REDIS_PASSWORD.trim().length > 0
        ? { password: REDIS_PASSWORD }
        : {}),
});

let hasLoggedReady = false;
let lastErrorLoggedAt = 0;

redis.on("ready", () => {
    if (!hasLoggedReady) {
        logger.info(`Redis connected (${REDIS_HOST}:${REDIS_PORT})`);
        hasLoggedReady = true;
    }
});

redis.on("error", (err) => {
    hasLoggedReady = false;
    const now = Date.now();
    if (now - lastErrorLoggedAt > 15000) {
        logger.warn(`Redis connection issue (cache degraded gracefully): ${err.message}`);
        lastErrorLoggedAt = now;
    }
});

export const isRedisReady = (): boolean => redis.status === "ready";
