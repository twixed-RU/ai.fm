import http from "node:http";
import https from "node:https";

/**
 * Zero-dependency HTTP/HTTPS request helper.
 * Supports unlimited timeouts (timeoutMs = 0) for long-running audio synthesis
 * without needing undici or external packages.
 */
export function request(urlStr, options = {}, _redirectCount = 0) {
  const {
    method = "GET",
    headers = {},
    body = null,
    timeoutMs = 0,
    signal = null,
  } = options;

  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlStr);
    } catch (err) {
      reject(new Error(`Invalid URL: ${urlStr}`));
      return;
    }

    const isHttps = url.protocol === "https:";
    const transport = isHttps ? https : http;

    let payload = null;
    const reqHeaders = { ...headers };
    if (body !== null && body !== undefined) {
      payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
      if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-length")) {
        reqHeaders["Content-Length"] = String(payload.length);
      }
    }

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;

        if ([301, 302, 303, 307, 308].includes(status) && location && _redirectCount < 5) {
          res.resume();
          const nextUrl = new URL(location, url).toString();
          const nextMethod = status === 303 ? "GET" : method;
          const nextBody = status === 303 ? null : body;
          request(
            nextUrl,
            { method: nextMethod, headers, body: nextBody, timeoutMs, signal },
            _redirectCount + 1
          ).then(resolve, reject);
          return;
        }

        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            ok: status >= 200 && status < 300,
            status,
            statusText: res.statusMessage || "",
            headers: res.headers,
            buffer,
            text() {
              return buffer.toString("utf8");
            },
            json() {
              const str = buffer.toString("utf8");
              try {
                return JSON.parse(str);
              } catch (e) {
                throw new Error(`Invalid JSON response (HTTP ${status}): ${str.slice(0, 300)}`);
              }
            },
          });
        });
        res.on("error", reject);
      }
    );

    if (timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
      });
    } else {
      req.setTimeout(0);
    }

    let onAbort = null;
    if (signal) {
      if (signal.aborted) {
        req.destroy(new Error("Request aborted"));
        return;
      }
      onAbort = () => {
        req.destroy(new Error("Request aborted"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const cleanup = () => {
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    req.on("close", cleanup);
    req.on("error", (err) => {
      cleanup();
      if (err.code === "ECONNREFUSED") {
        reject(new Error(`Connection refused at ${url.origin} — is the server running?`));
      } else if (err.code === "ENOTFOUND") {
        reject(new Error(`Host not found: ${url.hostname}`));
      } else {
        reject(err);
      }
    });

    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

export async function postJson(urlStr, data, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };
  return request(urlStr, {
    ...options,
    method: "POST",
    headers,
    body: JSON.stringify(data),
  });
}
