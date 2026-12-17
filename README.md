# CogniRAG Backend (`rag-server`)

The backend API and asynchronous document ingestion worker for **CogniRAG**, a Retrieval-Augmented Generation (RAG) system built with **Express 5**, **TypeScript (ESM)**, **Prisma**, **PostgreSQL + `pgvector`**, **Redis 8**, **AWS S3 / SQS**, **FlashRank**, **Tree-sitter**, and **Google Gemini**.

---

## Tech Stack

- **Runtime & Framework:** Node.js, Express `^5.2.1`, TypeScript `~6.0.2` (`NodeNext` ESM)
- **Database & Vector Store:** PostgreSQL 17 with `pgvector` (`pgvector/pgvector:pg17`), Prisma ORM `^6.19.3`
- **Caching:** Redis 8 (`redis:8-alpine` via `ioredis`) for Tier-1 exact query caching and Tier-2 RediSearch HNSW vector semantic caching
- **AI / Embeddings / Reranking:**
  - `@google/genai` (`gemini-embedding-001` at 768 dims for embeddings, `gemini-2.5-flash` for query rewriting & streaming answers)
  - `flashrank-js` (`mini` ONNX cross-encoder reranker)
- **Parsing & Code Chunking:** `pdf-parse`, `csv-parse`, `web-tree-sitter` + `tree-sitter-wasms`
- **Storage & Queue:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@aws-sdk/client-sqs` (works with AWS S3/SQS or local emulators such as Floci)
- **Auth & Security:** `jsonwebtoken`, `bcrypt`, `zod`, `cors`, `express-rate-limit`

---

## Setup Guide

### 1. Prerequisites

- **Node.js** (ESM compatible, e.g. `20+` / `22+`) and **npm**
- **Docker & Docker Compose** (for PostgreSQL with `pgvector` and Redis 8)
- **S3 + SQS** endpoint/bucket/queue (AWS or a local S3/SQS-compatible service configured to push S3 upload notifications to SQS)
- **Google Gemini API Key**

### 2. Start PostgreSQL (`pgvector`) and Redis 8

From `rag-server`:

```bash
docker compose up -d
```

`docker-compose.yml` provisions:
- **`postgres-db`** (`pgvector/pgvector:pg17`) on port `5432` (default DB `rag`, user `postgres`)
- **`redis-db`** (`redis:8-alpine` with AOF persistence) on port `6379`

> Note: Check the host volume paths in `docker-compose.yml` (`D:/DockerData/postgres` and `D:/DockerData/redis`) and adjust them if needed for your OS/machine.

### 3. Configure Environment Variables

Create `rag-server/.env` with the required settings:

```env
# Server
PORT=5000
NODE_ENV=development

# PostgreSQL (pgvector)
DATABASE_URL=postgresql://postgres:postgres123@localhost:5432/rag?schema=public

# JWT Authentication
JWT_ACCESS_SECRET=your_access_secret
JWT_REFRESH_SECRET=your_refresh_secret
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d

# Google Gemini
GEMINI_API_KEY=your_gemini_api_key

# S3 & SQS
S3_REGION=us-east-1
S3_ENDPOINT=http://localhost:4566
S3_BUCKET=your-bucket-name
S3_ACCESS_KEY=your_access_key
S3_SECRET_KEY=your_secret_key
SQS_DOCUMENT_INGESTION_URL=http://localhost:4566/000000000000/your-queue-name

# Redis 8 Semantic Cache
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=
SEMANTIC_CACHE_TTL_SECONDS=86400
SEMANTIC_CACHE_THRESHOLD=0.95

# FlashRank Cross-Encoder Reranker (optional)
RERANK_MODEL=mini
RERANK_DTYPE=q8
```

| Variable | Default | Description |
|---|---|---|
| `PORT` | `5000` | HTTP server port |
| `NODE_ENV` | — | Enables colorized dev logs when set to `development` |
| `DATABASE_URL` | *required* | PostgreSQL connection string |
| `JWT_ACCESS_SECRET` / `JWT_SECRET` | *required* | Secret used to sign/verify access JWTs |
| `JWT_REFRESH_SECRET` | *required* | Secret used to sign/verify refresh JWTs |
| `JWT_ACCESS_EXPIRES_IN` | `15m` | Access token lifetime |
| `JWT_REFRESH_EXPIRES_IN` | `7d` | Refresh token lifetime |
| `GEMINI_API_KEY` | *required* | Google Gemini API key |
| `S3_REGION` | `us-east-1` (`s3.ts`) | AWS/compatible region for S3 and SQS clients |
| `S3_ENDPOINT` | *required* | S3 & SQS endpoint URL |
| `S3_BUCKET` | *required* | S3 bucket storing uploaded user documents |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | *required* | Credentials for S3 and SQS clients |
| `SQS_DOCUMENT_INGESTION_URL` | *required* | SQS queue URL polled by the document worker |
| `REDIS_HOST` / `REDIS_PORT` | `127.0.0.1` / `6379` | Redis 8 host and port |
| `REDIS_PASSWORD` | — | Optional Redis password |
| `SEMANTIC_CACHE_TTL_SECONDS` | `86400` | TTL (seconds) for cached answers |
| `SEMANTIC_CACHE_THRESHOLD` | `0.95` | Minimum cosine similarity for Tier-2 semantic cache hits |
| `RERANK_MODEL` / `RERANK_DTYPE` | `mini` / `q8` | FlashRank ONNX model ID and quantization type (`q8`, `fp32`, `fp16`, `auto`) |

### 4. Install Dependencies & Initialize Database

```bash
npm install
npx prisma generate
npx prisma migrate deploy
```

### 5. Run the Server & Document Worker

`rag-server` runs as **two processes**: the HTTP API server and the SQS background ingestion worker.

**Development (watch mode, two terminals):**

```bash
# Terminal 1: Express API server
npm run dev

