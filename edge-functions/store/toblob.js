import { getStore } from "@edgeone/pages-blob";

const PREFIX = "user_";
const STORE_NAME = "2fa";
const PAGE_LIMIT = 256;

export async function onRequestGet(context) {
    return await exportUserKeysToBlob();
}

export async function onRequestPost(context) {
    return await exportUserKeysToBlob();
}

async function exportUserKeysToBlob() {
    try {
        const store = getStore(STORE_NAME);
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
                const key = item.key;
                const value = await db.get(key, { type: "arrayBuffer" });
                if (value === null) {
                    continue;
                }

                const filename = `${key}.db`;
                await store.set(filename, value);
                files.push(filename);
            }

            if (result.complete || !result.cursor) {
                break;
            }
            cursor = result.cursor;
        }

        return new Response(JSON.stringify({
            success: true,
            store: STORE_NAME,
            total: files.length,
            files: files,
            time: Date.now(),
        }), {
            headers: {
                "content-type": "application/json",
                "x-edgeon-time": Date.now(),
            },
        });
    } catch (error) {
        return new Response(JSON.stringify({
            success: false,
            message: error && error.message ? error.message : "导出失败",
            time: Date.now(),
        }), {
            status: 500,
            headers: {
                "content-type": "application/json",
                "x-edgeon-time": Date.now(),
            },
        });
    }
}
