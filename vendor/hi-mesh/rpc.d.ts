import { type MeshRpcResult, type MeshStateRpcRegister } from "./types.js";
type RpcCallInput = {
    rpcGetter?: ((contract: unknown) => Record<string, unknown> | undefined) | undefined;
    contract: {
        id: string;
        methods: Record<string, unknown>;
    };
    method: string;
    payload: Record<string, unknown>;
    /**
     * `"server"`: server-local `ctx.rpc` — only `{ signal }` is passed (never location/headers).
     * `"client"` (default): network `client.rpc` — a provided `directory` becomes `location`.
     */
    target?: "server" | "client" | undefined;
    directory?: string | undefined;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
};
/** Stable, non-secret failure code charset for Hi-owned RPC errors. */
export declare const MESH_RPC_ERROR_CODE_PATTERN: RegExp;
/**
 * Hi-owned RPC failure carrying a stable code. Only this class contributes
 * `errorCode` to a failed call result; its message is never forwarded.
 * The constructor throws TypeError for a code outside the safe pattern.
 */
export declare class MeshRpcError extends Error {
    readonly code: string;
    constructor(code: string, message?: string);
}
/** `MeshRpcResult` whose generic `error` failure may carry a safe `errorCode`. */
export type MeshRpcCallResult<T> = MeshRpcResult<T> | {
    ok: false;
    code: "error";
    errorCode?: string;
};
export declare function callMeshRpcResult<TOutput>(input: RpcCallInput & {
    validate?: ((value: unknown) => value is TOutput) | undefined;
}): Promise<MeshRpcCallResult<TOutput>>;
export declare function callMeshRpc<TOutput>(input: RpcCallInput): Promise<TOutput | undefined>;
export declare function registerMeshStateRpc(input: {
    rpcRegister?: MeshStateRpcRegister | undefined;
    owner: string;
    directory?: string | undefined;
}): Promise<() => Promise<void>>;
export declare function resetMeshStateForTests(): void;
export {};
