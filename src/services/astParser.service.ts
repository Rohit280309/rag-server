import Parser from "web-tree-sitter";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { logger } from "../config/logger.js";

const require = createRequire(import.meta.url);
const wasmsDir = path.join(
    path.dirname(require.resolve("tree-sitter-wasms/package.json")),
    "out"
);

export interface CodeChunk {
    content: string;
    nodeType: string;
    identifier?: string | undefined;
    startLine: number;
    endLine: number;
}

export interface AstChunkerOptions {
    maxChunkChars?: number;
    overlapChars?: number;
}

const DEFAULT_MAX_CHUNK_CHARS = 1200;
const DEFAULT_OVERLAP_CHARS = 200;

export const EXTENSION_TO_WASM: Record<string, string> = {
    ".ts": "tree-sitter-typescript.wasm",
    ".tsx": "tree-sitter-tsx.wasm",
    ".js": "tree-sitter-javascript.wasm",
    ".jsx": "tree-sitter-javascript.wasm",
    ".mjs": "tree-sitter-javascript.wasm",
    ".cjs": "tree-sitter-javascript.wasm",
    ".py": "tree-sitter-python.wasm",
    ".go": "tree-sitter-go.wasm",
    ".java": "tree-sitter-java.wasm",
    ".rs": "tree-sitter-rust.wasm",
    ".c": "tree-sitter-c.wasm",
    ".h": "tree-sitter-c.wasm",
    ".cpp": "tree-sitter-cpp.wasm",
    ".hpp": "tree-sitter-cpp.wasm",
    ".cc": "tree-sitter-cpp.wasm",
    ".cxx": "tree-sitter-cpp.wasm",
    ".cs": "tree-sitter-c_sharp.wasm",
    ".rb": "tree-sitter-ruby.wasm",
    ".php": "tree-sitter-php.wasm",
    ".swift": "tree-sitter-swift.wasm",
    ".kt": "tree-sitter-kotlin.wasm",
    ".kts": "tree-sitter-kotlin.wasm",
    ".sh": "tree-sitter-bash.wasm",
    ".bash": "tree-sitter-bash.wasm",
    ".sol": "tree-sitter-solidity.wasm",
    ".lua": "tree-sitter-lua.wasm",
    ".dart": "tree-sitter-dart.wasm",
    ".zig": "tree-sitter-zig.wasm",
    ".scala": "tree-sitter-scala.wasm",
    ".html": "tree-sitter-html.wasm",
    ".htm": "tree-sitter-html.wasm",
    ".css": "tree-sitter-css.wasm",
    ".vue": "tree-sitter-vue.wasm",
    ".json": "tree-sitter-json.wasm",
    ".yaml": "tree-sitter-yaml.wasm",
    ".yml": "tree-sitter-yaml.wasm",
    ".toml": "tree-sitter-toml.wasm",
};

let isWasmInitialized = false;
const loadedLanguageCache = new Map<string, any>();

export function isAstSupported(fileName: string): boolean {
    const ext = path.extname(fileName).toLowerCase();
    return ext === ".prisma" || Boolean(EXTENSION_TO_WASM[ext]);
}

export function getSupportedCodeExtensions(): string[] {
    return [".prisma", ...Object.keys(EXTENSION_TO_WASM)];
}

async function getParserForExtension(extension: string): Promise<Parser | null> {
    const wasmFile = EXTENSION_TO_WASM[extension];
    if (!wasmFile) {
        return null;
    }

    try {
        if (!isWasmInitialized) {
            await Parser.init();
            isWasmInitialized = true;
        }

        let lang = loadedLanguageCache.get(wasmFile);
        if (!lang) {
            const wasmPath = path.join(wasmsDir, wasmFile);
            if (!fs.existsSync(wasmPath)) {
                logger.warn(`Tree-sitter WASM file not found: ${wasmPath}`);
                return null;
            }
            lang = await Parser.Language.load(wasmPath);
            loadedLanguageCache.set(wasmFile, lang);
        }

        const parser = new Parser();
        parser.setLanguage(lang);
        return parser;
    } catch (err) {
        logger.error(`Failed to initialize Tree-sitter parser for ${extension}:`, err);
        return null;
    }
}

