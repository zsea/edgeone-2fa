import { getStore } from "@edgeone/pages-blob";

const CONTENT_VERSION = 0;
const BLOB_STORE_NAME = "2fa";

function responseWithCode(body, responseCode, status = 200, headers = {}) {
    let allHeaders = { 'x-response-code': responseCode };
    for (let name in headers) {
        allHeaders[name] = headers[name];
    }
    return new Response(body, { status, headers: allHeaders });
}

function getNumber(buffer) {
    let num = 0;
    for (let i = 0; i < buffer.byteLength; i++) {
        let byte = buffer[i];
        num |= byte << ((4 - i - 1) * 8);
    }
    return num;
}
function uint8ArrayToHex(uint8Array) {
    return Array.prototype.map.call(uint8Array, x => ('0' + x.toString(16)).slice(-2)).join('');
}

async function hmac({ secretKey, message, hash }) {
    const encoder = new TextEncoder();
    const secretKeyBytes = encoder.encode(secretKey);
    const messageBytes = encoder.encode(message);

    const key = await crypto.subtle.importKey('raw', secretKeyBytes, { name: 'HMAC', hash }, false, ['sign']);

    const signature = await crypto.subtle.sign('HMAC', key, messageBytes);
    const signatureArray = new Uint8Array(signature);
    return uint8ArrayToHex(signatureArray);
}

async function isBlobFs() {
    let fs = await db.get("sys_fs", { type: "text" });
    return !!fs && fs.trim().toLowerCase() === "blob";
}

async function readUserValue(key) {
    if (await isBlobFs()) {
        const store = getStore(BLOB_STORE_NAME);
        return await store.get(`${key}.db`, { type: "arrayBuffer" });
    }
    return await db.get(key, { type: "arrayBuffer" });
}

async function writeUserValue(key, value) {
    if (await isBlobFs()) {
        const store = getStore(BLOB_STORE_NAME);
        await store.set(`${key}.db`, value);
        return;
    }
    await db.put(key, value);
}

async function deleteUserValue(key) {
    if (await isBlobFs()) {
        const store = getStore(BLOB_STORE_NAME);
        await store.delete(`${key}.db`);
        return;
    }
    await db.delete(key);
}

export async function onRequestGet(context) {
    let openid = context.params.openid;
    if (!openid || !openid.length) {
        return new Response("Not Found", { status: 404 });
    }
    let key = `user_${openid}`;
    let value = await readUserValue(key);
    if (!value || !value.byteLength) {
        return new Response("Not Found", { status: 404 });
    }
    return new Response(value, {
        headers: {
            'content-type': 'text/plain',
            'x-openid': openid,
        }
    });
}

