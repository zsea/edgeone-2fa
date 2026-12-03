const PREFIX = "user_";
const PAGE_LIMIT = 256;

export async function onRequestGet() {
    try {
        if (await isBlobFs()) {
            return json({
                success: false,
                message: "当前 sys_fs=blob，不允许迁移",
                time: Date.now(),
            }, 409);
        }

        const keys = [];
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
                keys.push(item.key);
            }

            if (result.complete || !result.cursor) {
                break;
            }
            cursor = result.cursor;
        }

        return json({
            success: true,
            prefix: PREFIX,
            total: keys.length,
            keys,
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
