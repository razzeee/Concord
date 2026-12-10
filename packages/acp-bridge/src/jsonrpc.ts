import { createInterface, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }

  toErrorObject(): JsonRpcErrorObject {
    return this.data !== undefined
      ? { code: this.code, message: this.message, data: this.data }
      : { code: this.code, message: this.message };
  }
}

export const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  AUTH_REQUIRED: -32000,
  RESOURCE_NOT_FOUND: -32002,
} as const;

export type RequestHandler = (
  params: unknown,
  id: string | number,
) => Promise<unknown> | unknown;

export type NotificationHandler = (params: unknown) => Promise<void> | void;

interface PendingOutgoingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export interface JsonRpcTransportOptions {
  input: Readable;
  output: Writable;
  stderr?: Writable | undefined;
  onRequest: (
    method: string,
    params: unknown,
    id: string | number,
  ) => Promise<unknown>;
  onNotification?: (method: string, params: unknown) => Promise<void> | void;
  onClose?: () => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidId(value: unknown): value is string | number {
  return (
    (typeof value === "string" && value.length > 0) ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

export class JsonRpcTransport {
  private readonly output: Writable;
  private readonly stderr: Writable | undefined;
  private readonly rl: Interface;
  private readonly onRequest: JsonRpcTransportOptions["onRequest"];
  private readonly onNotification?: JsonRpcTransportOptions["onNotification"];
  private readonly onClose: (() => void) | undefined;
  private readonly pendingOutgoing = new Map<
    string | number,
    PendingOutgoingRequest
  >();
  private nextOutgoingId = 1;
  private inputClosed = false;
  private inFlightLines = 0;
  private closed = false;

  constructor(options: JsonRpcTransportOptions) {
    this.output = options.output;
    this.stderr = options.stderr;
    this.onRequest = options.onRequest;
    this.onNotification = options.onNotification;
    this.onClose = options.onClose;

    this.rl = createInterface({
      input: options.input,
      crlfDelay: Infinity,
    });

    this.rl.on("line", (line) => {
      this.inFlightLines += 1;
      void this.handleLine(line).finally(() => {
        this.inFlightLines -= 1;
        if (this.inputClosed && this.inFlightLines === 0) {
          this.handleTransportClose();
        }
      });
    });

    this.rl.on("close", () => {
      this.inputClosed = true;
      if (this.inFlightLines === 0) {
        this.handleTransportClose();
      }
    });
  }

  log(message: string): void {
    if (!this.stderr || this.stderr.writableEnded || this.stderr.destroyed) {
      return;
    }
    this.stderr.write(`[concord-acp] ${message}\n`);
  }

  sendRaw(payload: Record<string, unknown>): void {
    if (this.closed || this.output.writableEnded || this.output.destroyed) {
      return;
    }
    this.output.write(`${JSON.stringify(payload)}\n`);
  }

  sendResult(id: string | number, result: unknown): void {
    this.sendRaw({
      jsonrpc: "2.0",
      id,
      result,
    });
  }

  sendError(id: JsonRpcId, error: JsonRpcErrorObject): void {
    this.sendRaw({
      jsonrpc: "2.0",
      id,
      error,
    });
  }

  sendNotification(method: string, params?: unknown): void {
    const payload: Record<string, unknown> = {
      jsonrpc: "2.0",
      method,
    };
    if (params !== undefined) {
      payload.params = params;
    }
    this.sendRaw(payload);
  }

  sendRequest(
    method: string,
    params?: unknown,
  ): { id: string; promise: Promise<unknown> } {
    const id = `concord-req-${this.nextOutgoingId++}`;
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pendingOutgoing.set(id, { resolve, reject });
    });
    const payload: Record<string, unknown> = {
      jsonrpc: "2.0",
      id,
      method,
    };
    if (params !== undefined) {
      payload.params = params;
    }
    this.sendRaw(payload);
    return { id, promise };
  }

  cancelOutgoingRequest(requestId: string | number): void {
    const pending = this.pendingOutgoing.get(requestId);
    if (pending) {
      this.pendingOutgoing.delete(requestId);
      pending.reject(
        new JsonRpcError(
          JSON_RPC_ERRORS.INTERNAL_ERROR,
          "Request cancelled by server",
        ),
      );
    }
    this.sendNotification("$/cancel_request", { requestId });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.rl.close();
    this.rejectAllPending(new Error("ACP transport closed"));
  }

  private handleTransportClose(): void {
    if (!this.closed) {
      this.closed = true;
      this.rejectAllPending(new Error("ACP input stream closed"));
    }
    this.onClose?.();
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pendingOutgoing.values()) {
      pending.reject(error);
    }
    this.pendingOutgoing.clear();
  }

  private async handleLine(rawLine: string): Promise<void> {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      this.sendError(null, {
        code: JSON_RPC_ERRORS.PARSE_ERROR,
        message: "Parse error: invalid JSON",
      });
      return;
    }

    if (Array.isArray(parsed)) {
      this.sendError(null, {
        code: JSON_RPC_ERRORS.INVALID_REQUEST,
        message: "JSON-RPC batch requests are not supported by ACP v1",
      });
      return;
    }

    if (!isPlainObject(parsed) || parsed.jsonrpc !== "2.0") {
      this.sendError(null, {
        code: JSON_RPC_ERRORS.INVALID_REQUEST,
        message: "Invalid Request: expected JSON-RPC 2.0 object",
      });
      return;
    }

    if (!("method" in parsed) && ("result" in parsed || "error" in parsed)) {
      const id = parsed.id;
      if (isValidId(id)) {
        const pending = this.pendingOutgoing.get(id);
        if (pending) {
          this.pendingOutgoing.delete(id);
          if ("error" in parsed && isPlainObject(parsed.error)) {
            const code =
              typeof parsed.error.code === "number"
                ? parsed.error.code
                : JSON_RPC_ERRORS.INTERNAL_ERROR;
            const message =
              typeof parsed.error.message === "string"
                ? parsed.error.message
                : "Client returned an error";
            pending.reject(new JsonRpcError(code, message, parsed.error.data));
          } else {
            pending.resolve(parsed.result);
          }
        }
      }
      return;
    }

    const method = parsed.method;
    if (typeof method !== "string" || method.length === 0) {
      const id = isValidId(parsed.id) ? parsed.id : null;
      this.sendError(id, {
        code: JSON_RPC_ERRORS.INVALID_REQUEST,
        message: "Invalid Request: missing method",
      });
      return;
    }

    const hasId = "id" in parsed && parsed.id !== undefined;
    if (!hasId) {
      try {
        await this.onNotification?.(method, parsed.params);
      } catch (error) {
        this.log(
          `Notification handler failed for ${method}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }

    if (!isValidId(parsed.id)) {
      this.sendError(null, {
        code: JSON_RPC_ERRORS.INVALID_REQUEST,
        message: "Invalid Request: id must be a string or number",
      });
      return;
    }

    const id = parsed.id;
    try {
      const result = await this.onRequest(method, parsed.params, id);
      this.sendResult(id, result);
    } catch (error) {
      if (error instanceof JsonRpcError) {
        this.sendError(id, error.toErrorObject());
      } else {
        const message =
          error instanceof Error ? error.message : "Internal server error";
        this.log(`Request ${method} failed: ${message}`);
        this.sendError(id, {
          code: JSON_RPC_ERRORS.INTERNAL_ERROR,
          message,
        });
      }
    }
  }
}
