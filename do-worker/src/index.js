/**
 * ImgBed file-storage Durable Object (standalone Worker project).
 *
 * Why a separate Worker: a Cloudflare Pages project cannot create or deploy
 * a Durable Object class inside itself (Cloudflare docs, Pages > Functions >
 * Bindings > Durable Objects). The class must live in a Worker, and the
 * ImgBed Pages project then binds to the namespace this Worker creates.
 *
 * Deploy:  npx wrangler deploy        (from this directory)
 * Health:  GET https://<this-worker>.workers.dev/  -> {"status":"ok",...}
 *
 * Storage: one DO instance (name "imgbed-files") holds every image in a
 * SQLite table: files(key TEXT PRIMARY KEY, data BLOB, mime TEXT,
 * size INTEGER, created INTEGER). Only file bytes live here; the file
 * metadata (name, size, channel, ...) stays in ImgBed's normal metadata
 * database (KV img_url or D1).
 *
 * Interface (called by functions/utils/storage/doAPI.js via stub.fetch()):
 *   PUT    /<key>  store bytes, Content-Type = file mime (max 20 MB)
 *   GET    /<key>  return bytes with Content-Type / Content-Length (404 if missing)
 *   DELETE /<key>  delete bytes, idempotent
 */

import { DurableObject } from "cloudflare:workers";

// DO 渠道单文件上限（v1）。与 functions/utils/storage/doAPI.js 里的
// DO_MAX_FILE_BYTES 保持一致，两处改动时请一起改。
const MAX_FILE_BYTES = 20 * 1024 * 1024;

function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json;charset=UTF-8" },
    });
}

export class ImgBedFiles extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        this.ctx = ctx;
        // 建表（幂等）。放在 blockConcurrencyWhile 里，保证第一个请求
        // 到来之前表已经建好；休眠唤醒后也不会重复建表。
        this.ctx.blockConcurrencyWhile(async () => {
            this.ctx.storage.sql.exec(
                `CREATE TABLE IF NOT EXISTS files (
                    key TEXT PRIMARY KEY,
                    data BLOB NOT NULL,
                    mime TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    created INTEGER NOT NULL
                )`
            );
        });
    }

    async fetch(request) {
        const url = new URL(request.url);
        // key 可能包含 /（文件夹），整段解码（调用方按段编码过）。
        const key = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
        if (!key) {
            return json({ error: "missing key" }, 400);
        }
        if (request.method === "PUT") return this.putFile(key, request);
        if (request.method === "GET") return this.getFile(key);
        if (request.method === "DELETE") return this.deleteFile(key);
        return json({ error: "method not allowed" }, 405);
    }

    async putFile(key, request) {
        const declaredSize = Number(request.headers.get("Content-Length") || 0);
        if (declaredSize > MAX_FILE_BYTES) {
            return json({ error: `file exceeds DO channel limit (${MAX_FILE_BYTES} bytes)` }, 413);
        }
        const mime = request.headers.get("Content-Type") || "application/octet-stream";
        const data = await request.arrayBuffer();
        if (data.byteLength > MAX_FILE_BYTES) {
            return json({ error: `file exceeds DO channel limit (${MAX_FILE_BYTES} bytes)` }, 413);
        }
        this.ctx.storage.sql.exec(
            "INSERT OR REPLACE INTO files (key, data, mime, size, created) VALUES (?, ?, ?, ?, ?)",
            key,
            data,
            mime,
            data.byteLength,
            Date.now()
        );
        return json({ ok: true, key, size: data.byteLength });
    }

    async getFile(key) {
        const rows = this.ctx.storage.sql
            .exec("SELECT data, mime, size FROM files WHERE key = ?", key)
            .toArray();
        if (rows.length === 0) {
            return json({ error: "not found" }, 404);
        }
        const row = rows[0];
        return new Response(row.data, {
            status: 200,
            headers: {
                "Content-Type": row.mime,
                "Content-Length": String(row.size),
            },
        });
    }

    async deleteFile(key) {
        const cursor = this.ctx.storage.sql.exec("DELETE FROM files WHERE key = ?", key);
        return json({ ok: true, key, deleted: cursor.rowsWritten > 0 });
    }
}

export default {
    async fetch(request) {
        // 健康检查：文件流量不走这里，走 DO 绑定（env.IMG_FILES）。
        const url = new URL(request.url);
        if (url.pathname === "/" || url.pathname === "/health") {
            return json({ status: "ok", service: "imgbed-files-do", channel: "DO" });
        }
        return json({ error: "not found" }, 404);
    },
};
