'use strict';

// Handle-specific identifier handling and retrieval.
// This adapter translates Handle REST API records into the canonical FDO
// record model expected by the generic Resolver in validator.js.

(() => {
  const API_BASE = 'https://hdl.handle.net/api/handles';
  const REQUEST_TIMEOUT_MS = 20000;
  const MAX_IDENTIFIER_LENGTH = 2048;
  const HANDLE_PREFIX_RE = /^\d+(?:\.\d+)*$/;
  const HANDLE_SUFFIX_RE = /^[A-Za-z0-9._~!$&'()*+,;=:@-]+$/;

  class HandleAdapterError extends Error {
    constructor(message) {
      super(message);
      this.name = 'HandleAdapterError';
    }
  }

  function canonicalizeIdentifier(rawPid) {
    if (typeof rawPid !== 'string') throw new HandleAdapterError('Identifier must be text.');
    const pid = rawPid.trim();
    if (!pid) throw new HandleAdapterError('Please enter an identifier.');
    if (pid.length > MAX_IDENTIFIER_LENGTH) {
      throw new HandleAdapterError(`Identifier is too long (maximum ${MAX_IDENTIFIER_LENGTH} characters).`);
    }
    if (/[\u0000-\u001f\u007f-\u009f]/.test(pid)) {
      throw new HandleAdapterError('Identifier contains control characters.');
    }
    return pid;
  }

  function parseHandlePid(rawPid) {
    const pid = canonicalizeIdentifier(rawPid);
    if (/[\s\\?#%]/.test(pid)) {
      throw new HandleAdapterError('Handle contains unsupported whitespace or URL characters.');
    }
    const parts = pid.split('/');
    if (parts.length !== 2) {
      throw new HandleAdapterError(`Expected a Handle in prefix/suffix form, got ${pid}.`);
    }
    const [prefix, suffix] = parts;
    if (!HANDLE_PREFIX_RE.test(prefix) || !HANDLE_SUFFIX_RE.test(suffix)) {
      throw new HandleAdapterError(`Unsupported Handle syntax: ${pid}.`);
    }
    return { pid, prefix, suffix };
  }

  function handleUrl(pid) {
    const parsed = parseHandlePid(pid);
    return `${API_BASE}/${encodeURIComponent(parsed.prefix)}/${encodeURIComponent(parsed.suffix)}`;
  }

  function decodeHandleValue(valueEntry) {
    if (!valueEntry || !valueEntry.data) return null;
    const format = valueEntry.data.format;
    const value = valueEntry.data.value;
    if (format && format !== 'string') return value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
          (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try { return JSON.parse(trimmed); } catch (_) { return value; }
      }
    }
    return value;
  }

  function createAdapter() {
    return {
      name: 'Handle REST API (PIDMR temporarily disabled)',
      activityLabel: 'Resolving Handle…',
      canonicalizePid: (pid) => parseHandlePid(pid).pid,
      // [S-2] Resolution of PIDs: retrieve the Handle PID record via its REST API.
      fetchRecord: async (pid) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
          const response = await fetch(handleUrl(pid), {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller.signal
          });
          const responseText = await response.text();
          let body;
          try { body = responseText ? JSON.parse(responseText) : {}; }
          catch (_) {
            throw new HandleAdapterError(`Handle API returned non-JSON content for ${pid} (HTTP ${response.status}).`);
          }
          if (!response.ok || body.responseCode !== 1 || !Array.isArray(body.values)) {
            throw new HandleAdapterError(`Could not retrieve Handle ${pid}: HTTP ${response.status}, responseCode=${body.responseCode ?? 'missing'}.`);
          }
          return body;
        } catch (error) {
          if (error.name === 'AbortError') {
            throw new HandleAdapterError(`Handle resolution timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds.`);
          }
          if (error instanceof HandleAdapterError) throw error;
          throw new HandleAdapterError(`Handle API request failed for ${pid}: ${error.message}. Check Handle service availability and browser CORS permissions.`);
        } finally {
          clearTimeout(timeout);
        }
      },
      // [S-3] Parsing the PID Record into FDO Attributes: extract Handle values
      // and map them to the provider-independent canonical attribute structure.
      normalizeRecord: (pid, body) => ({
        id: pid,
        attributes: body.values
          .filter((entry) => entry && typeof entry.type === 'string')
          .map((entry) => ({ typeId: entry.type, value: decodeHandleValue(entry) })),
        rawRecord: { handle_record: body }
      })
    };
  }

  // Expose only the adapter factory and Handle PID parser to the application.
  globalThis.FDOHandleAdapter = Object.freeze({ parseHandlePid, createAdapter });
})();
