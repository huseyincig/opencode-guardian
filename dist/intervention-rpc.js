export const GUARDIAN_INTERVENTION_RPC_ID = "opencode-guardian.intervention";
export const GUARDIAN_INTERVENTION_RPC_METHOD = "latest";
export const GUARDIAN_INTERVENTION_CLEAR_RPC_METHOD = "clear";
export const GUARDIAN_STATUS_RPC_METHOD = "status";
export const GUARDIAN_RESET_RPC_METHOD = "reset";
export const GUARDIAN_SNAPSHOT_RPC_METHOD = "snapshot";
export const GUARDIAN_UPDATE_RPC_METHOD = "update";
export const GUARDIAN_CONFIGURE_RPC_METHOD = "configure";
const defineRpc = (definition) => definition;
export const GUARDIAN_INTERVENTION_RPC_DEFINITION = defineRpc({
    id: GUARDIAN_INTERVENTION_RPC_ID,
    methods: {
        [GUARDIAN_INTERVENTION_RPC_METHOD]: {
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
                    active: { type: "boolean" },
                    title: { type: "string" },
                    message: { type: "string" },
                    variant: { type: "string", enum: ["error", "warning", "info"] },
                    duration: { type: "number" },
                },
                required: ["active", "title", "message", "variant", "duration"],
                additionalProperties: false,
            },
        },
        [GUARDIAN_INTERVENTION_CLEAR_RPC_METHOD]: {
            input: {
                type: "object",
                properties: {
                    sessionID: { type: "string", minLength: 1, maxLength: 256 },
                    directory: { type: "string", minLength: 1, maxLength: 4096 },
                },
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    cleared: { type: "boolean" },
                },
                required: ["cleared"],
                additionalProperties: false,
            },
        },
        [GUARDIAN_STATUS_RPC_METHOD]: {
            input: {
                type: "object",
                properties: {
                    directory: { type: "string", minLength: 1, maxLength: 4096 },
                },
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    ok: { type: "boolean" },
                    status: { type: "object" },
                },
                required: ["ok"],
                additionalProperties: false,
            },
        },
        [GUARDIAN_RESET_RPC_METHOD]: {
            input: {
                type: "object",
                properties: {
                    directory: { type: "string", minLength: 1, maxLength: 4096 },
                },
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    ok: { type: "boolean" },
                    title: { type: "string" },
                    message: { type: "string" },
                },
                required: ["ok", "title", "message"],
                additionalProperties: false,
            },
        },
        [GUARDIAN_SNAPSHOT_RPC_METHOD]: {
            input: {
                type: "object",
                properties: {
                    sessionID: { type: "string", minLength: 1, maxLength: 256 },
                    directory: { type: "string", minLength: 1, maxLength: 4096 },
                    refresh: { type: "boolean" },
                },
                required: ["sessionID"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    ok: { type: "boolean" },
                    snapshot: { type: "object" },
                },
                required: ["ok"],
                additionalProperties: false,
            },
        },
        [GUARDIAN_UPDATE_RPC_METHOD]: {
            input: {
                type: "object",
                properties: {
                    confirm: { type: "boolean" },
                    directory: { type: "string", minLength: 1, maxLength: 4096 },
                },
                required: ["confirm"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    ok: { type: "boolean" },
                    status: { type: "string", enum: ["updated", "up_to_date", "pinned", "unsupported", "in_progress", "failed"] },
                    current: { type: "string" },
                    latest: { type: "string" },
                    restartRequired: { type: "boolean" },
                    command: { type: "string" },
                    message: { type: "string" },
                },
                required: ["ok", "status", "message"],
                additionalProperties: false,
            },
        },
        [GUARDIAN_CONFIGURE_RPC_METHOD]: {
            input: {
                type: "object",
                properties: {
                    sessionID: { type: "string", minLength: 1, maxLength: 256 },
                    directory: { type: "string", minLength: 1, maxLength: 4096 },
                    rules: {
                        type: "object",
                        additionalProperties: { type: "string", enum: ["error", "warn", "off"] },
                    },
                    secretsEnabled: { type: "boolean" },
                    preflightMode: { type: "string", enum: ["disabled", "critical", "strict"] },
                    remediationBudget: { type: "integer", minimum: 0, maximum: 5 },
                    telemetryLevel: { type: "string", enum: ["violations", "all", "off"] },
                    resetDefaults: { type: "boolean" },
                },
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: {
                    ok: { type: "boolean" },
                    restartRequired: { type: "boolean" },
                    message: { type: "string" },
                    overridden: { type: "array", items: { type: "string" } },
                    snapshot: { type: "object" },
                },
                required: ["ok", "restartRequired", "message"],
                additionalProperties: false,
            },
        },
    },
    events: {},
});
export function inactiveGuardianIntervention() {
    return {
        active: false,
        title: "",
        message: "",
        variant: "info",
        duration: 0,
    };
}
export function activeGuardianIntervention(payload) {
    return {
        active: true,
        title: payload.title,
        message: payload.message,
        variant: payload.variant,
        duration: payload.duration,
    };
}
export function parseGuardianInterventionSnapshot(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return undefined;
    const snapshot = value;
    const variant = snapshot.variant;
    if (typeof snapshot.active !== "boolean" ||
        typeof snapshot.title !== "string" ||
        typeof snapshot.message !== "string" ||
        (variant !== "error" && variant !== "warning" && variant !== "info") ||
        typeof snapshot.duration !== "number" ||
        !Number.isFinite(snapshot.duration)) {
        return undefined;
    }
    return {
        active: snapshot.active,
        title: snapshot.title,
        message: snapshot.message,
        variant,
        duration: snapshot.duration,
    };
}
export function readGuardianInterventionSessionID(input) {
    if (!input || typeof input !== "object" || Array.isArray(input))
        return undefined;
    const sessionID = input.sessionID;
    return typeof sessionID === "string" && sessionID.length > 0 && sessionID.length <= 256
        ? sessionID
        : undefined;
}
export function readGuardianInterventionDirectory(input) {
    if (!input || typeof input !== "object" || Array.isArray(input))
        return undefined;
    const dir = input.directory;
    return typeof dir === "string" && dir.trim().length > 0 && dir.length <= 4096
        ? dir
        : undefined;
}