# Terminal 2: SQS document ingestion worker
npm run dev:worker
```

**Production:**

```bash
npm run build

# Terminal 1: API server
npm start

# Terminal 2: Document worker
npm run start:worker
```

On startup, `src/index.ts` warms up the FlashRank ONNX model (`warmUpReranker`) and initializes the Redis 8 HNSW vector index (`warmUpSemanticCache`) non-blockingly.

---

## Project Structure

```text
rag-server/
├── prisma/
│   ├── schema.prisma                    # User, Document, DocumentChunk, Chat, Message, ChatDocument models
│   └── migrations/                      # SQL migrations (including pgvector HNSW + GIN indexes)
├── src/
│   ├── config/                          # External client & logger singletons
│   │   ├── db.ts                        # PrismaClient configured with DATABASE_URL
│   │   ├── gemini.ts                    # GoogleGenAI client
│   │   ├── logger.ts                    # Console logger
│   │   ├── redis.ts                     # ioredis client + graceful connection degradation
│   │   ├── s3.ts                        # AWS S3Client (forcePathStyle: true)
│   │   └── sqs.ts                       # AWS SQSClient
│   ├── generated/
│   │   └── prisma/                      # Generated Prisma Client output
│   ├── middleware/
│   │   ├── auth.middleware.ts           # Bearer JWT verification & req.user attachment
│   │   ├── error.middleware.ts          # Global Express error handler
│   │   ├── rateLimit.middleware.ts      # apiLimiter (100/15m) and authLimiter (10/15m)
│   │   └── validate.middleware.ts       # Zod request validation middleware
│   ├── modules/
│   │   ├── auth/                        # Signup, login, refresh token & current user (/api/auth)
│   │   ├── chat/                        # Chat CRUD, doc attach/detach & RAG answers (/api/chat)
│   │   └── document/                    # Presigned upload URLs, list, status & soft-delete (/api/document)
│   ├── services/                        # Core RAG, ingestion, vector, cache & reranking services
│   │   ├── astParser.service.ts         # Tree-sitter WASM AST code chunker
│   │   ├── chunker.service.ts           # Boundary-aware recursive text stream chunker
│   │   ├── embedding.service.ts         # Gemini 768-dim embeddings with 429/503 backoff retries
│   │   ├── ingestion.service.ts         # Orchestrates parsing, chunking, batching & embedding
│   │   ├── parser.service.ts            # Streaming parsers for PDF, CSV, TXT, MD, SQL & code
│   │   ├── rerank.service.ts            # FlashRank cross-encoder reranking with RRF fallback
│   │   ├── semanticCache.service.ts     # Redis 8 exact-match & RediSearch HNSW semantic cache
│   │   └── vector.service.ts            # Bulk pgvector updates & hybrid Dense + BM25 RRF search
│   ├── types/
│   │   └── express.d.ts                 # Express Request augmentation (req.user)
│   ├── utils/
│   │   ├── apiError.ts                  # Typed operational error class
│   │   ├── apiResponse.ts               # Standard JSON response wrapper
│   │   ├── asyncHandler.ts              # Async Express route error wrapper
│   │   ├── commonUtils.ts               # Shared constants (e.g. MAX_DOCUMENT_SIZE = 50 MB)
│   │   ├── jwt.ts                       # Access & refresh JWT sign/verify helpers
│   │   └── password.ts                  # bcrypt hashing & verification
│   ├── workers/
│   │   └── document.worker.ts           # Long-polling SQS worker triggering S3 -> ingestDocument()
│   ├── app.ts                           # Express app setup, CORS, JSON parser, rate limiter & routes
│   └── index.ts                         # Server entrypoint + reranker & semantic cache warmup
├── docker-compose.yml                   # Local PostgreSQL (pgvector:pg17) & Redis 8 stack
├── package.json                         # Dependencies & npm scripts
└── tsconfig.json                        # Strict TypeScript NodeNext configuration
```

---

## Core Pipelines

### 1. Asynchronous Document Ingestion
1. Authenticated client requests `POST /api/document/upload-documents` with `fileName`, `mimeType`, and `fileSize` (max **50 MB**).
2. `document.service.ts` creates a `PENDING` `Document` record (`s3Key = <tenantId>/<documentId>/<fileName>`) and returns a presigned S3 `PUT` URL (expires in **900s**).
3. Client uploads directly to S3. S3 emits an object-created event to the SQS queue.
4. `src/workers/document.worker.ts` polls SQS (`WaitTimeSeconds: 20`, `VisibilityTimeout: 300`), marks the document `PROCESSING`, streams the file from S3, and runs `ingestDocument()`:
   - **Code & Prisma files** (`isAstSupported`): parsed via `web-tree-sitter` WASM grammars (`maxChunkChars: 1200`, `overlapChars: 200`).
   - **Documents** (PDF, CSV, Markdown, TXT, SQL, etc.): streamed via `parser.service.ts` and split by `chunker.service.ts` (`chunkSize: 1000`, `overlap: 200`).
5. `embedding.service.ts` embeds chunks in batches of 20 using `gemini-embedding-001` (`outputDimensionality: 768`, `taskType: "RETRIEVAL_DOCUMENT"`), saves vectors in bulk to PostgreSQL (`DocumentChunk`), invalidates affected Redis semantic cache entries, and sets the document status to `READY`.

### 2. Hybrid Retrieval, Reranking & Streaming Generation
1. `chat.service.ts` rewrites follow-up questions into standalone search queries using conversation history (`rewriteFollowUpQuery` via `gemini-2.5-flash`).
2. `retrieveRerankedContext` checks **Tier-1 Exact Cache** (`rag:exact:*` in Redis) and **Tier-2 Semantic Cache** (`idx:rag_semantic_cache` HNSW cosine search using `RETRIEVAL_QUERY` embedding, default threshold `0.95`).
3. On cache miss, `searchHybridChunks` (`vector.service.ts`) executes a tenant-isolated PostgreSQL query combining:
   - **Dense vector search** (`pgvector` `<=>` cosine distance)
   - **Full-text BM25 search** (`to_tsvector` + `websearch_to_tsquery`)
   - **Reciprocal Rank Fusion (RRF)** (`rrfK = 60`) over the top 20 candidates (`READY`, non-deleted documents, optionally scoped to chat-attached `documentIds`).
4. `rerankChunks` (`rerank.service.ts`) scores the candidates with FlashRank's ONNX cross-encoder and selects the top 5 chunks (falling back gracefully to RRF order on error).
5. `gemini-2.5-flash` generates the grounded response (streamed via SSE on `/api/chat/answer-stream`), stores the result in Redis cache, and persists user & assistant `Message` rows.

---

## API Endpoints

All routes except `/`, `/api/auth/signup`, `/api/auth/login`, and `/api/auth/refresh` require `Authorization: Bearer <accessToken>`. Global `apiLimiter` allows 100 requests / 15 min; `authLimiter` allows 10 requests / 15 min on auth, upload, and answer endpoints.

| Method | Path | Rate Limiter | Description |
|---|---|---|---|
| `GET` | `/` | `apiLimiter` | Health check (`API running 🚀`) |
| `POST` | `/api/auth/signup` | `authLimiter` | Register user & return tokens |
| `POST` | `/api/auth/login` | `authLimiter` | Authenticate user & return tokens |
| `POST` | `/api/auth/refresh` | `authLimiter` | Exchange refresh token for new tokens |
| `GET` | `/api/auth/me` | `apiLimiter` | Get authenticated user profile |
| `POST` | `/api/document/upload-documents` | `authLimiter` | Create document record & get presigned S3 PUT URL |
| `GET` | `/api/document` | `apiLimiter` | List tenant documents with chunk count & status |
| `GET` | `/api/document/:id/status` | `apiLimiter` | Poll single document processing/embedding status |
| `DELETE` | `/api/document/:id` | `apiLimiter` | Soft-delete document, remove chunks/relations & S3 object |
| `GET` | `/api/chat` | `apiLimiter` | List user chats |
| `POST` | `/api/chat` | `apiLimiter` | Create a new chat (optionally attach `documentId`) |
| `GET` | `/api/chat/:id` | `apiLimiter` | Get chat details, messages & attached documents |
| `DELETE` | `/api/chat/:id` | `apiLimiter` | Delete a chat |
| `POST` | `/api/chat/:id/documents` | `apiLimiter` | Attach a document to a chat |
| `DELETE` | `/api/chat/:id/documents/:documentId` | `apiLimiter` | Detach a document from a chat |
| `POST` | `/api/chat/answer` | `authLimiter` | Generate a non-streaming RAG answer |
| `POST` | `/api/chat/answer-stream` | `authLimiter` | Stream RAG answer tokens via Server-Sent Events (SSE) |

---

## Available Scripts

| Script | Command | Description |
|---|---|---|
| `dev` | `npm run dev` | Run Express API with `nodemon` + `tsx` |
| `dev:worker` | `npm run dev:worker` | Run SQS document worker in watch mode (`tsx watch`) |
| `worker` | `npm run worker` | Run SQS document worker once (`tsx`) |
| `build` | `npm run build` | Compile TypeScript (`tsc`) into `dist/` |
| `start` | `npm start` | Start compiled API server (`node dist/index.js`) |
| `start:worker` | `npm run start:worker` | Start compiled worker (`node dist/workers/document.worker.js`) |
