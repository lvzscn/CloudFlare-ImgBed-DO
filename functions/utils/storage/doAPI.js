/**
 * Durable Object (SQLite) file storage adapter — DO 渠道
 *
 * The file bytes for the DO channel live in a single SQLite-backed Durable
 * Object (class ImgBedFiles, see do-worker/). Only the bytes live there;
 * the file metadata (name, size, channel, ...) stays in the project's
 * normal metadata database (KV img_url or D1), exactly like the other
 * channels. One DO instance holds all images, addressed by a fixed name.
 *
 * Interface (fetch-based, same style as the other storage adapters):
 *   PUT    /<key>  store bytes (Content-Type = file mime)
 *   GET    /<key>  return bytes (404 when the key does not exist)
 *   DELETE /<key>  delete bytes (idempotent)
 *
 * The DO binding is called IMG_FILES and must be added to the Pages
 * project (or Worker) that runs these Functions. When the binding is
 * missing, fromEnv() returns null and callers fail with a clear message
 * instead of crashing.
 */

// DO 渠道单文件上限（v1）。与前端分块上传阈值（20MB）一致：超过这个大小的
// 文件前端会走分块上传，而 DO 渠道不支持分块，初始化时会被拒绝。
// do-worker/src/index.js 里有同样的上限，两处改动时请保持一致。
export const DO_MAX_FILE_BYTES = 20 * 1024 * 1024;

// 单个 DO 实例的名字：所有图片共用这一个对象（单写者，强一致）。
export const DO_INSTANCE_NAME = 'imgbed-files';

// 文件 ID 可能包含 /（文件夹），按段编码，DO 侧再整体解码。
function encodeKey(key) {
    return String(key).split('/').map((part) => encodeURIComponent(part)).join('/');
}

export class DurableObjectFilesAPI {
    constructor(binding) {
        this.binding = binding;
    }

    // binding 未配置时返回 null（调用方据此返回明确的报错，而不是抛 TypeError）
    static fromEnv(env) {
        if (!env || !env.IMG_FILES) return null;
        return new DurableObjectFilesAPI(env.IMG_FILES);
    }

    stub() {
        return this.binding.getByName(DO_INSTANCE_NAME);
    }

    // 存入文件本体。body 可以是 File/Blob/ArrayBuffer（直接透传，不在函数里缓冲）。
    async putFile(key, body, contentType) {
        const res = await this.stub().fetch(`https://do/${encodeKey(key)}`, {
            method: 'PUT',
            headers: { 'Content-Type': contentType || 'application/octet-stream' },
            body,
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`DO put failed (${res.status})${text ? `: ${text}` : ''}`);
        }
        return res.json().catch(() => ({}));
    }

    // 取回文件本体：返回 DO 的 Response（body 即文件字节流）；key 不存在时返回 null。
    async getFile(key) {
        const res = await this.stub().fetch(`https://do/${encodeKey(key)}`, {
            method: 'GET',
        });
        if (res.status === 404) return null;
        if (!res.ok) {
            throw new Error(`DO get failed (${res.status})`);
        }
        return res;
    }

    // 删除文件本体：key 本来就不存在也算成功（幂等，与 R2 的行为一致）。
    async deleteFile(key) {
        const res = await this.stub().fetch(`https://do/${encodeKey(key)}`, {
            method: 'DELETE',
        });
        if (res.status === 404) return { deleted: false };
        if (!res.ok) {
            throw new Error(`DO delete failed (${res.status})`);
        }
        return res.json().catch(() => ({ deleted: true }));
    }
}