export async function onRequestPut(context) {
    let appid = await db.get(`sys_appid`, { type: "text" })
        , secret = await db.get(`sys_secret`, { type: "text" })
        ;

    if (!appid || !secret || !appid.length || !secret.length) {
        return responseWithCode(
            JSON.stringify({ success: false, message: "未配置appid或secret", time: Date.now() }),
            "APPID_OR_SECRET_NOT_CONFIGURED",
            200,
            { 'content-type': 'application/json', 'x-edgeon-time': Date.now() }
        );
    }


    const request = context.request;
    const headers = request.headers;

    let openid = context.params.openid;
    if (!openid || !openid.length) {
        return responseWithCode("Not Found", "OPENID_REQUIRED", 404);
    }

    let value = await request.arrayBuffer();
    //console.log('debug body', value, value.byteLength);
    if (value.byteLength < 4) {
        return responseWithCode("Bad Request", "BODY_TOO_SHORT", 400);
    }

    const protocol = headers.get("x-protocol");
    const isSessionKeyV1 = protocol === "session-key-v1";

    let key = `sys_token`;
    let token = await db.get(key, { type: "json" });
    if (!token || token.appid !== appid || token.expire_time < Date.now() || !token.access_token) {
        return responseWithCode("Service Error", "SYS_TOKEN_INVALID", 500);
    }
    let access_token = token.access_token;
    let sk = headers.get("x-session-key");
    if (!sk) {
        return responseWithCode("Bad Request", "SESSION_KEY_REQUIRED", 400);
    }

    const url = `https://api.weixin.qq.com/wxa/business/getuserencryptkey?access_token=${access_token}&openid=${openid}&signature=${sk}&sig_method=hmac_sha256`;
    let response = await fetch(url);
    if (response.status !== 200) {
        return responseWithCode(
            JSON.stringify({ status: 1, message: "获取密钥失败", time: Date.now() }),
            "GET_ENCRYPT_KEY_HTTP_ERROR",
            200,
            { 'content-type': 'application/json', 'x-edgeon-time': Date.now() }
        );
    }
    let pk = await response.json();
    if (!pk || pk.errcode) {
        let errcode = pk && pk.errcode !== undefined ? pk.errcode : "NO_RESPONSE";
        let errmsg = pk && pk.errmsg ? pk.errmsg : "";
        console.error("getuserencryptkey failed", { errcode, errmsg, openid });
        return responseWithCode("Service Error", `WX_ENCRYPT_KEY_ERROR_${errcode}`, 500, {
            'x-wx-errcode': String(errcode),
            'x-wx-errmsg': encodeURIComponent(errmsg)
        });
    }

    // 新协议：只用 getuserencryptkey 验证 session-key 是否有效，不解析 version / key_info / 请求体签名
    if (isSessionKeyV1) {
        let dataLength = getNumber(new Uint8Array(value.slice(0, 4)));
        if (dataLength < 1 || value.byteLength !== 4 + dataLength) {
            return responseWithCode("Bad Request", "INVALID_DATA_LENGTH", 400);
        }

        let data = value.slice(4);
        let contentVersion = new Uint8Array(data.slice(0, 1))[0];
        if (contentVersion !== CONTENT_VERSION) {
            return responseWithCode("Bad Request", "UNSUPPORTED_CONTENT_VERSION", 400);
        }

        key = `user_${openid}`;
        let action = "";
        if (dataLength <= 1) {
            await deleteUserValue(key);
            action = "delete";
        } else {
            await writeUserValue(key, data);
            action = "put";
        }
        return responseWithCode(
            JSON.stringify({ status: 0, action: action }),
            "OK",
            200,
            { 'content-type': 'application/json', 'x-openid': openid }
        );
    }

    // 旧协议：保持线上行为，按 version 精确匹配 key_info 并验签
    let version = getNumber(new Uint8Array(value.slice(0, 4)));
    let buffer = value.slice(4);
    let list = pk.key_info_list || [];
    let key_info = list.find(x => x.version === version);
    if (!key_info) return responseWithCode("Service Error", "KEY_INFO_NOT_FOUND", 500);
    let signLength = getNumber(new Uint8Array(buffer.slice(0, 4)));
    buffer = buffer.slice(4);
    let signatureBytes = buffer.slice(0, signLength);
    buffer = buffer.slice(signLength);
    // 计算签名
    let signature_string = await hmac({ secretKey: key_info.encrypt_key, message: buffer, hash: "SHA-256" });
    let post_signature = uint8ArrayToHex(new Uint8Array(signatureBytes));
    if (signature_string !== post_signature) {
        return responseWithCode("Signature Error", "SIGNATURE_MISMATCH", 401);
    }
    let dataLength = getNumber(new Uint8Array(buffer.slice(0, 4)));
    buffer = buffer.slice(4);
    key = `user_${openid}`;
    let action = "";
    if (dataLength <= 1) {
        await deleteUserValue(key);
        action = "delete";
    }
    else {
        await writeUserValue(key, buffer);
        action = "put";
    }
    return responseWithCode(
        JSON.stringify({ status: 0, action: action }),
        "OK",
        200,
        { 'content-type': 'application/json', 'x-openid': openid }
    );
}