function getNodeIdentifier(node: any): string | undefined {
    // 1. Direct name field
    const nameNode = node.childForFieldName?.("name");
    if (nameNode?.text) {
        return nameNode.text;
    }

    // 2. Look for identifier in direct named children
    for (const child of node.namedChildren || []) {
        if (
            child.type === "identifier" ||
            child.type === "type_identifier" ||
            child.type === "name"
        ) {
            return child.text;
        }
    }

    return undefined;
}

function unwrapDeclaration(node: any): { unwrapped: any; isExported: boolean } {
    let current = node;
    let isExported = false;

    if (current.type === "export_statement") {
        isExported = true;
        const decl = current.childForFieldName?.("declaration");
        if (decl) {
            current = decl;
        } else if (current.namedChildren?.length > 0) {
            current = current.namedChildren[0];
        }
    } else if (current.type === "decorated_definition") {
        // Python decorated function or class (@decorator def foo():)
        const def = current.childForFieldName?.("definition");
        if (def) {
            return { unwrapped: current, isExported: false }; // Keep decorator with function
        }
    }

    return { unwrapped: current, isExported };
}

function isFunctionOrMethod(type: string): boolean {
    return (
        type.includes("function") ||
        type.includes("method") ||
        type === "arrow_function" ||
        type === "function_item" ||
        type === "constructor_declaration"
    );
}

function isClassOrContainer(type: string): boolean {
    return (
        type.includes("class") ||
        type.includes("struct") ||
        type.includes("impl_item") ||
        type === "trait_item"
    );
}

function isTypeDefinition(type: string): boolean {
    return (
        type.includes("interface") ||
        type.includes("type_alias") ||
        type.includes("type_declaration") ||
        type.includes("enum")
    );
}

function splitOversizedContent(
    content: string,
    prefixHeader: string,
    maxChars: number,
    overlapChars: number
): string[] {
    if (content.length <= maxChars) {
        return [content];
    }

    const chunks: string[] = [];
    let start = 0;
    let part = 1;

    while (start < content.length) {
        const end = Math.min(start + maxChars, content.length);
        const slice = content.slice(start, end);
        chunks.push(`${prefixHeader} (Part ${part})\n${slice}`);
        part++;
        start += maxChars - overlapChars;
        if (start >= content.length) break;
    }

    return chunks;
}

export function chunkPrismaSchema(
    code: string,
    fileName: string,
    options?: AstChunkerOptions
): CodeChunk[] {
    const maxChars = options?.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
    const overlapChars = options?.overlapChars ?? DEFAULT_OVERLAP_CHARS;
    const chunks: CodeChunk[] = [];

    // Match top-level Prisma blocks: model User { ... }, enum Role { ... }, datasource db { ... }, generator client { ... }
    const blockRegex = /(?:^|\n)\s*((?:model|enum|datasource|generator|type)\s+([a-zA-Z0-9_]+)\s*\{[\s\S]*?\n\s*\})/g;

    let match: RegExpExecArray | null;

    while ((match = blockRegex.exec(code)) !== null) {
        const rawBlock = match[1];
        if (!rawBlock) continue;
        const fullBlock = rawBlock.trim();
        const firstLine = fullBlock.split("\n")[0] || "";
        const firstWord = firstLine.trim().split(/\s+/)[0];
        const blockType = (firstWord || "block").toLowerCase();
        const identifier = match[2] || "anonymous";

        const beforeMatch = code.slice(0, match.index);
        const startLine = beforeMatch.split("\n").length;
        const endLine = startLine + fullBlock.split("\n").length - 1;

        const header = `// File: ${fileName}\n// Prisma ${blockType.toUpperCase()}: ${identifier}`;
        const content = `${header}\n${fullBlock}`;

        const subChunks = splitOversizedContent(content, header, maxChars, overlapChars);
        for (const sub of subChunks) {
            chunks.push({
                content: sub,
                nodeType: `prisma_${blockType}`,
                identifier,
                startLine,
                endLine,
            });
        }
    }

    if (chunks.length === 0 && code.trim().length > 0) {
        return fallbackChunkCode(code, fileName, maxChars, overlapChars);
    }

    return chunks;
}

