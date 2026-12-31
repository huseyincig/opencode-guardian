import { MESH_STATE_RPC_ID } from "./constants.js";
// Plain JSON-Schema V2 RPC definition (compatible with `Rpc.define`, server `ctx.rpc`, and TUI `client.rpc`).
// Deliberately not frozen because host schema validators may annotate schema objects.
export const MESH_STATE_RPC_DEFINITION = {
    id: MESH_STATE_RPC_ID,
    methods: {
        sessionState: {
            input: {
                type: "object",
                properties: {
                    sessionID: { type: "string", minLength: 1, maxLength: 256 },
                },
                required: ["sessionID"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    waitingOnUser: { type: "boolean" },
                    remediating: { type: "boolean" },
                    blockingOwner: { type: "string" },
                    blockingKind: { type: "string" },
                    activeHandoffId: { type: "string" },
                },
                required: ["waitingOnUser", "remediating"],
                additionalProperties: false,
            },
        },
        setInteractionLease: {
            input: {
                type: "object",
                properties: {
                    sessionID: { type: "string", minLength: 1, maxLength: 256 },
                    owner: { type: "string", minLength: 1, maxLength: 128 },
                    active: { type: "boolean" },
                    ttlMs: { type: "number" },
                    reason: { type: "string", maxLength: 256 },
                },
                required: ["sessionID", "owner", "active"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    ok: { type: "boolean" },
                },
                required: ["ok"],
                additionalProperties: false,
            },
        },
    },
    events: {
        updated: {
            schema: {
                type: "object",
                properties: {
                    sessionID: { type: "string" },
                    kind: { type: "string" },
                },
                required: ["sessionID", "kind"],
                additionalProperties: false,
            },
        },
    },
};
