// The SDK's Transport.sessionId declaration conflicts with exactOptionalPropertyTypes.
export declare function serveStateless(
  server: import('@modelcontextprotocol/sdk/server/mcp.js').McpServer,
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
): Promise<void>;

export declare class StreamableHTTPClientTransport {
  public constructor(url: URL, options: { readonly requestInit: RequestInit });
  public terminateSession(): Promise<void>;
}

interface RequestOptions {
  readonly signal: AbortSignal;
}

export declare class Client {
  public constructor(info: { readonly name: string; readonly version: string });
  public connect(
    transport: StreamableHTTPClientTransport,
    options: RequestOptions,
  ): Promise<void>;
  public listTools(
    params: undefined,
    options: RequestOptions,
  ): Promise<{ readonly tools: readonly { readonly name: string }[] }>;
  public callTool(
    params: {
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    },
    resultSchema: undefined,
    options: RequestOptions,
  ): Promise<unknown>;
  public close(): Promise<void>;
}