export async function chunkCodeAST(
    code: string,
    fileName: string,
    options?: AstChunkerOptions
): Promise<CodeChunk[]> {
    const maxChars = options?.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
    const overlapChars = options?.overlapChars ?? DEFAULT_OVERLAP_CHARS;
    const ext = path.extname(fileName).toLowerCase();

    if (ext === ".prisma") {
        return chunkPrismaSchema(code, fileName, options);
    }

    const parser = await getParserForExtension(ext);
    if (!parser) {
        logger.warn(`No Tree-sitter parser available for ${fileName}, using fallback chunker`);
        return fallbackChunkCode(code, fileName, maxChars, overlapChars);
    }

    let tree: any;
    try {
        tree = parser.parse(code);
    } catch (err) {
        logger.warn(`Tree-sitter parse error for ${fileName}: ${err}`);
        return fallbackChunkCode(code, fileName, maxChars, overlapChars);
    }

    const root = tree.rootNode;
    if (!root || root.hasError && root.children.length === 0) {
        return fallbackChunkCode(code, fileName, maxChars, overlapChars);
    }

    const chunks: CodeChunk[] = [];
    let pendingSmallGroup: { text: string; startLine: number; endLine: number }[] = [];

    const flushSmallGroup = () => {
        if (pendingSmallGroup.length === 0) return;

        const first = pendingSmallGroup[0];
        const last = pendingSmallGroup[pendingSmallGroup.length - 1];
        if (!first || !last) return;

        const combinedText = pendingSmallGroup.map((item) => item.text).join("\n");
        const startLine = first.startLine;
        const endLine = last.endLine;

        const subChunks = splitOversizedContent(
            `// File: ${fileName} (Top-level declarations)\n${combinedText}`,
            `// File: ${fileName} (Top-level declarations)`,
            maxChars,
            overlapChars
        );

        for (const sub of subChunks) {
            chunks.push({
                content: sub,
                nodeType: "top_level_declarations",
                startLine,
                endLine,
            });
        }

        pendingSmallGroup = [];
    };

    for (const child of root.children) {
        const { unwrapped, isExported } = unwrapDeclaration(child);
        const nodeType = unwrapped.type;
        const nodeText = child.text.trim();

        if (!nodeText) continue;

        const startLine = child.startPosition.row + 1;
        const endLine = child.endPosition.row + 1;
        const identifier = getNodeIdentifier(unwrapped);

        // 1. Functions & Methods
        if (isFunctionOrMethod(nodeType) || nodeType === "decorated_definition") {
            flushSmallGroup();
            const header = `// File: ${fileName}\n// Function: ${identifier || "anonymous"}`;
            const fullContent = `${header}\n${nodeText}`;

            const subChunks = splitOversizedContent(fullContent, header, maxChars, overlapChars);
            for (const sub of subChunks) {
                chunks.push({
                    content: sub,
                    nodeType: isExported ? `exported_${nodeType}` : nodeType,
                    identifier,
                    startLine,
                    endLine,
                });
            }
            continue;
        }

        // 2. Interfaces, Enums & Type Definitions
        if (isTypeDefinition(nodeType)) {
            flushSmallGroup();
            const header = `// File: ${fileName}\n// Type: ${identifier || "TypeDefinition"}`;
            const fullContent = `${header}\n${nodeText}`;

            const subChunks = splitOversizedContent(fullContent, header, maxChars, overlapChars);
            for (const sub of subChunks) {
                chunks.push({
                    content: sub,
                    nodeType: isExported ? `exported_${nodeType}` : nodeType,
                    identifier,
                    startLine,
                    endLine,
                });
            }
            continue;
        }

        // 3. Classes / Structs / Impl blocks
        if (isClassOrContainer(nodeType)) {
            flushSmallGroup();
            const className = identifier || "AnonymousContainer";

            // If class fits within maxChars, keep intact
            if (nodeText.length <= maxChars) {
                chunks.push({
                    content: `// File: ${fileName}\n// Class: ${className}\n${nodeText}`,
                    nodeType: isExported ? `exported_${nodeType}` : nodeType,
                    identifier: className,
                    startLine,
                    endLine,
                });
                continue;
            }

            // Otherwise, chunk each method/member of the class
            const bodyNode =
                unwrapped.childForFieldName?.("body") ||
                unwrapped.namedChildren?.find((c: any) =>
                    c.type.includes("body") || c.type.includes("declaration_list")
                );

            if (bodyNode && bodyNode.children?.length > 0) {
                let classHeaderParts: string[] = [];

                for (const member of bodyNode.children) {
                    const memberText = member.text.trim();
                    if (!memberText) continue;

                    const memberType = member.type;
                    const memberId = getNodeIdentifier(member);

                    if (isFunctionOrMethod(memberType)) {
                        const methodHeader = `// File: ${fileName}\n// Class: ${className} -> Method: ${memberId || "method"}`;
                        const subChunks = splitOversizedContent(
                            `${methodHeader}\n${memberText}`,
                            methodHeader,
                            maxChars,
                            overlapChars
                        );

                        for (const sub of subChunks) {
                            chunks.push({
                                content: sub,
                                nodeType: `class_method`,
                                identifier: `${className}.${memberId || "method"}`,
                                startLine: member.startPosition.row + 1,
                                endLine: member.endPosition.row + 1,
                            });
                        }
                    } else {
                        classHeaderParts.push(memberText);
                    }
                }

                // If class had properties or non-method declarations, create a class definition chunk
                if (classHeaderParts.length > 0) {
                    const propsContent = `// File: ${fileName}\n// Class: ${className} (Properties & Signatures)\n${classHeaderParts.join("\n")}`;
                    chunks.push({
                        content: propsContent,
                        nodeType: "class_signatures",
                        identifier: className,
                        startLine,
                        endLine,
                    });
                }
            } else {
                // Fallback for container without explicit body node
                const subChunks = splitOversizedContent(
                    `// File: ${fileName}\n// Class: ${className}\n${nodeText}`,
                    `// File: ${fileName}\n// Class: ${className}`,
                    maxChars,
                    overlapChars
                );
                for (const sub of subChunks) {
                    chunks.push({
                        content: sub,
                        nodeType,
                        identifier: className,
                        startLine,
                        endLine,
                    });
                }
            }
            continue;
        }

        // 4. Group smaller consecutive top-level statements (imports, variables, constants)
        pendingSmallGroup.push({
            text: nodeText,
            startLine,
            endLine,
        });

        // Flush if the accumulated small group exceeds maxChars
        const currentAccumulatedLen = pendingSmallGroup.reduce((sum, item) => sum + item.text.length, 0);
        if (currentAccumulatedLen >= maxChars) {
            flushSmallGroup();
        }
    }

    // Flush any remaining top-level small statements
    flushSmallGroup();

    // In case no chunks were formed (e.g. empty file or only whitespace)
    if (chunks.length === 0 && code.trim().length > 0) {
        return fallbackChunkCode(code, fileName, maxChars, overlapChars);
    }

    return chunks;
}

function fallbackChunkCode(
    code: string,
    fileName: string,
    maxChars: number,
    overlapChars: number
): CodeChunk[] {
    const lines = code.split("\n");
    const chunks: CodeChunk[] = [];
    let start = 0;
    let index = 0;

    while (start < code.length) {
        const end = Math.min(start + maxChars, code.length);
        const slice = code.slice(start, end);

        chunks.push({
            content: `// File: ${fileName} (Chunk ${index + 1})\n${slice}`,
            nodeType: "fallback_window",
            startLine: 1,
            endLine: lines.length,
        });

        index++;
        start += maxChars - overlapChars;
        if (start >= code.length) break;
    }

    return chunks;
}
