#!/usr/bin/env node
/**
 * ESP32 Studio — Standalone MCP Stdio Bridge (Zero-Dependency Node 20+)
 *
 * Allows Claude Desktop, Cursor, Windsurf, Gemini CLI, and any MCP stdio client
 * to connect directly to a live ESP32 Studio 3D workspace via /api/mcp.
 *
 * Required Environment Variables:
 *   ESP32_STUDIO_MCP_URL    e.g. http://localhost:3000/api/mcp or https://<your-app>/mcp
 *   ESP32_STUDIO_MCP_TOKEN  Permanent Studio Key (esp32k_...) when signed in, or ephemeral mcp_ token from ESP32 Studio -> "MCP AI" drawer
 */

import readline from 'node:readline';

const rawUrl = (process.env.ESP32_STUDIO_MCP_URL || 'http://localhost:3000/api/mcp').trim();
const sessionToken = (process.env.ESP32_STUDIO_MCP_TOKEN || '').trim();

let endpointUrl;
try {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http: and https: protocols are supported');
  }
  endpointUrl = parsed.toString();
} catch (err) {
  process.stderr.write(`[esp32-studio-mcp] Invalid ESP32_STUDIO_MCP_URL: ${err.message}\n`);
  process.exit(1);
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

function writeMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let reqObj;
  try {
    reqObj = JSON.parse(trimmed);
  } catch {
    writeMessage({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Invalid JSON on stdin' },
    });
    return;
  }

  // Notifications without an id do not expect a JSON-RPC response
  const isNotification = reqObj.id === undefined && typeof reqObj.method === 'string';

  try {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (sessionToken) {
      headers.Authorization = `Bearer ${sessionToken}`;
    }

    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(reqObj),
    });

    const data = await res.json();
    if (!isNotification) {
      writeMessage(data);
    }
  } catch (err) {
    if (!isNotification) {
      writeMessage({
        jsonrpc: '2.0',
        id: reqObj.id ?? null,
        error: {
          code: -32603,
          message: `Failed to reach ESP32 Studio MCP endpoint (${endpointUrl}): ${err.message}`,
        },
      });
    }
  }
});
