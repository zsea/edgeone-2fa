import { getStore } from "@edgeone/pages-blob";

const PREFIX = "user_";
const STORE_NAME = "2fa";
const PAGE_LIMIT = 256;

export async function onRequestGet(context) {
    return await exportUserKeysToBlob(context);
}

export async function onRequestPost(context) {
    return await exportUserKeysToBlob(context);
}

function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "content-type": "application/json",
            "x-edgeon-time": Date.now(),
        },
    });
}

async function isBlobFs() {
    let fs = await db.get("sys_fs", { type: "text" });
    return !!fs && fs.trim().toLowerCase() === "blob";
}

function shortMessage(error) {
    const message = error && error.message ? String(error.message) : String(error);
    return message.length > 300 ? `${message.slice(0, 300)}...` : message;
}

async function writeOne(store, key) {
    const value = await db.get(key, { type: "arrayBuffer" });
    if (value === null) {
        throw new Error(`KV key ${key} 不存在`);
    }

    const filename = `${key}.db`;
    await store.set(filename, value);
    return filename;
}

async function exportUserKeysToBlob(context) {
    try {
        if (await isBlobFs()) {
            return json({
                success: false,
                message: "当前 sys_fs=blob，不允许迁移",
                time: Date.now(),
            }, 409);
        }

        const store = getStore(STORE_NAME);
        const url = new URL(context.request.url);
        const key = url.searchParams.get("key");

        if (key) {
            if (!key.startsWith(PREFIX)) {
                return json({
                    success: false,
                    message: `key 必须以 ${PREFIX} 开头`,
                    time: Date.now(),
                }, 400);
            }

            const filename = await writeOne(store, key);
            return json({
                success: true,
                store: STORE_NAME,
                total: 1,
                files: [filename],
                time: Date.now(),
            });
        }

        const files = [];
        let cursor = null;

        while (true) {
            const options = {
                prefix: PREFIX,
                limit: PAGE_LIMIT,
            };
            if (cursor) {
                options.cursor = cursor;
            }

            const result = await db.list(options);
            for (const item of result.keys || []) {
                const filename = await writeOne(store, item.key);
                files.push(filename);
            }

            if (result.complete || !result.cursor) {
                break;
            }
            cursor = result.cursor;
        }

        return json({
            success: true,
            store: STORE_NAME,
            total: files.length,
            files,
            time: Date.now(),
        });
    } catch (error) {
        return json({
            success: false,
            message: shortMessage(error),
            time: Date.now(),
        }, 500);
    }
}
