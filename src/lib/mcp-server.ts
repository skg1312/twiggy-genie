/**
 * Connects the tool definitions (mcp-tools.ts) to the MCP SDK and to the real services.
 *
 * Kept deliberately thin. The one subtle point: WHO is calling. The route authenticates the
 * bearer token and attaches the user to the request context; here we read that user back and
 * refuse to run any tool without one. A tool can therefore never act without a known user.
 */
import { shopperContext, type User } from "./users";
import { fetchMenu, searchRestaurants } from "./catalog-db";
import { addToCart, clearCart, getCart, updateCartItem } from "./cart-db";
import { cancelOrder, placeOrder, previewOrder, trackOrder } from "./orders-db";
import type { ShopperContext } from "./catalog";
import { clearGuests, saveGuests } from "./group-db";
import type { Guest } from "./group";
import { TOOLS, type Services, type ToolCaller } from "./mcp-tools";

export const realServices: Services = {
  searchRestaurants, fetchMenu, getCart, addToCart, updateCartItem, clearCart,
  previewOrder, placeOrder, trackOrder, cancelOrder,
  setGroup: (user, guests) => saveGuests(user.id, guests),
  clearGroup: (user) => clearGuests(user.id),
};

export interface McpDeps {
  services: Services;
  shopperFor(user: User): Promise<ShopperContext>;
}
export const realDeps: McpDeps = { services: realServices, shopperFor: shopperContext };

/**
 * The only part of the SDK we touch. Typed loosely on purpose: the SDK's generic types are
 * complicated and change between versions, while this contract (name, config, handler) is stable.
 */
export interface ServerLike {
  registerTool(
    name: string,
    config: Record<string, unknown>,
    handler: (input: any, ctx: any) => Promise<unknown>,
  ): unknown;
}

// ------------------------------------------------------------------ results

export function okResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function errorResult(code: string, message: string, details?: unknown) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify({ error: { code, message, ...(details !== undefined ? { details } : {}) } }) }],
  };
}

// ------------------------------------------------------------------ who is calling

/** Reads the user the route attached after verifying the bearer token. */
export async function callerFromContext(ctx: unknown, deps: McpDeps): Promise<ToolCaller | null> {
  const authInfo = (ctx as { http?: { authInfo?: { extra?: Record<string, unknown> } } } | undefined)?.http?.authInfo;
  const user = authInfo?.extra?.user as User | undefined;
  if (!user || typeof user.id !== "string") return null;
  const group = (authInfo?.extra?.group ?? null) as { host: { diet: string; allergens: string[] }; guests: Guest[] } | null;
  return { user, shopper: await deps.shopperFor(user), group };
}

// ------------------------------------------------------------------ registration

export function registerTwiggyTools(server: ServerLike, deps: McpDeps = realDeps): void {
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations,
      },
      async (input: unknown, ctx: unknown) => {
        try {
          const caller = await callerFromContext(ctx, deps);
          if (!caller) return errorResult("UNAUTHENTICATED", "A valid bearer token is required.");
          const outcome = await tool.run(deps.services, caller, input);
          return outcome.ok ? okResult(outcome.data) : errorResult(outcome.code, outcome.message, outcome.details);
        } catch (e) {
          // Log the real cause on the server; tell the client nothing that could leak internals.
          console.error(`[mcp] tool ${tool.name} failed:`, e instanceof Error ? e.message : e);
          return errorResult("INTERNAL_ERROR", "Something went wrong on our side. Please try again.");
        }
      },
    );
  }
}
