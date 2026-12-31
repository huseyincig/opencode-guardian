export declare const MESH_STATE_RPC_DEFINITION: {
    readonly id: "opencode-mesh.state";
    readonly methods: {
        readonly sessionState: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly sessionID: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 256;
                    };
                };
                readonly required: readonly ["sessionID"];
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly waitingOnUser: {
                        readonly type: "boolean";
                    };
                    readonly remediating: {
                        readonly type: "boolean";
                    };
                    readonly blockingOwner: {
                        readonly type: "string";
                    };
                    readonly blockingKind: {
                        readonly type: "string";
                    };
                    readonly activeHandoffId: {
                        readonly type: "string";
                    };
                };
                readonly required: readonly ["waitingOnUser", "remediating"];
                readonly additionalProperties: false;
            };
        };
        readonly setInteractionLease: {
            readonly input: {
                readonly type: "object";
                readonly properties: {
                    readonly sessionID: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 256;
                    };
                    readonly owner: {
                        readonly type: "string";
                        readonly minLength: 1;
                        readonly maxLength: 128;
                    };
                    readonly active: {
                        readonly type: "boolean";
                    };
                    readonly ttlMs: {
                        readonly type: "number";
                    };
                    readonly reason: {
                        readonly type: "string";
                        readonly maxLength: 256;
                    };
                };
                readonly required: readonly ["sessionID", "owner", "active"];
                readonly additionalProperties: false;
            };
            readonly output: {
                readonly type: "object";
                readonly properties: {
                    readonly ok: {
                        readonly type: "boolean";
                    };
                };
                readonly required: readonly ["ok"];
                readonly additionalProperties: false;
            };
        };
    };
    readonly events: {
        readonly updated: {
            readonly schema: {
                readonly type: "object";
                readonly properties: {
                    readonly sessionID: {
                        readonly type: "string";
                    };
                    readonly kind: {
                        readonly type: "string";
                    };
                };
                readonly required: readonly ["sessionID", "kind"];
                readonly additionalProperties: false;
            };
        };
    };
};
