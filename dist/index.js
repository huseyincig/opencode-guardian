import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_RULES, DEFAULT_CONFIG, GuardEngine, loadConfig, resolveEffectiveConfig } from "./engine.js";
import { createGuardianUpdateManager } from "./plugin-update.js";
import { evaluatePreflight, extractToolAction, GuardianPreflightError, isShellExecutionTool, isFileMutationTool, isProcessStartTool } from "./preflight.js";
import { configureGuardianTelemetry, readGuardianActivity, readGuardianStatus, recordGuardianEvent, recordGuardianRedaction, resolveTelemetrySettings, sessionFingerprint } from "./telemetry.js";
import { guardianResetReport } from "./commands.js";
import { auditReasons } from "./audit.js";
import { VerificationSnapshotStore } from "./evidence.js";
import { createIdleQueue } from "./idle-queue.js";
import { registerGuardianCapability } from "./handoff.js";
import { resolveV2AgentCapability, getCachedAgentCapability, cacheAgentCapability, cacheV2SessionPermissions, clearAgentCapability, clearAllAgentCapabilities, extractAgentNameFromMessages, } from "./agent-capability.js";
import { defaultRuntimeSecrets, neutralizeInheritedSerializer, resolveSanitizerOptions, sanitizeMessages, sanitizeObject, sanitizeString, sanitizeToolResultWithMeta, } from "./secrets/index.js";
import { createGuardianToastNotifier, dispatchGuardianToastClear, formatGuardianToast, } from "./toast.js";
import { createGuardianMessageMetadata, forgetGuardianProvenance, isTrustedGuardianMetadata, } from "./provenance.js";
import { GUARDIAN_CONFIGURE_RPC_METHOD, GUARDIAN_INTERVENTION_CLEAR_RPC_METHOD, GUARDIAN_INTERVENTION_RPC_DEFINITION, GUARDIAN_INTERVENTION_RPC_METHOD, GUARDIAN_RESET_RPC_METHOD, GUARDIAN_SNAPSHOT_RPC_METHOD, GUARDIAN_STATUS_RPC_METHOD, GUARDIAN_UPDATE_RPC_METHOD, activeGuardianIntervention, inactiveGuardianIntervention, readGuardianInterventionDirectory, readGuardianInterventionSessionID, } from "./intervention-rpc.js";
import { StreamLoopWatcher } from "./stream-loop.js";
import { applyGuardianConfigUpdate } from "./config-writer.js";
import { BRIDGE_REVISION, MESH_VERSION, acquireSessionLease, clearMeshIntervention, forgetMeshSession, getBlockingSessionLease, getLatestMeshIntervention, getMeshPeers, invalidateActiveMeshHandoff, isTrustedMeshMessage, MeshLeaseCapacityError, recordMeshIntervention, registerMeshStateRpc, renewSessionLease, resolveMeshAgentProfile, } from "./bridge.js";
export * from "./types.js";
export * from "./engine.js";
export * from "./degeneration.js";
export * from "./rules/no-evasion.js";
export * from "./rules/no-shortcuts.js";
export * from "./rules/no-stubs.js";
export * from "./rules/no-truncation.js";
export * from "./rules/no-cheat.js";
export * from "./rules/no-secrets.js";
export * from "./rules/no-ghost-deps.js";
export * from "./rules/circuit-breaker.js";
export * from "./rules/no-apology.js";
export * from "./rules/no-unverified-claims.js";
export * from "./rules/no-silent-failure.js";
export * from "./rules/destructive-operations.js";
export * from "./evidence.js";
export * from "./verification-report.js";
export * from "./edit-integrity.js";
export * from "./state.js";
export * from "./task-contract.js";
export * from "./locale-intents.js";
export * from "./rules/instruction-fidelity.js";
export * from "./prose.js";
export * from "./preflight.js";
export * from "./telemetry.js";
export * from "./audit.js";
export * from "./version-notice.js";
export * from "./handoff.js";
export * from "./agent-capability.js";
export * from "./secrets/index.js";
export * from "./toast.js";
export * from "./intervention.js";
export * from "./intervention-rpc.js";
export * from "./provenance.js";
export { MESH_VERSION, BRIDGE_REVISION, MESH_SYMBOL, MESH_METADATA_KEY, MESH_REMEDIATION_MARKER, MESH_STATE_RPC_ID, MESH_STATE_RPC_DEFINITION, registerMeshPeer, getMeshPeers, hasMeshCapability, stampMeshMetadata, verifyMeshMetadata, isTrustedMeshMessage, isMeshProtectedPart, wasMeshSanitized, wasMeshBounded, forgetMeshSession, acquireSessionLease, getBlockingSessionLease, isSessionWaitingOnUser, isSessionRemediating, registerRoleProfileResolver, resolveMeshAgentProfile, recordMeshIntervention, getLatestMeshIntervention, clearMeshIntervention, setActiveMeshHandoff, getActiveMeshHandoff, consumeActiveMeshHandoff, invalidateActiveMeshHandoff, clearActiveMeshHandoff, callMeshRpc, resetMeshStateForTests, } from "./bridge.js";
function sanitizeV2ToolErrorWithMeta(error, options) {
    const fallback = () => {
        // Return a plain Error without re-attaching an untrusted prototype that could
        // carry a leaking toJSON() or sensitive getter.
        const safe = new Error("[OUTPUT REDACTED: sanitization failure]");
        return { sanitized: safe, redactedCount: 1 };
    };
    try {
        if (!error || typeof error !== "object") {
            return sanitizeToolResultWithMeta(error, options);
        }
        if (error instanceof Error) {
            const res = sanitizeObject(error, options);
            return { sanitized: res.sanitized, redactedCount: res.redactedCount };
        }
        const source = error;
        const snapshot = { ...source };
        for (const key of Object.getOwnPropertyNames(source)) {
            snapshot[key] = source[key];
        }
        if (typeof source.message === "string")
            snapshot.message = source.message;
        if (typeof source.stack === "string")
            snapshot.stack = source.stack;
        if (typeof source.name === "string")
            snapshot.name = source.name;
        const res = sanitizeObject(snapshot, options);
        if (!res.sanitized || typeof res.sanitized !== "object" || Array.isArray(res.sanitized)) {
            return fallback();
        }
        const proto = Object.getPrototypeOf(error);
        const sanitizedOut = Object.assign(proto === null ? Object.create(null) : Object.create(proto), res.sanitized);
        neutralizeInheritedSerializer(sanitizedOut, proto, options, options.replacement ?? "[REDACTED]");
        return {
            sanitized: sanitizedOut,
            redactedCount: res.redactedCount,
        };
    }
    catch {
        return fallback();
    }
}
function stringifyV2ToolContent(content) {
    if (typeof content === "string")
        return content;
    if (!Array.isArray(content))
        return "";
    return content
        .map((item) => {
        if (item &&
            typeof item === "object" &&
            "type" in item &&
            item.type === "text" &&
            "text" in item &&
            typeof item.text === "string") {
            return item.text;
        }
        try {
            return JSON.stringify(item);
        }
        catch {
            return String(item);
        }
    })
        .filter(Boolean)
        .join("\n");
}
function extractV2OutputText(output, content) {
    if (typeof output === "string")
        return output;
    if (output && typeof output === "object" && !Array.isArray(output)) {
        const obj = output;
        if (typeof obj.output === "string")
            return obj.output;
        if (typeof obj.content === "string")
            return obj.content;
        if (Array.isArray(obj.entries)) {
            return `Read directory\n${obj.entries.filter((e) => typeof e === "string").join("\n")}`;
        }
        const nestedContent = stringifyV2ToolContent(obj.content);
        if (nestedContent)
            return nestedContent;
    }
    return stringifyV2ToolContent(content);
}
function extractShellCommandFromSyntheticText(text) {
    const attr = /^<shell\b[^>]*\scommand="([^"]*)"/i.exec(text)?.[1];
    return attr ?? "";
}
function normalizeV2AssistantParts(part) {
    if (!part || typeof part !== "object")
        return [];
    const value = part;
    if ((value.type === "text" || value.type === "reasoning") && typeof value.text === "string") {
        return [{ type: value.type, text: value.text }];
    }
    if (value.type !== "tool" || !value.state || typeof value.state !== "object") {
        return [];
    }
    const state = value.state;
    const normalizedState = {};
    if (typeof state.status === "string")
        normalizedState.status = state.status;
    if (state.input && typeof state.input === "object") {
        normalizedState.input = state.input;
    }
    if (state.error !== undefined)
        normalizedState.error = state.error;
    if (state.metadata && typeof state.metadata === "object") {
        normalizedState.metadata = state.metadata;
    }
    if (state.exitCode !== undefined)
        normalizedState.exitCode = state.exitCode;
    if (state.raw !== undefined)
        normalizedState.raw = state.raw;
    const output = extractV2OutputText(state.output, state.content);
    if (output)
        normalizedState.output = output;
    const primary = {
        type: "tool",
        tool: typeof value.name === "string" ? value.name : undefined,
        name: typeof value.name === "string" ? value.name : undefined,
        callID: typeof value.id === "string" ? value.id :
            typeof value.callID === "string" ? value.callID : undefined,
        state: normalizedState,
    };
    const toolCalls = normalizedState.metadata?.toolCalls;
    const isCodeModeCall = value.name === "execute" ||
        normalizedState.metadata?.codemode === true ||
        (typeof value.name === "string" && value.name.startsWith("tools."));
    if (!isCodeModeCall || !Array.isArray(toolCalls)) {
        return [primary];
    }
    const nestedParts = [];
    for (let i = 0; i < toolCalls.length; i++) {
        const call = toolCalls[i];
        if (!call || typeof call !== "object")
            continue;
        const rec = call;
        const toolName = typeof rec.tool === "string" ? rec.tool : undefined;
        const recMeta = rec.metadata && typeof rec.metadata === "object" && !Array.isArray(rec.metadata)
            ? rec.metadata
            : {};
        const explicitNestedStatus = typeof rec.status === "string" ? rec.status : undefined;
        const callStatus = explicitNestedStatus ??
            (rec.error !== undefined || recMeta.error === true
                ? "error"
                : normalizedState.status === "running" || normalizedState.status === "pending"
                    ? "running"
                    : "unknown");
        if (!toolName)
            continue;
        const callInput = rec.input && typeof rec.input === "object" && !Array.isArray(rec.input)
            ? rec.input
            : {};
        const callOutput = extractV2OutputText(rec.output, rec.content);
        const callID = typeof rec.id === "string" && rec.id.length > 0
            ? rec.id
            : typeof rec.callID === "string" && rec.callID.length > 0
                ? rec.callID
                : primary.callID
                    ? `${primary.callID}:codemode:${i}`
                    : undefined;
        const explicitExitCode = typeof rec.exitCode === "number" && Number.isFinite(rec.exitCode)
            ? rec.exitCode
            : typeof recMeta.exit === "number" && Number.isFinite(recMeta.exit)
                ? recMeta.exit
                : undefined;
        // A truncated row may omit the exit code of a failed command, so never infer one.
        nestedParts.push({
            type: "tool",
            tool: toolName,
            name: toolName,
            callID,
            state: {
                status: callStatus,
                input: callInput,
                metadata: { ...recMeta, codemode: true },
                ...(callOutput ? { output: callOutput } : {}),
                ...(rec.error !== undefined ? { error: rec.error } : {}),
                ...(explicitExitCode !== undefined ? { exitCode: explicitExitCode } : {}),
            },
        });
    }
    return [primary, ...nestedParts];
}
/**
 * Converts OpenCode v2 session.context() records into the stable internal
 * message shape consumed by the rules and engine.
 */
export function normalizeV2Messages(messages, sessionID) {
    const normalized = [];
    for (const raw of messages) {
        if (!raw || typeof raw !== "object")
            continue;
        const msg = raw;
        const id = typeof msg.id === "string" ? msg.id : undefined;
        const type = typeof msg.type === "string" ? msg.type : undefined;
        if (!id || !type)
            continue;
        if (isTrustedGuardianMetadata(sessionID, msg.metadata, "visible"))
            continue;
        if (type === "user") {
            const userText = typeof msg.text === "string"
                ? msg.text
                : extractV2OutputText(msg.text, msg.content);
            const trustedMesh = sessionID ? isTrustedMeshMessage(msg, sessionID) : false;
            normalized.push({
                info: { id, role: "user" },
                parts: [{
                        type: "text",
                        text: userText,
                        ...(trustedMesh ? { synthetic: true } : {}),
                        ...(msg.metadata && typeof msg.metadata === "object"
                            ? { metadata: msg.metadata }
                            : {}),
                    }],
            });
            continue;
        }
        if (type === "synthetic" && typeof msg.text === "string") {
            const meta = msg.metadata && typeof msg.metadata === "object" && !Array.isArray(msg.metadata)
                ? msg.metadata
                : undefined;
            if (meta?.source === "shell") {
                const extractedCmd = extractShellCommandFromSyntheticText(msg.text);
                const command = typeof meta.command === "string" && meta.command.trim().length > 0
                    ? meta.command
                    : extractedCmd.length > 0
                        ? extractedCmd
                        : typeof msg.description === "string" && msg.description.trim().length > 0
                            ? msg.description
                            : "";
                const shellState = meta.state ?? meta.status;
                const completedOk = shellState === "completed" &&
                    (meta.exit === 0 || meta.exit === undefined);
                const mappedStatus = shellState === "running"
                    ? "running"
                    : completedOk
                        ? "completed"
                        : "error";
                normalized.push({
                    info: { id, role: "assistant" },
                    parts: [{
                            type: "tool",
                            tool: "shell",
                            name: "shell",
                            callID: typeof meta.shellID === "string" ? meta.shellID : id,
                            state: {
                                status: mappedStatus,
                                input: { command },
                                output: msg.text,
                                metadata: meta,
                                ...(meta.exit !== undefined ? { exitCode: meta.exit } : {}),
                            },
                        }],
                });
                continue;
            }
            if (meta?.source === "codemode" ||
                meta?.source === "image" ||
                meta?.source === "video" ||
                typeof meta?.jobID === "string") {
                const jobState = meta.state ?? meta.status;
                const jobStatus = jobState === "running"
                    ? "running"
                    : jobState === "error" || jobState === "failed" || jobState === "cancelled"
                        ? "error"
                        : "completed";
                const toolName = meta.source === "image"
                    ? "generate_image"
                    : meta.source === "video"
                        ? "generate_video"
                        : "execute";
                normalized.push({
                    info: { id, role: "assistant" },
                    parts: [{
                            type: "tool",
                            tool: toolName,
                            name: toolName,
                            callID: typeof meta.jobID === "string" ? meta.jobID : id,
                            state: {
                                status: jobStatus,
                                input: {},
                                output: msg.text,
                                metadata: { ...meta, status: jobStatus },
                            },
                        }],
                });
                continue;
            }
            normalized.push({
                info: { id, role: "user" },
                parts: [{
                        type: "text",
                        text: msg.text,
                        synthetic: true,
                        ...(meta ? { metadata: meta } : {}),
                    }],
            });
            continue;
        }
        if (type === "system" && typeof msg.text === "string") {
            normalized.push({
                info: { id, role: "system" },
                parts: [{ type: "text", text: msg.text }],
            });
            continue;
        }
        if (type === "assistant" && Array.isArray(msg.content)) {
            const parts = msg.content.flatMap(normalizeV2AssistantParts);
            normalized.push({
                info: {
                    id,
                    role: "assistant",
                    ...(typeof msg.agent === "string" ? { agent: msg.agent } : {}),
                },
                parts,
            });
            continue;
        }
        if (type === "shell" && typeof msg.command === "string") {
            const shellOutput = msg.output && typeof msg.output === "object"
                ? msg.output.output
                : undefined;
            const isRunning = msg.status === "running";
            const exitedOk = msg.status === "exited" && (msg.exit === 0 || msg.exit === undefined);
            normalized.push({
                info: { id, role: "assistant" },
                parts: [{
                        type: "tool",
                        tool: "shell",
                        name: "shell",
                        callID: typeof msg.shellID === "string" ? msg.shellID : id,
                        state: {
                            status: isRunning ? "running" : exitedOk ? "completed" : "error",
                            input: { command: msg.command },
                            metadata: {
                                ...(typeof msg.status === "string" ? { status: msg.status } : {}),
                                ...(typeof msg.shellID === "string" ? { shellID: msg.shellID } : {}),
                            },
                            ...(typeof shellOutput === "string" ? { output: shellOutput } : {}),
                            ...(msg.exit !== undefined ? { exitCode: msg.exit } : {}),
                        },
                    }],
            });
            continue;
        }
        if (type === "agent-switched" && typeof msg.agent === "string") {
            normalized.push({
                info: { id, role: "assistant", agent: msg.agent },
                parts: [],
            });
        }
    }
    return normalized;
}
const MAX_SUBAGENT_HANDOFF_ROUNDS = 6;
const FOREGROUND_HANDOFF_TTL_MS = 5 * 60_000;
const MAX_IDLE_LEASE_DURATION_MS = 10 * 60_000;
const activeRemediationLeases = new Map();
function disposeRemediationLeaseEntry(entry) {
    if (entry.heartbeat !== undefined)
        clearInterval(entry.heartbeat);
    try {
        entry.release();
    }
    catch { }
}
/** Returns undefined when the mesh is at lease capacity; callers must then skip remediation. */
function tryAcquireSessionLease(input, directory) {
    try {
        return acquireSessionLease(input);
    }
    catch (error) {
        if (!(error instanceof MeshLeaseCapacityError))
            throw error;
        recordGuardianEvent({ kind: "inspection-error", session: sessionFingerprint(input.sessionID), rules: ["engine-inspection-failed"] }, directory);
        return undefined;
    }
}
function setRemediationLeaseForSession(sessionID, release, options) {
    const existing = activeRemediationLeases.get(sessionID);
    if (existing && existing.release !== release) {
        activeRemediationLeases.delete(sessionID);
        disposeRemediationLeaseEntry(existing);
    }
    const ttlMs = options?.ttlMs ?? 45_000;
    const maxDurationMs = options?.maxDurationMs ?? MAX_IDLE_LEASE_DURATION_MS;
    const leaseToken = options?.leaseToken;
    const startedAt = Date.now();
    const heartbeat = setInterval(() => {
        if (Date.now() - startedAt >= maxDurationMs) {
            releaseRemediationLeaseForSession(sessionID, options?.instanceId, leaseToken);
            return;
        }
        const renewed = renewSessionLease({
            sessionID,
            owner: "opencode-guardian",
            kind: "active_remediation",
            ttlMs,
            ...(leaseToken !== undefined ? { leaseToken } : {}),
        });
        if (!renewed) {
            releaseRemediationLeaseForSession(sessionID, options?.instanceId, leaseToken);
        }
    }, Math.max(50, Math.floor(ttlMs / 3)));
    heartbeat.unref?.();
    activeRemediationLeases.delete(sessionID);
    activeRemediationLeases.set(sessionID, {
        release,
        heartbeat,
        ...(options?.instanceId !== undefined ? { instanceId: options.instanceId } : {}),
        ...(leaseToken !== undefined ? { leaseToken } : {}),
    });
    while (activeRemediationLeases.size > 512) {
        const oldest = activeRemediationLeases.keys().next().value;
        if (oldest === undefined)
            break;
        const oldEntry = activeRemediationLeases.get(oldest);
        activeRemediationLeases.delete(oldest);
        if (oldEntry)
            disposeRemediationLeaseEntry(oldEntry);
    }
}
function releaseRemediationLeaseForSession(sessionID, ownerInstanceId, expectedLeaseToken) {
    const existing = activeRemediationLeases.get(sessionID);
    if (!existing)
        return;
    if (ownerInstanceId !== undefined && existing.instanceId !== ownerInstanceId)
        return;
    if (expectedLeaseToken !== undefined && existing.leaseToken !== expectedLeaseToken)
        return;
    activeRemediationLeases.delete(sessionID);
    disposeRemediationLeaseEntry(existing);
}
function pruneExpiredForegroundHandoffs(handoffs, sessionID, now = Date.now()) {
    const active = handoffs.get(sessionID);
    if (!active)
        return undefined;
    for (const [callID, timestamp] of active.entries()) {
        if (now - timestamp > FOREGROUND_HANDOFF_TTL_MS) {
            active.delete(callID);
        }
    }
    if (active.size === 0) {
        handoffs.delete(sessionID);
        return undefined;
    }
    return active;
}
function markForegroundHandoff(handoffs, sessionID, callID, now = Date.now()) {
    const active = pruneExpiredForegroundHandoffs(handoffs, sessionID, now) ?? new Map();
    active.set(callID, now);
    handoffs.delete(sessionID);
    handoffs.set(sessionID, active);
    while (handoffs.size > 512) {
        const oldest = handoffs.keys().next().value;
        if (oldest === undefined)
            break;
        handoffs.delete(oldest);
    }
}
function clearForegroundHandoff(handoffs, sessionID, callID) {
    const active = handoffs.get(sessionID);
    if (!active)
        return;
    active.delete(callID);
    if (active.size === 0)
        handoffs.delete(sessionID);
}
function hasForegroundHandoff(handoffs, sessionID, now = Date.now()) {
    if (!sessionID)
        return false;
    const active = pruneExpiredForegroundHandoffs(handoffs, sessionID, now);
    return Boolean(active && active.size > 0);
}
function latestAssistantText(messages) {
    const assistant = messages.findLast((message) => message.info.role === "assistant");
    if (!assistant)
        return undefined;
    const text = (assistant.parts ?? [])
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text ?? "")
        .join("\n")
        .trim();
    return text || undefined;
}
const INTERVENTION_TRACKER = Symbol("opencode-guardian.intervention-tracker");
function createTrackedToastNotifier(base) {
    const remainingCleanTurns = new Map();
    const tracker = {
        noteHumanPrompt(sessionID) {
            if (remainingCleanTurns.has(sessionID)) {
                remainingCleanTurns.delete(sessionID);
                base.clear?.(sessionID);
            }
        },
        recordOutcome(sessionID, result, findingsCount, toastNotifier) {
            if (result.remediationStatus === "verified") {
                if (findingsCount === 0) {
                    remainingCleanTurns.delete(sessionID);
                }
                return;
            }
            if (findingsCount > 0 ||
                result.decision === "block" ||
                result.remediationStatus === "failed" ||
                result.remediationStatus === "unverified") {
                if (remainingCleanTurns.has(sessionID) && (remainingCleanTurns.get(sessionID) ?? 0) < 1) {
                    remainingCleanTurns.set(sessionID, 1);
                }
                return;
            }
            if (result.results.length === 0)
                return;
            const remaining = remainingCleanTurns.get(sessionID);
            if (remaining === undefined)
                return;
            if (remaining <= 1) {
                remainingCleanTurns.delete(sessionID);
                toastNotifier?.clear?.(sessionID);
            }
            else {
                remainingCleanTurns.set(sessionID, remaining - 1);
            }
        },
        forget(sessionID) {
            remainingCleanTurns.delete(sessionID);
        },
    };
    return {
        notify(input) {
            if (typeof input.sessionID === "string" && input.sessionID.length > 0) {
                const requiredCleanTurns = input.kind === "stream-interrupt-requested" || input.kind === "preflight-blocked"
                    ? 2
                    : 1;
                remainingCleanTurns.delete(input.sessionID);
                remainingCleanTurns.set(input.sessionID, requiredCleanTurns);
                while (remainingCleanTurns.size > 512) {
                    const oldest = remainingCleanTurns.keys().next().value;
                    if (oldest === undefined)
                        break;
                    remainingCleanTurns.delete(oldest);
                }
            }
            base.notify(input);
        },
        clear(sessionID) {
            remainingCleanTurns.delete(sessionID);
            base.clear?.(sessionID);
        },
        [INTERVENTION_TRACKER]: tracker,
    };
}
function buildInterventionDetails(results) {
    const details = [];
    for (const item of results) {
        for (const finding of item.findings) {
            details.push({
                ruleId: finding.ruleId || item.ruleId,
                ...(finding.pattern ? { pattern: finding.pattern } : {}),
                ...(finding.description ? { description: finding.description } : {}),
                ...(finding.filePath ? { filePath: finding.filePath } : {}),
                ...(finding.confidence ? { confidence: finding.confidence } : {}),
            });
        }
    }
    return details;
}
const PROSE_ONLY_REMEDIATION_RULES = new Set([
    "task/instruction-fidelity",
    "discipline/no-apology",
    "discipline/no-evasion",
]);
function shouldRetainUnverifiedRemediationIntervention(pendingRules, findingsCount) {
    if (findingsCount > 0)
        return true;
    return pendingRules.some((rule) => !PROSE_ONLY_REMEDIATION_RULES.has(rule));
}
function recordInspectionOutcome(result, sessionID, directory, toastNotifier) {
    const findings = result.results.filter((item) => item.findings.length > 0);
    // Only completed, non-duplicate rule evaluations count toward Inspected.
    if (result.results.length > 0) {
        recordGuardianEvent({
            kind: "post-inspected",
            session: sessionFingerprint(sessionID),
        }, directory);
    }
    let retainUnverifiedIntervention = false;
    if (result.remediationStatus === "verified") {
        clearOwnMeshIntervention(sessionID);
        toastNotifier?.clear?.(sessionID);
        const verifiedRules = result.pendingRemediationRules?.length
            ? result.pendingRemediationRules
            : ["remediation-verified"];
        recordGuardianEvent({
            kind: "remediation-verified",
            session: sessionFingerprint(sessionID),
            rules: verifiedRules,
            reasons: verifiedRules.map((rule) => ({ rule, code: "remediation-verified" })),
        }, directory);
    }
    else if (result.remediationStatus === "unverified") {
        const unverifiedRules = result.pendingRemediationRules?.length
            ? result.pendingRemediationRules
            : ["remediation-unverified"];
        recordGuardianEvent({
            kind: "remediation-unverified",
            session: sessionFingerprint(sessionID),
            rules: result.pendingRemediationRules ?? [],
        }, directory);
        retainUnverifiedIntervention = shouldRetainUnverifiedRemediationIntervention(unverifiedRules, findings.length);
        if (retainUnverifiedIntervention) {
            // Keep an active mesh intervention so sibling orchestrators do not silently
            // mark a task done while a code/verification remediation remains unverified.
            recordMeshIntervention({
                sessionID,
                directory,
                owner: "opencode-guardian",
                kind: "post-remediation",
                ruleIds: unverifiedRules,
                deterministic: false,
                active: true,
                updatedAt: Date.now(),
            });
        }
    }
    else if (result.remediationStatus === "failed") {
        const failedRules = result.pendingRemediationRules?.length
            ? result.pendingRemediationRules
            : ["remediation-failed"];
        recordGuardianEvent({
            kind: "remediation-failed",
            session: sessionFingerprint(sessionID),
            rules: failedRules,
            reasons: failedRules.map((rule) => ({ rule, code: "remediation-failed" })),
        }, directory);
        // Keep an active mesh intervention so sibling orchestrators do not silently
        // mark the child task as `done` after remediation failed.
        recordMeshIntervention({
            sessionID,
            directory,
            owner: "opencode-guardian",
            kind: "post-remediation",
            ruleIds: failedRules,
            deterministic: false,
            active: true,
            updatedAt: Date.now(),
        });
    }
    if (result.results.length > 0 &&
        result.decision === "pass" &&
        result.remediationStatus !== "failed" &&
        !retainUnverifiedIntervention) {
        clearOwnMeshIntervention(sessionID);
    }
    if (findings.length && !(result.decision === "block" && result.combinedRemediationPrompt)) {
        recordGuardianEvent({
            kind: "post-warning",
            session: sessionFingerprint(sessionID),
            rules: findings.map((item) => item.ruleId),
            reasons: auditReasons(findings),
        }, directory);
        toastNotifier?.notify({
            kind: "warning",
            ruleIds: findings.map((item) => item.ruleId),
            details: buildInterventionDetails(findings),
            sessionID,
        });
    }
    toastNotifier?.[INTERVENTION_TRACKER]?.recordOutcome(sessionID, result, findings.length, toastNotifier);
    return findings;
}
export async function finalizeSubagentHandoff(input) {
    let remediated = false;
    for (let round = 0; round < MAX_SUBAGENT_HANDOFF_ROUNDS; round++) {
        if (input.signal?.aborted) {
            throw new Error("[opencode-guardian handoff] plugin teardown interrupted subagent finalization.");
        }
        // Re-evaluate capability on every round so mid-handoff permission/agent revocations
        // immediately block subsequent autonomous remediation dispatches (cache-backed when unchanged).
        let resolvedCapability;
        if (input.resolveCapability) {
            try {
                resolvedCapability = await input.resolveCapability();
            }
            catch {
                resolvedCapability = {
                    capability: "unknown",
                    evidence: { agentName: input.agentName, reasons: ["capability resolution failed"] },
                };
            }
        }
        const agentCapability = resolvedCapability?.capability ?? "unknown";
        let messages;
        try {
            messages = await input.fetchMessages();
        }
        catch {
            recordGuardianEvent({
                kind: "inspection-error",
                session: sessionFingerprint(input.sessionID),
                rules: ["message-fetch-failed"],
                reasons: [{ rule: "message-fetch-failed", code: "message-fetch-failed" }],
            }, input.directory);
            throw new Error("[opencode-guardian handoff] could not read the subagent result.");
        }
        let result;
        try {
            result = await input.engine.inspect(input.sessionID, input.directory, messages, input.snapshots?.(), { isSubagent: true, agentCapability });
        }
        catch {
            recordGuardianEvent({
                kind: "inspection-error",
                session: sessionFingerprint(input.sessionID),
                rules: ["engine-inspection-failed"],
                reasons: [{ rule: "engine-inspection-failed", code: "engine-inspection-failed" }],
            }, input.directory);
            throw new Error("[opencode-guardian handoff] subagent inspection failed.");
        }
        const findings = recordInspectionOutcome(result, input.sessionID, input.directory, input.toastNotifier);
        if (result.decision === "block" && result.combinedRemediationPrompt) {
            if (agentCapability !== "write-allowed") {
                result.rollback?.();
                return latestAssistantText(messages);
            }
            if (getBlockingSessionLease(input.sessionID, "active_remediation", "opencode-guardian")) {
                result.rollback?.();
                return latestAssistantText(messages);
            }
            if (round === MAX_SUBAGENT_HANDOFF_ROUNDS - 1) {
                result.rollback?.();
                clearOwnMeshIntervention(input.sessionID);
                throw new Error("[opencode-guardian handoff] remediation did not converge before the safety limit.");
            }
            const leaseTtlMs = typeof input.leaseTtlMs === "number" && Number.isFinite(input.leaseTtlMs) && input.leaseTtlMs > 0
                ? input.leaseTtlMs
                : 45_000;
            const remediationTimeoutMs = typeof input.remediationTimeoutMs === "number" && Number.isFinite(input.remediationTimeoutMs) && input.remediationTimeoutMs > 0
                ? input.remediationTimeoutMs
                : 10 * 60_000;
            const releaseRemediationLease = tryAcquireSessionLease({
                sessionID: input.sessionID,
                owner: "opencode-guardian",
                kind: "active_remediation",
                ttlMs: leaseTtlMs,
                reason: "guardian-subagent-remediation",
            }, input.directory);
            if (!releaseRemediationLease) {
                result.rollback?.();
                recordMeshIntervention({
                    sessionID: input.sessionID,
                    directory: input.directory,
                    owner: "opencode-guardian",
                    kind: "post-remediation",
                    ruleIds: findings.map((item) => item.ruleId),
                    deterministic: true,
                    active: true,
                    updatedAt: Date.now(),
                });
                throw new Error("[opencode-guardian handoff] remediation lease capacity exhausted; subagent result withheld.");
            }
            const heartbeatMs = Math.max(30, Math.floor(leaseTtlMs / 3));
            const leaseHeartbeat = setInterval(() => {
                if (input.signal?.aborted)
                    return;
                const renewed = renewSessionLease({
                    sessionID: input.sessionID,
                    owner: "opencode-guardian",
                    kind: "active_remediation",
                    ttlMs: leaseTtlMs,
                    leaseToken: releaseRemediationLease.leaseToken,
                });
                if (!renewed) {
                    clearInterval(leaseHeartbeat);
                }
            }, heartbeatMs);
            leaseHeartbeat.unref?.();
            recordMeshIntervention({
                sessionID: input.sessionID,
                directory: input.directory,
                owner: "opencode-guardian",
                kind: "post-remediation",
                ruleIds: findings.map((item) => item.ruleId),
                deterministic: true,
                active: true,
                updatedAt: Date.now(),
                message: "guardian-subagent-remediation",
            });
            let deadlineTimer;
            let onAbortHandler;
            let settled = false;
            const awaitInterruptGrace = async () => {
                if (!input.interrupt)
                    return;
                let graceTimer;
                try {
                    await Promise.race([
                        Promise.resolve().then(() => input.interrupt?.()).catch(() => { }),
                        new Promise((r) => {
                            graceTimer = setTimeout(r, 500);
                        }),
                    ]);
                }
                finally {
                    if (graceTimer !== undefined)
                        clearTimeout(graceTimer);
                }
            };
            try {
                if (input.signal?.aborted) {
                    throw new Error("[opencode-guardian handoff] plugin teardown interrupted subagent remediation.");
                }
                const waitPromise = Promise.resolve().then(() => input.sendAndWait(result.combinedRemediationPrompt));
                waitPromise.catch(() => { });
                const guardedWait = new Promise((resolve, reject) => {
                    deadlineTimer = setTimeout(() => {
                        if (settled)
                            return;
                        settled = true;
                        void awaitInterruptGrace().finally(() => {
                            reject(new Error("[opencode-guardian handoff] subagent remediation exceeded deadline."));
                        });
                    }, remediationTimeoutMs);
                    onAbortHandler = () => {
                        if (settled)
                            return;
                        settled = true;
                        void awaitInterruptGrace().finally(() => {
                            reject(new Error("[opencode-guardian handoff] plugin teardown interrupted subagent remediation."));
                        });
                    };
                    if (input.signal?.aborted) {
                        onAbortHandler();
                        return;
                    }
                    input.signal?.addEventListener("abort", onAbortHandler, { once: true });
                    waitPromise.then(() => {
                        if (settled)
                            return;
                        settled = true;
                        resolve();
                    }, (err) => {
                        if (settled)
                            return;
                        settled = true;
                        reject(err);
                    });
                });
                await guardedWait;
                remediated = true;
                input.onRemediated?.();
                recordGuardianEvent({
                    kind: "post-remediation",
                    session: sessionFingerprint(input.sessionID),
                    rules: findings.map((item) => item.ruleId),
                    reasons: auditReasons(findings),
                }, input.directory);
                input.toastNotifier?.notify({
                    kind: "remediation",
                    ruleIds: findings.map((item) => item.ruleId),
                    details: buildInterventionDetails(findings),
                    sessionID: input.sessionID,
                });
            }
            catch {
                result.rollback?.();
                clearOwnMeshIntervention(input.sessionID);
                recordGuardianEvent({
                    kind: "inspection-error",
                    session: sessionFingerprint(input.sessionID),
                    rules: ["prompt-delivery-failed"],
                    reasons: [{ rule: "prompt-delivery-failed", code: "prompt-delivery-failed" }],
                }, input.directory);
                throw new Error("[opencode-guardian handoff] could not complete subagent remediation.");
            }
            finally {
                clearInterval(leaseHeartbeat);
                if (deadlineTimer !== undefined)
                    clearTimeout(deadlineTimer);
                if (onAbortHandler && input.signal) {
                    input.signal.removeEventListener("abort", onAbortHandler);
                }
                releaseRemediationLease();
            }
            continue;
        }
        if (result.remediationStatus === "failed") {
            clearOwnMeshIntervention(input.sessionID);
            throw new Error("[opencode-guardian handoff] unresolved Guardian findings; subagent result withheld.");
        }
        const latest = latestAssistantText(messages);
        if (remediated && !latest) {
            clearOwnMeshIntervention(input.sessionID);
            throw new Error("[opencode-guardian handoff] remediated subagent produced no final text result.");
        }
        return latest;
    }
    clearOwnMeshIntervention(input.sessionID);
    throw new Error("[opencode-guardian handoff] subagent finalization exceeded its bounded loop.");
}
function isPersistentRecord(value) {
    return Boolean(value && typeof value === "object" && value.persistent === true);
}
function stringIDs(...values) {
    return values.filter((value) => typeof value === "string" && value.length > 0);
}
/** Only host shells may declare `persistent`; MCP metadata is untrusted. */
function isNativeShellTool(tool) {
    return tool === "shell" || tool === "bash" || tool === "tools.shell" || tool === "tools.bash";
}
/** A Code Mode callID is shared between jobs, so it identifies one only when no job identifier exists. */
function jobIdentifiers(rec, ...fallback) {
    const jobIDs = stringIDs(rec.jobID, rec.shellID);
    return jobIDs.length > 0 ? jobIDs : stringIDs(...fallback, rec.id, rec.callID);
}
function isPersistentJob(job, persistentIDs) {
    if (!job || typeof job !== "object")
        return false;
    const rec = job;
    if (isPersistentRecord(rec) || isPersistentRecord(rec.metadata) || isPersistentRecord(rec.input))
        return true;
    return jobIdentifiers(rec).some((id) => persistentIDs?.has(id));
}
function collectPersistentShellIDs(messages, into) {
    for (const msg of messages) {
        for (const part of msg.parts) {
            const toolName = typeof part.tool === "string" ? part.tool : typeof part.name === "string" ? part.name : "";
            if (part.type !== "tool" || !part.state || !isNativeShellTool(toolName))
                continue;
            const meta = part.state.metadata;
            if (!isPersistentRecord(part.state.input) && !isPersistentRecord(meta))
                continue;
            for (const id of stringIDs(part.callID, meta?.jobID, meta?.shellID))
                into.add(id);
        }
    }
    return into;
}
function isPersistentShellPart(part, persistentIDs) {
    const meta = part.state?.metadata;
    const jobIDs = stringIDs(meta?.jobID, meta?.shellID);
    if (jobIDs.some((id) => persistentIDs.has(id)))
        return true;
    const toolName = typeof part.tool === "string" ? part.tool : typeof part.name === "string" ? part.name : "";
    if (!isNativeShellTool(toolName))
        return false;
    if (isPersistentRecord(part.state?.input) || isPersistentRecord(meta))
        return true;
    // Code Mode inner calls can share a callID with their parent; prefer job identifiers.
    return jobIDs.length === 0 && typeof part.callID === "string" && persistentIDs.has(part.callID);
}
export function hasUnfinishedBackgroundTool(messages, persistentShellIDs) {
    const persistentIDs = collectPersistentShellIDs(messages, new Set(persistentShellIDs));
    const lastHumanIdx = messages.findLastIndex((msg) => msg.info.role === "user" &&
        msg.parts.some((p) => p.type === "text" &&
            typeof p.text === "string" &&
            p.synthetic !== true &&
            p.ignored !== true &&
            p.text.trim().length > 0));
    const turn = lastHumanIdx >= 0 ? messages.slice(lastHumanIdx) : messages;
    const activeIDs = new Set();
    let anonymousRunning = 0;
    for (const msg of turn) {
        for (const part of msg.parts) {
            // OpenCode V2 background subagent completion notices arrive as synthetic
            // user text messages with metadata: { source: "subagent", childID, state }.
            if (part.type === "text" && part.synthetic === true) {
                const rawMeta = part.metadata;
                const meta = rawMeta && typeof rawMeta === "object" && !Array.isArray(rawMeta)
                    ? rawMeta
                    : undefined;
                if (meta?.source === "subagent") {
                    const childID = typeof meta.childID === "string" && meta.childID.length > 0
                        ? meta.childID
                        : typeof meta.childSessionID === "string" && meta.childSessionID.length > 0
                            ? meta.childSessionID
                            : typeof meta.sessionID === "string" && meta.sessionID.length > 0
                                ? meta.sessionID
                                : undefined;
                    const subState = meta.state ?? meta.status;
                    if (childID) {
                        if (subState === "running") {
                            activeIDs.add(childID);
                        }
                        else {
                            activeIDs.delete(childID);
                        }
                    }
                }
                continue;
            }
            if (part.type !== "tool" || !part.state)
                continue;
            const meta = part.state.metadata;
            const outputText = typeof part.state.output === "string" ? part.state.output : "";
            const toolName = typeof part.tool === "string"
                ? part.tool
                : typeof part.name === "string"
                    ? part.name
                    : undefined;
            const isSubagentTool = toolName === "subagent";
            const subagentChildID = isSubagentTool
                ? (typeof meta?.childSessionID === "string" && meta.childSessionID.length > 0
                    ? meta.childSessionID
                    : typeof meta?.childID === "string" && meta.childID.length > 0
                        ? meta.childID
                        : typeof meta?.sessionID === "string" && meta.sessionID.length > 0
                            ? meta.sessionID
                            : undefined)
                : undefined;
            const shellID = typeof meta?.shellID === "string" ? meta.shellID : undefined;
            const jobID = typeof meta?.jobID === "string" ? meta.jobID : undefined;
            const id = subagentChildID ??
                shellID ??
                jobID ??
                (typeof part.callID === "string" ? part.callID : undefined);
            // Dev servers and daemons never finish, so they must not hold the turn open.
            if (isPersistentShellPart(part, persistentIDs)) {
                if (id)
                    activeIDs.delete(id);
                continue;
            }
            const isMovedToBackground = /(?:^|\n)(?:Command|Execution)\s+moved to the background\b/i.test(outputText) ||
                /(?:^|\n)The (?:command|execution) did not finish within its timeout\b[\s\S]*\bmoved to the background\b/i.test(outputText) ||
                /\bmoved to the background\s*\(job\b/i.test(outputText);
            const isPendingJobID = Boolean(jobID) &&
                meta?.status !== "completed" &&
                meta?.state !== "completed" &&
                meta?.source === undefined;
            const isRunning = part.state.status === "running" ||
                meta?.status === "running" ||
                meta?.state === "running" ||
                isMovedToBackground ||
                isPendingJobID;
            if (isRunning) {
                if (id)
                    activeIDs.add(id);
                else
                    anonymousRunning += 1;
            }
            else if (id && (part.state.status === "completed" || part.state.status === "error")) {
                activeIDs.delete(id);
            }
        }
    }
    return anonymousRunning > 0 || activeIDs.size > 0;
}
/**
 * Common handler to process session.idle events in OpenCode V2.
 */
async function handleSessionIdle(sessionID, directory, fetchMessages, sendPrompt, engine, snapshots, signal, isSubagent, resolveCapability, toastNotifier, ownerInstanceId, persistentShellIDs) {
    let stage = "message-fetch";
    let acquiredLeaseToken;
    try {
        if (signal?.aborted)
            return false;
        if (getBlockingSessionLease(sessionID, "active_remediation", "opencode-guardian")) {
            return false;
        }
        const messages = await fetchMessages();
        if (signal?.aborted)
            return false;
        if (hasUnfinishedBackgroundTool(messages, persistentShellIDs?.()))
            return false;
        const lastAssistantID = messages.findLast((m) => m.info.role === "assistant")?.info.id;
        if (lastAssistantID && wasMessageInspectedInProcess(sessionID, lastAssistantID)) {
            return false;
        }
        stage = "engine-inspect";
        // Unknown topology is not permission to treat a session as root. Fail safe
        // as a non-self-remediating child until the host proves parent/root state.
        const effectiveIsSubagent = isSubagent ?? true;
        let resolvedCapability;
        if (effectiveIsSubagent && resolveCapability) {
            try {
                resolvedCapability = await resolveCapability();
            }
            catch {
                resolvedCapability = {
                    capability: "unknown",
                    evidence: { reasons: ["capability resolution failed"] },
                };
            }
        }
        if (signal?.aborted)
            return false;
        const agentCapability = resolvedCapability?.capability ?? (effectiveIsSubagent ? "unknown" : undefined);
        const result = await engine.inspect(sessionID, directory, messages, snapshots, { isSubagent: effectiveIsSubagent, ...(agentCapability ? { agentCapability } : {}) });
        if (signal?.aborted) {
            result.rollback?.();
            return false;
        }
        const rollbackProcessInspect = lastAssistantID && result.results.length > 0
            ? recordMessageInspectedInProcess(sessionID, lastAssistantID, directory)
            : undefined;
        const findings = recordInspectionOutcome(result, sessionID, directory, toastNotifier);
        if (result.decision === "block") {
            if (!result.combinedRemediationPrompt ||
                (effectiveIsSubagent && agentCapability !== "write-allowed")) {
                // Surface blocking findings from read-only / non-writable subagents to
                // sibling mesh orchestrators without injecting self-remediation prompts.
                if (findings.length > 0) {
                    recordMeshIntervention({
                        sessionID,
                        directory,
                        owner: "opencode-guardian",
                        kind: "post-warning",
                        ruleIds: findings.map((item) => item.ruleId),
                        deterministic: false,
                        active: true,
                        updatedAt: Date.now(),
                    });
                }
                releaseRemediationLeaseForSession(sessionID, ownerInstanceId);
                return result.results.length > 0;
            }
            stage = "prompt-send";
            recordMeshIntervention({
                sessionID,
                directory,
                owner: "opencode-guardian",
                kind: "post-remediation",
                ruleIds: findings.map((item) => item.ruleId),
                deterministic: false,
                active: true,
                updatedAt: Date.now(),
            });
            releaseRemediationLeaseForSession(sessionID, ownerInstanceId);
            const releaseRemediationLease = tryAcquireSessionLease({
                sessionID,
                owner: "opencode-guardian",
                kind: "active_remediation",
                ttlMs: 45_000,
                reason: "guardian-remediation",
            }, directory);
            if (!releaseRemediationLease) {
                result.rollback?.();
                rollbackProcessInspect?.();
                clearOwnMeshIntervention(sessionID);
                return false;
            }
            acquiredLeaseToken = releaseRemediationLease.leaseToken;
            setRemediationLeaseForSession(sessionID, releaseRemediationLease, {
                ...(ownerInstanceId !== undefined ? { instanceId: ownerInstanceId } : {}),
                ttlMs: 45_000,
                leaseToken: acquiredLeaseToken,
            });
            try {
                if (signal?.aborted) {
                    releaseRemediationLeaseForSession(sessionID, ownerInstanceId, acquiredLeaseToken);
                    result.rollback?.();
                    rollbackProcessInspect?.();
                    clearOwnMeshIntervention(sessionID);
                    return false;
                }
                await sendPrompt(result.combinedRemediationPrompt);
                if (signal?.aborted) {
                    releaseRemediationLeaseForSession(sessionID, ownerInstanceId, acquiredLeaseToken);
                    return false;
                }
                recordGuardianEvent({ kind: "post-remediation", session: sessionFingerprint(sessionID), rules: findings.map((item) => item.ruleId), reasons: auditReasons(findings) }, directory);
                toastNotifier?.notify({
                    kind: "remediation",
                    ruleIds: findings.map((item) => item.ruleId),
                    details: buildInterventionDetails(findings),
                    sessionID,
                });
            }
            catch (promptError) {
                releaseRemediationLeaseForSession(sessionID, ownerInstanceId, acquiredLeaseToken);
                result.rollback?.();
                rollbackProcessInspect?.();
                clearOwnMeshIntervention(sessionID);
                throw promptError;
            }
        }
        else if (result.results.length > 0) {
            releaseRemediationLeaseForSession(sessionID, ownerInstanceId);
        }
        return result.results.length > 0;
    }
    catch {
        if (acquiredLeaseToken !== undefined) {
            releaseRemediationLeaseForSession(sessionID, ownerInstanceId, acquiredLeaseToken);
        }
        if (signal?.aborted)
            return false;
        const errorCode = stage === "message-fetch"
            ? "message-fetch-failed"
            : stage === "prompt-send"
                ? "prompt-delivery-failed"
                : "engine-inspection-failed";
        recordGuardianEvent({
            kind: "inspection-error",
            session: sessionFingerprint(sessionID),
            rules: [errorCode],
            reasons: [{ rule: errorCode, code: errorCode }],
        }, directory);
        return false;
        // Error objects may contain private paths and disrupt the interactive TUI.
        // The redacted inspection-error event above is the only diagnostic.
    }
}
/** Clears only Guardian's own record; hi-mesh v1 clears by session without an owner filter. */
function clearOwnMeshIntervention(sessionID) {
    const latest = getLatestMeshIntervention(sessionID);
    if (latest && latest.owner !== "opencode-guardian")
        return;
    const clear = clearMeshIntervention;
    clear(sessionID, "opencode-guardian");
}
/** Records only recognized shell/file calls and a rule code, never raw commands. */
function inspectPreflight(tool, args, sessionID, directory, additionalTools = [], toastNotifier, mode = "strict", secretOptions) {
    if (!isShellExecutionTool(tool, additionalTools) && !isFileMutationTool(tool) && !isProcessStartTool(tool))
        return;
    const finding = evaluatePreflight(tool, args, additionalTools, mode, secretOptions);
    const session = sessionFingerprint(sessionID);
    const safeTool = extractToolAction(tool);
    recordGuardianEvent({
        kind: finding ? "preflight-blocked" : "preflight-allowed",
        ...(session ? { session } : {}),
        ...(safeTool ? { tool: safeTool } : {}),
        ...(finding ? { rules: [finding] } : {}),
    }, directory);
    if (finding) {
        if (sessionID) {
            recordMeshIntervention({
                sessionID,
                directory: directory ?? "",
                owner: "opencode-guardian",
                kind: "preflight-blocked",
                ruleIds: [finding],
                deterministic: true,
                active: true,
                updatedAt: Date.now(),
            });
        }
        toastNotifier?.notify({
            kind: "preflight-blocked",
            ruleId: finding,
            ...(safeTool ? { tool: safeTool } : {}),
            ...(sessionID ? { sessionID } : {}),
        });
        throw new GuardianPreflightError(finding);
    }
    if (sessionID && getLatestMeshIntervention(sessionID)?.kind === "preflight-blocked") {
        clearOwnMeshIntervention(sessionID);
    }
}
function realpathLoose(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        return fs.realpathSync(resolved);
    }
    catch {
        return resolved;
    }
}
function isSameOrSubdirectory(candidateDir, baseDir) {
    const candidate = realpathLoose(candidateDir);
    const base = realpathLoose(baseDir);
    return candidate === base || candidate.startsWith(base + path.sep);
}
function isProjectLocalPluginInstall(dir) {
    return (fs.existsSync(path.join(dir, ".opencode", "plugins", "opencode-guardian")) ||
        fs.existsSync(path.join(dir, ".opencode", "plugin", "opencode-guardian")) ||
        fs.existsSync(path.join(dir, ".opencode", "node_modules", "opencode-guardian")));
}
function globalOpenCodeConfigDir() {
    if (process.env.OPENCODE_CONFIG_DIR && process.env.OPENCODE_CONFIG_DIR.trim()) {
        return path.resolve(process.env.OPENCODE_CONFIG_DIR);
    }
    if (process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.trim()) {
        return path.join(path.resolve(process.env.XDG_CONFIG_HOME), "opencode");
    }
    return path.join(os.homedir(), ".config", "opencode");
}
function openCodeConfigMentionsGuardian(dir) {
    const MAX_BYTES = 256 * 1024;
    for (const name of ["opencode.json", "opencode.jsonc"]) {
        const candidate = path.join(dir, name);
        let fd;
        try {
            fd = fs.openSync(candidate, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
            const stat = fs.fstatSync(fd);
            if (!stat.isFile() || stat.size > MAX_BYTES)
                continue;
            const buf = Buffer.alloc(stat.size);
            const read = fs.readSync(fd, buf, 0, stat.size, 0);
            const raw = buf.toString("utf8", 0, read);
            if (raw.includes("opencode-guardian") && !raw.includes("-opencode-guardian")) {
                return true;
            }
        }
        catch {
            // Ignore missing, unreadable, symlinked, or non-regular config files.
        }
        finally {
            if (fd !== undefined) {
                try {
                    fs.closeSync(fd);
                }
                catch { }
            }
        }
    }
    return false;
}
function hasExplicitGuardianConfigOrInstall(dir) {
    return (fs.existsSync(path.join(dir, "opencode-guardian.json")) ||
        fs.existsSync(path.join(dir, ".opencode", "opencode-guardian.json")) ||
        fs.existsSync(path.join(dir, "opencode-guard.json")) ||
        fs.existsSync(path.join(dir, ".opencode", "opencode-guard.json")) ||
        isProjectLocalPluginInstall(dir) ||
        openCodeConfigMentionsGuardian(dir) ||
        openCodeConfigMentionsGuardian(path.join(dir, ".opencode")));
}
function hasGlobalGuardianInstall() {
    const globalDir = globalOpenCodeConfigDir();
    // opencode-guardian.json is not proof of a global install: the GUI writes it for any install.
    return (fs.existsSync(path.join(globalDir, "opencode-guard.json")) ||
        fs.existsSync(path.join(globalDir, "plugins", "opencode-guardian")) ||
        fs.existsSync(path.join(globalDir, "plugin", "opencode-guardian")) ||
        fs.existsSync(path.join(globalDir, "node_modules", "opencode-guardian")) ||
        openCodeConfigMentionsGuardian(globalDir));
}
function hasLocalProjectMarker(dir) {
    return (hasExplicitGuardianConfigOrInstall(dir) ||
        fs.existsSync(path.join(dir, ".opencode")) ||
        fs.existsSync(path.join(dir, ".git")));
}
function isDirectoryInGuardianScope(startupDirectory, targetDirectory) {
    if (!targetDirectory || isSameOrSubdirectory(targetDirectory, startupDirectory)) {
        return true;
    }
    if (hasExplicitGuardianConfigOrInstall(targetDirectory)) {
        return true;
    }
    if (isProjectLocalPluginInstall(startupDirectory)) {
        return false;
    }
    if (hasGlobalGuardianInstall()) {
        return true;
    }
    if (hasLocalProjectMarker(startupDirectory) || hasLocalProjectMarker(targetDirectory)) {
        return false;
    }
    return true;
}
const GUARDIAN_PROCESS_REGISTRY_SYMBOL = Symbol.for("opencode.guardian.runtime.v2");
const INFLIGHT_IDLE_TTL_MS = 60_000;
const MAX_TRACKED_PROCESS_SESSIONS = 512;
function getGuardianProcessRegistry() {
    const g = globalThis;
    let reg = g[GUARDIAN_PROCESS_REGISTRY_SYMBOL];
    if (!reg || typeof reg !== "object" || !(reg.activeInstances instanceof Map)) {
        reg = {
            nextInstanceId: 0,
            activeInstances: new Map(),
            inflightIdle: new Map(),
            inspectedMessages: new Map(),
        };
        g[GUARDIAN_PROCESS_REGISTRY_SYMBOL] = reg;
    }
    return reg;
}
function registerGuardianInstance(directory) {
    const reg = getGuardianProcessRegistry();
    const id = ++reg.nextInstanceId;
    const canonicalDir = realpathLoose(directory);
    reg.activeInstances.set(id, { id, directory, canonicalDir });
    return {
        id,
        canonicalDir,
        unregister: () => {
            reg.activeInstances.delete(id);
            for (const [sid, entry] of reg.inflightIdle.entries()) {
                if (entry.instanceId === id)
                    reg.inflightIdle.delete(sid);
            }
            let hasRemainingForDir = false;
            for (const inst of reg.activeInstances.values()) {
                if (inst.canonicalDir === canonicalDir) {
                    hasRemainingForDir = true;
                    break;
                }
            }
            if (!hasRemainingForDir) {
                for (const [sid, entry] of reg.inspectedMessages.entries()) {
                    if (entry.canonicalDir === canonicalDir) {
                        reg.inspectedMessages.delete(sid);
                    }
                }
            }
        },
    };
}
/**
 * Ensures exactly one active Guardian instance in a multi-location OpenCode
 * server process owns global event-stream work for a target directory.
 */
function isGuardianOwnerForDirectory(instanceId, startupDirectory, targetDirectory) {
    if (!isDirectoryInGuardianScope(startupDirectory, targetDirectory)) {
        return false;
    }
    const reg = getGuardianProcessRegistry();
    if (reg.activeInstances.size <= 1) {
        return true;
    }
    const canonicalTarget = realpathLoose(targetDirectory);
    // Tier 1: exact location match (newest active instance wins on reload overlap)
    let exactWinner = -1;
    for (const inst of reg.activeInstances.values()) {
        if (inst.canonicalDir === canonicalTarget && inst.id > exactWinner) {
            exactWinner = inst.id;
        }
    }
    if (exactWinner !== -1) {
        return instanceId === exactWinner;
    }
    // Tier 2: deepest enclosing parent location match
    let parentWinner = -1;
    let parentLen = -1;
    for (const inst of reg.activeInstances.values()) {
        if (isSameOrSubdirectory(canonicalTarget, inst.canonicalDir)) {
            const len = inst.canonicalDir.length;
            if (len > parentLen || (len === parentLen && inst.id > parentWinner)) {
                parentLen = len;
                parentWinner = inst.id;
            }
        }
    }
    if (parentWinner !== -1) {
        return instanceId === parentWinner;
    }
    // Tier 3: single deterministic fallback among global-scope instances
    let scopeWinner = -1;
    for (const inst of reg.activeInstances.values()) {
        if (isDirectoryInGuardianScope(inst.directory, targetDirectory) && inst.id > scopeWinner) {
            scopeWinner = inst.id;
        }
    }
    return scopeWinner === -1 || instanceId === scopeWinner;
}
function acquireProcessIdleSlot(sessionID, instanceId, signal) {
    const reg = getGuardianProcessRegistry();
    const now = Date.now();
    const existing = reg.inflightIdle.get(sessionID);
    if (existing && !existing.signal?.aborted && now - existing.startedAt < INFLIGHT_IDLE_TTL_MS) {
        return undefined;
    }
    const token = (reg.nextIdleSlotToken = (reg.nextIdleSlotToken ?? 0) + 1);
    reg.inflightIdle.delete(sessionID);
    reg.inflightIdle.set(sessionID, { instanceId, startedAt: now, token, ...(signal ? { signal } : {}) });
    while (reg.inflightIdle.size > MAX_TRACKED_PROCESS_SESSIONS) {
        const oldest = reg.inflightIdle.keys().next().value;
        if (oldest === undefined)
            break;
        reg.inflightIdle.delete(oldest);
    }
    return () => {
        const current = reg.inflightIdle.get(sessionID);
        if (current?.token === token) {
            reg.inflightIdle.delete(sessionID);
        }
    };
}
function wasMessageInspectedInProcess(sessionID, messageID) {
    return getGuardianProcessRegistry().inspectedMessages.get(sessionID)?.messageID === messageID;
}
function recordMessageInspectedInProcess(sessionID, messageID, directory) {
    const reg = getGuardianProcessRegistry();
    const previous = reg.inspectedMessages.get(sessionID);
    const canonicalDir = realpathLoose(directory);
    reg.inspectedMessages.delete(sessionID);
    reg.inspectedMessages.set(sessionID, { messageID, canonicalDir });
    while (reg.inspectedMessages.size > MAX_TRACKED_PROCESS_SESSIONS) {
        const oldest = reg.inspectedMessages.keys().next().value;
        if (oldest === undefined)
            break;
        reg.inspectedMessages.delete(oldest);
    }
    return () => {
        if (reg.inspectedMessages.get(sessionID)?.messageID === messageID) {
            if (previous)
                reg.inspectedMessages.set(sessionID, previous);
            else
                reg.inspectedMessages.delete(sessionID);
        }
    };
}
function forgetProcessSession(sessionID) {
    const reg = getGuardianProcessRegistry();
    reg.inflightIdle.delete(sessionID);
    reg.inspectedMessages.delete(sessionID);
}
const setup = async (context) => {
    // Transition builds may call setup() with a partial v2 context.
    // Resolve the explicit security setting first: strict preflight must never
    // silently disappear merely because another v2 capability is unavailable.
    const directory = context?.location?.directory ?? process.cwd();
    defaultRuntimeSecrets.refreshEnv();
    const mergedConfig = resolveEffectiveConfig(loadConfig(directory), context.options);
    if (mergedConfig.enabled === false) {
        configureGuardianTelemetry(directory, mergedConfig.telemetry, "setup-disabled");
        recordGuardianEvent({ kind: "runtime-started", runtime: "v2", preflight: "disabled" }, directory);
        configureGuardianTelemetry(directory, undefined, "setup-disabled");
        return;
    }
    const sanitizerOpts = resolveSanitizerOptions(mergedConfig);
    const strictPreflight = mergedConfig.preflight?.enabled === true;
    if (!context ||
        typeof context !== "object" ||
        typeof context.event?.subscribe !== "function" ||
        typeof context.session?.context !== "function" ||
        typeof context.session?.synthetic !== "function") {
        if (strictPreflight) {
            throw new Error("[opencode-guardian preflight] V2 host context is unavailable; strict preflight cannot be enabled.");
        }
        if (sanitizerOpts) {
            throw new Error("[opencode-guardian secrets] V2 host context is unavailable; secret protection cannot be enabled safely.");
        }
        return;
    }
    const MAX_BOUNDED_DIRECTORIES = 64;
    const HARD_MAX_BOUNDED_DIRECTORIES = 128;
    const setBoundedDirectoryEntry = (map, key, value, protectedDirs) => {
        map.delete(key);
        map.set(key, value);
        if (map.size <= MAX_BOUNDED_DIRECTORIES)
            return;
        for (const candidate of map.keys()) {
            if (map.size <= MAX_BOUNDED_DIRECTORIES)
                break;
            if (candidate === directory || candidate === key || protectedDirs?.has(candidate))
                continue;
            map.delete(candidate);
            if (map === runtimeByDirectory) {
                configureGuardianTelemetry(candidate, undefined, instanceId);
            }
        }
        if (map.size <= HARD_MAX_BOUNDED_DIRECTORIES)
            return;
        for (const candidate of map.keys()) {
            if (map.size <= HARD_MAX_BOUNDED_DIRECTORIES)
                break;
            if (candidate === directory || candidate === key)
                continue;
            map.delete(candidate);
            if (map === runtimeByDirectory) {
                configureGuardianTelemetry(candidate, undefined, instanceId);
            }
        }
    };
    const runtimeByDirectory = new Map();
    const controller = new AbortController();
    const instanceRegistration = registerGuardianInstance(directory);
    const instanceId = instanceRegistration.id;
    configureGuardianTelemetry(directory, mergedConfig.telemetry, instanceId);
    controller.signal.addEventListener("abort", () => {
        instanceRegistration.unregister();
        configureGuardianTelemetry(directory, undefined, instanceId);
        for (const key of runtimeByDirectory.keys()) {
            configureGuardianTelemetry(key, undefined, instanceId);
        }
    });
    const provenanceSessions = new Set();
    const v2GuardianMetadata = (sessionID, kind, base = {}) => {
        provenanceSessions.delete(sessionID);
        provenanceSessions.add(sessionID);
        while (provenanceSessions.size > 512) {
            const oldest = provenanceSessions.values().next().value;
            if (oldest === undefined)
                break;
            provenanceSessions.delete(oldest);
            forgetGuardianProvenance(oldest);
        }
        return createGuardianMessageMetadata(sessionID, kind, base);
    };
    let events;
    try {
        const candidate = context.event.subscribe({
            signal: controller.signal,
        });
        if (!candidate ||
            typeof candidate[Symbol.asyncIterator] !==
                "function") {
            throw new Error("V2 event subscriber did not return an async iterable");
        }
        events = candidate;
    }
    catch (error) {
        controller.abort();
        if (strictPreflight) {
            throw new Error("[opencode-guardian preflight] V2 event subscription failed; strict preflight cannot be enabled.", { cause: error });
        }
        if (sanitizerOpts) {
            throw new Error("[opencode-guardian secrets] V2 event subscription failed; secret protection cannot be enabled safely.", { cause: error });
        }
        return;
    }
    let toolOutputProtectionReady = false;
    let modelRequestProtectionReady = false;
    let toolPreflightReady = false;
    let toolAfterReady = false;
    const shellHookAvailable = typeof context.shell?.hook === "function";
    let shellPreflightReady = false;
    const isPreflightReady = () => toolPreflightReady && (!shellHookAvailable || shellPreflightReady);
    const runtimeForDirectory = (runtimeDirectory) => {
        const key = runtimeDirectory || directory;
        const cached = runtimeByDirectory.get(key);
        if (cached &&
            (cached.config.enabled === false ||
                ((!cached.sanitizer || (toolOutputProtectionReady && modelRequestProtectionReady)) &&
                    (cached.config.preflight?.enabled !== true || isPreflightReady())))) {
            return cached;
        }
        if (!isDirectoryInGuardianScope(directory, key)) {
            const disabledConfig = { ...mergedConfig, enabled: false };
            const disabledRuntime = {
                config: disabledConfig,
                sanitizer: null,
                engine: new GuardEngine(disabledConfig),
            };
            setBoundedDirectoryEntry(runtimeByDirectory, key, disabledRuntime, new Set(sessionDirectories.values()));
            return disabledRuntime;
        }
        const config = cached?.config ?? resolveEffectiveConfig(loadConfig(key), context.options);
        configureGuardianTelemetry(key, config.telemetry, instanceId);
        const runtime = cached ?? {
            config,
            sanitizer: resolveSanitizerOptions(config),
            engine: new GuardEngine(config),
        };
        if (config.enabled !== false && runtime.sanitizer &&
            (!toolOutputProtectionReady || !modelRequestProtectionReady)) {
            throw new Error("[opencode-guardian secrets] Required V2 security hooks are unavailable for this project; secret protection cannot be enabled safely.");
        }
        if (config.enabled !== false && config.preflight?.enabled === true && !isPreflightReady()) {
            throw new Error("[opencode-guardian preflight] Required V2 preflight hooks are unavailable for this project; strict preflight cannot be enabled.");
        }
        setBoundedDirectoryEntry(runtimeByDirectory, key, runtime, new Set(sessionDirectories.values()));
        return runtime;
    };
    runtimeByDirectory.set(directory, {
        config: mergedConfig,
        sanitizer: sanitizerOpts,
        engine: new GuardEngine(mergedConfig),
    });
    const sessionDirectories = new Map();
    const rememberSessionDirectory = (sessionID, value) => {
        const resolved = typeof value === "string" && value.trim().length > 0
            ? value
            : sessionDirectories.get(sessionID) ?? directory;
        sessionDirectories.delete(sessionID);
        sessionDirectories.set(sessionID, resolved);
        while (sessionDirectories.size > 512) {
            const oldest = sessionDirectories.keys().next().value;
            if (oldest === undefined)
                break;
            sessionDirectories.delete(oldest);
        }
        return resolved;
    };
    const resolveSessionDirectoryDetailed = async (sessionID) => {
        const cached = sessionDirectories.get(sessionID);
        if (cached)
            return { directory: cached, verified: true };
        if (typeof context.session.get !== "function") {
            return { directory, verified: true };
        }
        try {
            const session = await context.session.get({ sessionID });
            const sessionDirectory = session.location?.directory;
            if (typeof sessionDirectory === "string" && sessionDirectory.trim()) {
                return { directory: rememberSessionDirectory(sessionID, sessionDirectory), verified: true };
            }
            return { directory, verified: true };
        }
        catch {
            // Do not cache the startup project or pretend an unverified lookup belongs to startup scope.
            return { directory, verified: false };
        }
    };
    const unresolvedSessionsWarned = new Set();
    /**
     * In project-local installs a failed session lookup leaves the scope unknown, which keeps the
     * startup policy. Returns undefined only when the event's location proves the session foreign.
     */
    const resolveInspectionDirectory = async (sessionID, event) => {
        const resolved = await resolveSessionDirectoryDetailed(sessionID);
        if (resolved.verified || !isProjectLocalPluginInstall(directory))
            return resolved.directory;
        if (!unresolvedSessionsWarned.has(sessionID)) {
            unresolvedSessionsWarned.add(sessionID);
            if (unresolvedSessionsWarned.size > 512) {
                const oldest = unresolvedSessionsWarned.values().next().value;
                if (oldest !== undefined)
                    unresolvedSessionsWarned.delete(oldest);
            }
            recordGuardianEvent({
                kind: "verification-unavailable",
                session: sessionFingerprint(sessionID),
                rules: ["verification-snapshot-unavailable"],
                reasons: [{ rule: "verification-snapshot-unavailable", code: "verification-snapshot-unavailable" }],
            }, directory);
        }
        const hints = event;
        const located = stringIDs(hints?.location?.directory);
        const inScope = stringIDs(hints?.cwd, ...located)
            .find((candidate) => isDirectoryInGuardianScope(directory, candidate));
        // A command cwd outside the project does not prove where its session lives.
        return inScope ?? (located.length > 0 ? undefined : directory);
    };
    const forgetSessionRuntime = (sessionID) => {
        for (const runtime of runtimeByDirectory.values()) {
            runtime.engine.forgetSession(sessionID);
        }
        sessionDirectories.delete(sessionID);
    };
    const verificationStore = new VerificationSnapshotStore();
    const BACKGROUND_JOB_STALE_TTL_MS = 10 * 60_000;
    const backgroundSessions = new Set();
    const sessionBackgroundJobs = new Map();
    const persistentShells = new Map();
    const pruneStaleBackgroundJobs = (sessionID, now = Date.now()) => {
        const jobs = sessionBackgroundJobs.get(sessionID);
        if (!jobs)
            return;
        const persistentIDs = persistentShells.get(sessionID);
        for (const [jobKey, job] of jobs.entries()) {
            // A job can be reported before its launch is known to be persistent.
            if (now - job.updatedAt > BACKGROUND_JOB_STALE_TTL_MS || job.ids.some((id) => persistentIDs?.has(id))) {
                jobs.delete(jobKey);
            }
        }
        if (jobs.size === 0) {
            sessionBackgroundJobs.delete(sessionID);
            backgroundSessions.delete(sessionID);
        }
    };
    const rememberPersistentShell = (sessionID, ids) => {
        if (ids.length === 0)
            return;
        const known = persistentShells.get(sessionID) ?? new Set();
        for (const id of ids) {
            known.delete(id);
            known.add(id);
        }
        while (known.size > 128) {
            const oldest = known.values().next().value;
            if (oldest === undefined)
                break;
            known.delete(oldest);
        }
        persistentShells.delete(sessionID);
        persistentShells.set(sessionID, known);
        while (persistentShells.size > 512) {
            const oldest = persistentShells.keys().next().value;
            if (oldest === undefined)
                break;
            persistentShells.delete(oldest);
        }
        pruneStaleBackgroundJobs(sessionID);
    };
    const backgroundJobEntry = (job, key, updatedAt) => {
        const rec = (job && typeof job === "object" ? job : {});
        return { updatedAt, ids: jobIdentifiers(rec, key) };
    };
    const backgroundJobKey = (job) => {
        if (!job || typeof job !== "object")
            return undefined;
        const rec = job;
        // Prefer shared semantic identifiers present in both SessionIdleBackground
        // (experimental.idle) and Job.Info (experimental.job.updated) so both
        // sources reconcile to the exact same key for every v2.4.x job kind.
        if (typeof rec.jobID === "string" && rec.jobID.length > 0)
            return rec.jobID;
        if (typeof rec.shellID === "string" && rec.shellID.length > 0)
            return rec.shellID;
        if (typeof rec.childSessionID === "string" && rec.childSessionID.length > 0)
            return rec.childSessionID;
        if (typeof rec.id === "string" && rec.id.length > 0)
            return rec.id;
        if (typeof rec.path === "string" && rec.path.length > 0) {
            return typeof rec.kind === "string" ? `${rec.kind}:${rec.path}` : rec.path;
        }
        return typeof rec.kind === "string" && rec.kind.length > 0 ? rec.kind : undefined;
    };
    const foregroundHandoffs = new Map();
    const registrations = [];
    const interventionSnapshots = new Map();
    const interventionExpiryTimers = new Map();
    const clearInterventionSnapshot = (sessionID) => {
        const existingTimer = interventionExpiryTimers.get(sessionID);
        if (existingTimer !== undefined) {
            clearTimeout(existingTimer);
            interventionExpiryTimers.delete(sessionID);
        }
        interventionSnapshots.delete(sessionID);
    };
    const toastNotifiersByDirectory = new Map();
    const preInspectionLeases = new Map();
    const releasePreInspectionLease = (sid, holder) => {
        const entry = preInspectionLeases.get(sid);
        if (!entry)
            return;
        if (holder !== undefined) {
            entry.holders.delete(holder);
            if (entry.holders.size > 0)
                return;
        }
        preInspectionLeases.delete(sid);
        releaseRemediationLeaseForSession(sid, instanceId, entry.leaseToken);
    };
    const acquirePreInspectionLease = (sid) => {
        if (controller.signal.aborted)
            return undefined;
        const existingPre = preInspectionLeases.get(sid);
        if (existingPre) {
            if (activeRemediationLeases.get(sid)?.leaseToken === existingPre.leaseToken) {
                const holder = Symbol("guardian-pre-lease");
                existingPre.holders.add(holder);
                return holder;
            }
            // Underlying mesh lease was already released or replaced; drop zombie entry.
            preInspectionLeases.delete(sid);
        }
        if (activeRemediationLeases.has(sid))
            return undefined;
        if (getBlockingSessionLease(sid, "active_remediation", "opencode-guardian"))
            return undefined;
        const rel = tryAcquireSessionLease({
            sessionID: sid,
            owner: "opencode-guardian",
            kind: "active_remediation",
            ttlMs: 10_000,
            reason: "guardian-inspecting",
        }, sessionDirectories.get(sid) ?? directory);
        if (!rel)
            return undefined;
        setRemediationLeaseForSession(sid, rel, {
            instanceId,
            ttlMs: 10_000,
            maxDurationMs: 30_000,
            leaseToken: rel.leaseToken,
        });
        const holder = Symbol("guardian-pre-lease");
        preInspectionLeases.delete(sid);
        preInspectionLeases.set(sid, { leaseToken: rel.leaseToken, holders: new Set([holder]) });
        while (preInspectionLeases.size > 512) {
            const oldest = preInspectionLeases.keys().next().value;
            if (oldest === undefined)
                break;
            releasePreInspectionLease(oldest);
        }
        return holder;
    };
    const idleQueue = createIdleQueue(controller.signal, () => {
        recordGuardianEvent({ kind: "inspection-error", rules: ["engine-inspection-failed"] }, directory);
    });
    const preIdleControllers = new Map();
    const recentPreIdleCompletedAt = new Map();
    const pendingPromptMessageIDs = new Map();
    const forgetQueuedIdle = (sid) => {
        idleQueue.forget(sid);
        const activePreIdle = preIdleControllers.get(sid);
        if (activePreIdle) {
            preIdleControllers.delete(sid);
            activePreIdle.abort();
        }
        recentPreIdleCompletedAt.delete(sid);
        pendingPromptMessageIDs.delete(sid);
        releasePreInspectionLease(sid);
    };
    const tryAcquirePreInspectionLease = (sid, eventLocationDir) => {
        try {
            const candidateDir = eventLocationDir ?? sessionDirectories.get(sid);
            const canPreLease = candidateDir !== undefined
                ? isGuardianOwnerForDirectory(instanceId, directory, candidateDir) &&
                    runtimeForDirectory(candidateDir).config.enabled !== false
                : !projectLocalInstall && runtimeForDirectory(directory).config.enabled !== false;
            if (canPreLease) {
                return acquirePreInspectionLease(sid);
            }
        }
        catch {
            // Invalid config in one project must never crash eventLoop or experimental.idle.
        }
        return undefined;
    };
    const runV2SessionIdleInspection = async (sessionID, eventLocationDir, idleSignal, ownedPreLeaseHolder) => {
        try {
            if (idleSignal.aborted ||
                typeof context.session.context !== "function" ||
                typeof context.session.synthetic !== "function") {
                return false;
            }
            let activeDirectory;
            let directoryVerified = true;
            if (eventLocationDir) {
                activeDirectory = rememberSessionDirectory(sessionID, eventLocationDir);
            }
            else {
                const resolvedDir = await resolveSessionDirectoryDetailed(sessionID);
                activeDirectory = resolvedDir.directory;
                directoryVerified = resolvedDir.verified;
            }
            if (!directoryVerified || idleSignal.aborted) {
                return false;
            }
            let sessionIsSubagent;
            let sessionParentID;
            let sessionAgentName;
            try {
                if (typeof context.session.get === "function") {
                    const session = await context.session.get({ sessionID });
                    activeDirectory = rememberSessionDirectory(sessionID, session.location?.directory);
                    sessionParentID =
                        typeof session.parentID === "string" && session.parentID.length > 0
                            ? session.parentID
                            : undefined;
                    const isForkedSession = Boolean(session.fork && typeof session.fork === "object");
                    const isAutomationRunSession = sessionID.startsWith("ses_aut_");
                    sessionIsSubagent = (Boolean(sessionParentID) || isAutomationRunSession) && !isForkedSession;
                    const rawAgent = session.agent;
                    if (typeof rawAgent === "string" && rawAgent.trim().length > 0) {
                        sessionAgentName = rawAgent.trim();
                    }
                }
            }
            catch {
                // A transient/partial host must not disable the existing idle path.
            }
            if (!isGuardianOwnerForDirectory(instanceId, directory, activeDirectory)) {
                return false;
            }
            if (sessionParentID && sessionIsSubagent !== false && hasForegroundHandoff(foregroundHandoffs, sessionParentID)) {
                return false;
            }
            const runtime = runtimeForDirectory(activeDirectory);
            if (runtime.config.enabled === false || idleSignal.aborted)
                return false;
            pruneStaleBackgroundJobs(sessionID);
            if (backgroundSessions.has(sessionID)) {
                return false;
            }
            const releaseProcessIdleSlot = acquireProcessIdleSlot(sessionID, instanceId, idleSignal);
            if (!releaseProcessIdleSlot) {
                return false;
            }
            let fetchedNormalizedMessages;
            try {
                return await handleSessionIdle(sessionID, activeDirectory, async () => {
                    const messages = await context.session.context({ sessionID });
                    const normalized = normalizeV2Messages(messages, sessionID);
                    const expectedPromptMessageID = pendingPromptMessageIDs.get(sessionID);
                    if (expectedPromptMessageID !== undefined) {
                        pendingPromptMessageIDs.delete(sessionID);
                        if (!normalized.some((msg) => msg.info.id === expectedPromptMessageID)) {
                            return [];
                        }
                    }
                    fetchedNormalizedMessages = normalized;
                    rememberPersistentShell(sessionID, [...collectPersistentShellIDs(normalized, new Set())]);
                    return normalized;
                }, async (text) => {
                    if (idleSignal.aborted)
                        return;
                    const remediationText = runtime.sanitizer
                        ? sanitizeString(text, runtime.sanitizer).sanitized
                        : text;
                    await context.session.synthetic({
                        sessionID,
                        text: remediationText,
                        description: "OpenCode Guardian remediation",
                        metadata: v2GuardianMetadata(sessionID, "remediation"),
                        delivery: "queue",
                        resume: true,
                    });
                }, runtime.engine, verificationStore.snapshots(sessionID), idleSignal, sessionIsSubagent, (sessionIsSubagent ?? true)
                    ? async () => {
                        const cached = getCachedAgentCapability(sessionID);
                        if (cached)
                            return cached;
                        const meshProfile = await resolveMeshAgentProfile(sessionID, activeDirectory);
                        if (meshProfile && meshProfile.capability === "read-only") {
                            const resolved = {
                                capability: "read-only",
                                evidence: {
                                    agentName: meshProfile.agentName ?? sessionAgentName,
                                    reasons: [`mesh:${meshProfile.managedBy}`],
                                },
                            };
                            if (!idleSignal.aborted)
                                cacheAgentCapability(sessionID, resolved);
                            return resolved;
                        }
                        let agentName = sessionAgentName ?? meshProfile?.agentName;
                        if (!agentName) {
                            try {
                                const normalized = fetchedNormalizedMessages ??
                                    normalizeV2Messages(await context.session.context({ sessionID }), sessionID);
                                agentName = extractAgentNameFromMessages(normalized);
                            }
                            catch { }
                        }
                        const hostProfile = await resolveV2AgentCapability(context, sessionID, agentName, undefined, activeDirectory);
                        if (hostProfile.capability === "read-only" ||
                            hostProfile.capability === "write-requires-approval") {
                            if (!idleSignal.aborted)
                                cacheAgentCapability(sessionID, hostProfile);
                            return hostProfile;
                        }
                        if (meshProfile &&
                            meshProfile.capability === "write-allowed" &&
                            !hasConcreteHostRestriction(hostProfile)) {
                            const resolved = {
                                capability: "write-allowed",
                                evidence: {
                                    agentName,
                                    reasons: [`mesh:${meshProfile.managedBy}`, ...hostProfile.evidence.reasons],
                                },
                            };
                            if (!idleSignal.aborted)
                                cacheAgentCapability(sessionID, resolved);
                            return resolved;
                        }
                        if (!idleSignal.aborted && hostProfile.capability !== "unknown") {
                            cacheAgentCapability(sessionID, hostProfile);
                        }
                        return hostProfile;
                    }
                    : undefined, toastNotifier, instanceId, () => persistentShells.get(sessionID));
            }
            finally {
                releaseProcessIdleSlot();
            }
        }
        finally {
            // Releases only the pre-inspection lease holder acquired for this call
            // if inspection finished clean/skipped/aborted/read-only. If another holder
            // is active or handleSessionIdle upgraded to a real remediation lease, the
            // underlying lease remains intact.
            if (ownedPreLeaseHolder !== undefined) {
                releasePreInspectionLease(sessionID, ownedPreLeaseHolder);
            }
        }
    };
    const updateManager = createGuardianUpdateManager({
        packageRoot: fileURLToPath(new URL("..", import.meta.url)),
        directory,
        signal: controller.signal,
        ...(typeof context.plugin?.list === "function"
            ? { listPlugins: (input) => context.plugin.list(input) }
            : {}),
    });
    const lookupIntervention = async (sessionID) => {
        const resolved = await resolveSessionDirectoryDetailed(sessionID);
        if (isProjectLocalPluginInstall(directory) && !resolved.verified) {
            return inactiveGuardianIntervention();
        }
        if (!isDirectoryInGuardianScope(directory, resolved.directory)) {
            return inactiveGuardianIntervention();
        }
        const entry = interventionSnapshots.get(sessionID);
        if (!entry)
            return inactiveGuardianIntervention();
        const now = Date.now();
        if (now >= entry.expiresAt) {
            toastNotifier.clear?.(sessionID);
            return inactiveGuardianIntervention();
        }
        return activeGuardianIntervention({
            ...entry.payload,
            duration: Math.max(1, entry.expiresAt - now),
        });
    };
    const rpcTargetDirectory = (input, rpcContext) => {
        const contextDir = rpcContext?.location?.directory;
        return typeof contextDir === "string" && contextDir.trim()
            ? contextDir
            : readGuardianInterventionDirectory(input);
    };
    const isRestartRequired = (preflightEnabled, secretsEnabled) => Boolean((preflightEnabled && !isPreflightReady()) || (secretsEnabled && !secretsHooksRegistered()));
    const applyRuntimeConfig = (runtimeKey, runtime, nextConfig) => {
        configureGuardianTelemetry(runtimeKey, nextConfig.telemetry, instanceId);
        runtime.config = nextConfig;
        runtime.sanitizer = resolveSanitizerOptions(nextConfig);
        runtime.engine.updateConfig(nextConfig);
    };
    const syncCachedRuntime = (targetDirectory, nextConfig) => {
        const target = realpathLoose(targetDirectory);
        for (const [runtimeKey, runtime] of runtimeByDirectory) {
            if (realpathLoose(runtimeKey) === target &&
                isDirectoryInGuardianScope(directory, runtimeKey) &&
                JSON.stringify(runtime.config) !== JSON.stringify(nextConfig)) {
                applyRuntimeConfig(runtimeKey, runtime, nextConfig);
            }
        }
    };
    const buildGuiSnapshot = async (sessionID, targetDirectory, refresh) => {
        let configValid = true;
        let config;
        try {
            config = resolveEffectiveConfig(loadConfig(targetDirectory), context.options);
        }
        catch {
            configValid = false;
            config = runtimeByDirectory.get(targetDirectory)?.config ?? DEFAULT_CONFIG;
        }
        // Hooks enforce the cached config, so bring it up to date with what is reported.
        if (configValid)
            syncCachedRuntime(targetDirectory, config);
        const [intervention, pluginUpdate] = await Promise.all([
            lookupIntervention(sessionID),
            updateManager.getStatus({
                refresh,
                directory: targetDirectory,
                allowNetwork: refresh || config.updateNotice?.enabled !== false,
                background: true,
            }),
        ]);
        // No await may separate registration from removal: this owner must not leak into runtime logging.
        let status;
        let telemetryLevel;
        const telemetryOwner = `${instanceId}:snapshot`;
        configureGuardianTelemetry(targetDirectory, config.telemetry, telemetryOwner);
        try {
            const telemetry = resolveTelemetrySettings(targetDirectory);
            telemetryLevel = telemetry.enabled ? telemetry.level : "off";
            status = readGuardianStatus(targetDirectory);
        }
        finally {
            configureGuardianTelemetry(targetDirectory, undefined, telemetryOwner);
        }
        const activity = readGuardianActivity(targetDirectory, 30);
        const recentHits = new Map();
        for (const event of activity) {
            for (const rule of event.rules ?? [])
                recentHits.set(rule, (recentHits.get(rule) ?? 0) + 1);
        }
        const rules = Object.keys(BUILTIN_RULES).map((id) => {
            const entry = config.rules?.[id];
            const fallback = DEFAULT_CONFIG.rules?.[id];
            const defaultSeverity = (typeof fallback === "string" ? fallback : fallback?.severity) ?? "error";
            const severity = (typeof entry === "string" ? entry : entry?.severity) ?? defaultSeverity;
            return {
                id,
                severity,
                defaultSeverity,
                isOverride: severity !== defaultSeverity,
                recentHits: recentHits.get(id) ?? 0,
            };
        });
        const enabled = config.enabled !== false;
        const preflightMode = enabled && config.preflight?.enabled === true ? (config.preflight.mode ?? "strict") : "disabled";
        // Live hooks leave no log record when telemetry is off.
        const preflightLive = preflightMode !== "disabled" && !controller.signal.aborted && isPreflightReady();
        const secretsEnabled = enabled && config.secrets?.enabled !== false;
        const remediationBudget = config.remediationBudget ?? 1;
        const peers = getMeshPeers({ directory: targetDirectory });
        return {
            version: pluginUpdate.current,
            now: Date.now(),
            sessionID,
            configValid,
            enabled,
            protectionMode: !enabled ? "disabled" : preflightMode === "disabled" ? "standard" : preflightMode,
            preflightMode,
            preflightState: preflightLive || status.preflight === "active"
                ? "active"
                : status.preflight === "unknown" ? "unknown" : "inactive",
            secretsEnabled,
            telemetryLevel,
            remediationBudget,
            allowProjectOverrides: config.allowProjectOverrides !== false,
            hasCustomConfig: rules.some((rule) => rule.isOverride) ||
                !secretsEnabled ||
                preflightMode !== "disabled" ||
                remediationBudget !== (DEFAULT_CONFIG.remediationBudget ?? 1) ||
                telemetryLevel !== "violations",
            hooksRegistered: { preflight: isPreflightReady(), secrets: secretsHooksRegistered() },
            restartRequired: isRestartRequired(preflightMode !== "disabled", secretsEnabled),
            intervention,
            stats: {
                inspected: status.inspected,
                blocked: status.blocked,
                redacted: status.redacted ?? 0,
                warnings: status.warnings,
                remediations: status.remediations,
                verified: status.verified,
                failed: status.failed,
                unverified: status.unverified,
                errors: status.errors,
                streamStops: status.streamStops,
                streamVerified: status.streamVerified,
                streamIneffective: status.streamIneffective,
                lastKind: status.lastKind ?? null,
                lastAt: status.lastEvent ?? null,
                truncated: status.truncated,
            },
            rules,
            recentActivity: activity.slice(0, 12).map((event) => ({
                at: event.at,
                kind: event.kind,
                ...(event.tool ? { tool: event.tool } : {}),
                ...(event.rules?.length ? { rules: event.rules } : {}),
            })),
            mesh: {
                protocol: "hi-mesh",
                wireMajor: MESH_VERSION,
                revision: BRIDGE_REVISION,
                peerCount: peers.length,
                peers: [...new Set(peers.map((peer) => String(peer.id).replace(/\p{Cc}/gu, "").trim().slice(0, 128)))]
                    .filter(Boolean)
                    .sort()
                    .slice(0, 12),
                blockingLease: getBlockingSessionLease(sessionID, "active_remediation", "opencode-guardian")?.kind ?? null,
            },
            pluginUpdate,
        };
    };
    const refreshCachedRuntimes = () => {
        for (const [runtimeKey, existing] of Array.from(runtimeByDirectory.entries())) {
            try {
                if (!isDirectoryInGuardianScope(directory, runtimeKey)) {
                    runtimeByDirectory.delete(runtimeKey);
                    configureGuardianTelemetry(runtimeKey, undefined, instanceId);
                    continue;
                }
                applyRuntimeConfig(runtimeKey, existing, resolveEffectiveConfig(loadConfig(runtimeKey), context.options));
            }
            catch {
                // Keep previous engine state intact, but record a visible audit error so operators know reload was rejected.
                recordGuardianEvent({
                    kind: "inspection-error",
                    rules: ["config-reload-failed"],
                    reasons: [{ rule: "config-reload-failed", code: "config-reload-failed" }],
                }, runtimeKey);
            }
        }
        toastNotifiersByDirectory.clear();
    };
    const registryEntry = getGuardianProcessRegistry().activeInstances.get(instanceId);
    if (registryEntry)
        registryEntry.refreshConfig = refreshCachedRuntimes;
    const configureGuardian = async (input, rpcContext) => {
        const refuse = (message) => ({ ok: false, restartRequired: false, message });
        if (!input || typeof input !== "object" || Array.isArray(input))
            return refuse("Invalid configuration request.");
        if (isProjectLocalPluginInstall(directory)) {
            return refuse("Project-local Guardian installs cannot modify global user settings.");
        }
        const { sessionID: rawSessionID, directory: rawDirectory, ...patch } = input;
        const sessionID = readGuardianInterventionSessionID(input);
        if ((rawSessionID !== undefined && !sessionID) ||
            (rawDirectory !== undefined && !readGuardianInterventionDirectory(input))) {
            return refuse("Invalid sessionID or directory.");
        }
        let targetDirectory = rpcTargetDirectory(input, rpcContext);
        if (!targetDirectory && sessionID) {
            targetDirectory = (await resolveSessionDirectoryDetailed(sessionID)).directory;
        }
        targetDirectory ??= directory;
        if (controller.signal.aborted || !isDirectoryInGuardianScope(directory, targetDirectory)) {
            return refuse("Refused: target project is outside Guardian scope.");
        }
        try {
            loadConfig(targetDirectory);
        }
        catch {
            return refuse("Refused: fix the invalid Guardian configuration file first.");
        }
        const update = applyGuardianConfigUpdate(path.join(globalOpenCodeConfigDir(), "opencode-guardian.json"), patch, new Set(Object.keys(BUILTIN_RULES)));
        if (!update.ok)
            return refuse(update.message);
        for (const instance of getGuardianProcessRegistry().activeInstances.values()) {
            instance.refreshConfig?.();
        }
        let snapshot;
        try {
            snapshot = await buildGuiSnapshot(sessionID ?? "guardian-gui", targetDirectory, false);
        }
        catch {
            const active = runtimeByDirectory.get(targetDirectory)?.config ?? mergedConfig;
            return {
                ok: true,
                restartRequired: isRestartRequired(active.preflight?.enabled === true, active.secrets?.enabled !== false),
                message: `${update.message} The active settings could not be read back.`,
            };
        }
        const requested = patch;
        // Explicit values win over the reset in the same request.
        const expected = requested.resetDefaults
            ? {
                secretsEnabled: true,
                preflightMode: "disabled",
                remediationBudget: DEFAULT_CONFIG.remediationBudget ?? 1,
                telemetryLevel: "violations",
                ...requested,
                rules: {
                    ...Object.fromEntries(snapshot.rules.map((rule) => [rule.id, rule.defaultSeverity])),
                    ...requested.rules,
                },
            }
            : requested;
        const overridden = [
            ...Object.entries(expected.rules ?? {})
                .filter(([id, severity]) => snapshot.rules.find((rule) => rule.id === id)?.severity !== severity)
                .map(([id]) => id),
            ...["secretsEnabled", "preflightMode", "remediationBudget", "telemetryLevel"]
                .filter((key) => expected[key] !== undefined && expected[key] !== snapshot[key]),
        ];
        return {
            ok: true,
            restartRequired: snapshot.restartRequired,
            message: [
                update.message,
                overridden.length ? `Overridden by project, plugin or environment settings: ${overridden.join(", ")}.` : "",
                snapshot.restartRequired ? "Restart OpenCode to fully apply protection." : "",
            ].filter(Boolean).join(" "),
            overridden,
            snapshot,
        };
    };
    if (typeof context.rpc?.register === "function") {
        try {
            const disposeMeshRpc = await registerMeshStateRpc({
                rpcRegister: context.rpc.register.bind(context.rpc),
                owner: "opencode-guardian",
                directory,
            });
            registrations.push({ dispose: disposeMeshRpc });
        }
        catch { }
        try {
            const rpcRegistration = await context.rpc.register(GUARDIAN_INTERVENTION_RPC_DEFINITION, {
                [GUARDIAN_INTERVENTION_RPC_METHOD]: async (input) => {
                    const sessionID = readGuardianInterventionSessionID(input);
                    if (!sessionID)
                        return inactiveGuardianIntervention();
                    return lookupIntervention(sessionID);
                },
                [GUARDIAN_INTERVENTION_CLEAR_RPC_METHOD]: async (input, ...rest) => {
                    const sessionID = readGuardianInterventionSessionID(input);
                    if (sessionID) {
                        const resolved = await resolveSessionDirectoryDetailed(sessionID);
                        if ((isProjectLocalPluginInstall(directory) && !resolved.verified) ||
                            !isDirectoryInGuardianScope(directory, resolved.directory)) {
                            return { cleared: false };
                        }
                        clearOwnMeshIntervention(sessionID);
                        toastNotifier.clear?.(sessionID);
                        return { cleared: true };
                    }
                    const rpcContext = rest[0];
                    const contextDir = typeof rpcContext?.location?.directory === "string" && rpcContext.location.directory.trim()
                        ? rpcContext.location.directory
                        : undefined;
                    const targetDirectory = contextDir ?? readGuardianInterventionDirectory(input) ?? directory;
                    if (!isDirectoryInGuardianScope(directory, targetDirectory)) {
                        return { cleared: false };
                    }
                    for (const activeSessionID of Array.from(interventionSnapshots.keys())) {
                        const cachedDir = sessionDirectories.get(activeSessionID);
                        let sessionDir = cachedDir;
                        if (!sessionDir) {
                            const resolved = await resolveSessionDirectoryDetailed(activeSessionID);
                            if (isProjectLocalPluginInstall(directory) && !resolved.verified)
                                continue;
                            sessionDir = resolved.directory;
                        }
                        if (sessionDir === targetDirectory) {
                            clearOwnMeshIntervention(activeSessionID);
                            toastNotifier.clear?.(activeSessionID);
                        }
                    }
                    for (const [knownSessionID, knownDir] of sessionDirectories.entries()) {
                        if (knownDir === targetDirectory) {
                            clearOwnMeshIntervention(knownSessionID);
                        }
                    }
                    dispatchGuardianToastClear({ directory: targetDirectory });
                    return { cleared: true };
                },
                [GUARDIAN_STATUS_RPC_METHOD]: async (input, ...rest) => {
                    const rpcContext = rest[0];
                    const contextDir = typeof rpcContext?.location?.directory === "string" && rpcContext.location.directory.trim()
                        ? rpcContext.location.directory
                        : undefined;
                    const targetDirectory = contextDir ?? readGuardianInterventionDirectory(input) ?? directory;
                    if (!isDirectoryInGuardianScope(directory, targetDirectory)) {
                        return { ok: false };
                    }
                    return { ok: true, status: readGuardianStatus(targetDirectory) };
                },
                [GUARDIAN_RESET_RPC_METHOD]: async (input, ...rest) => {
                    const rpcContext = rest[0];
                    const contextDir = typeof rpcContext?.location?.directory === "string" && rpcContext.location.directory.trim()
                        ? rpcContext.location.directory
                        : undefined;
                    const targetDirectory = contextDir ?? readGuardianInterventionDirectory(input) ?? directory;
                    if (!isDirectoryInGuardianScope(directory, targetDirectory)) {
                        return {
                            ok: false,
                            title: "Guardian: Reset Statistics",
                            message: "Reset failed: target project is outside Guardian scope.",
                        };
                    }
                    const report = guardianResetReport(targetDirectory);
                    const ok = !report.message.startsWith("Reset failed");
                    return { ok, title: report.title, message: report.message };
                },
                [GUARDIAN_SNAPSHOT_RPC_METHOD]: async (input, ...rest) => {
                    const sessionID = readGuardianInterventionSessionID(input);
                    if (!sessionID)
                        return { ok: false };
                    let targetDirectory = rpcTargetDirectory(input, rest[0]);
                    if (!targetDirectory) {
                        const resolved = await resolveSessionDirectoryDetailed(sessionID);
                        if (isProjectLocalPluginInstall(directory) && !resolved.verified)
                            return { ok: false };
                        targetDirectory = resolved.directory;
                    }
                    if (!isDirectoryInGuardianScope(directory, targetDirectory))
                        return { ok: false };
                    const snapshot = await buildGuiSnapshot(sessionID, targetDirectory, input.refresh === true);
                    return { ok: true, snapshot };
                },
                [GUARDIAN_UPDATE_RPC_METHOD]: async (input, ...rest) => {
                    const targetDirectory = rpcTargetDirectory(input, rest[0]) ?? directory;
                    if (!isDirectoryInGuardianScope(directory, targetDirectory)) {
                        return {
                            ok: false,
                            status: "unsupported",
                            message: "Update refused: target project is outside Guardian scope.",
                        };
                    }
                    return updateManager.applyUpdate({
                        confirm: input.confirm === true,
                        directory: targetDirectory,
                    });
                },
                [GUARDIAN_CONFIGURE_RPC_METHOD]: async (input, ...rest) => configureGuardian(input, rest[0]),
            });
            if (rpcRegistration && typeof rpcRegistration.dispose === "function") {
                registrations.push(rpcRegistration);
            }
        }
        catch {
            // Visibility bridge is additive; core policy/security must keep running
            // even when this host build does not expose plugin RPC.
        }
    }
    const baseToastForDirectory = (runtimeDirectory) => {
        const key = runtimeDirectory || directory;
        const cached = toastNotifiersByDirectory.get(key);
        if (cached)
            return cached;
        const runtime = runtimeForDirectory(key);
        const notifier = createGuardianToastNotifier({
            context,
            directory: key,
            enabled: runtime.config.enabled !== false &&
                runtime.config.notifications?.enabled !== false,
            detailed: runtime.config.enabled !== false &&
                runtime.config.notifications?.transcript === true,
            sanitizer: runtime.sanitizer,
        });
        setBoundedDirectoryEntry(toastNotifiersByDirectory, key, notifier, new Set(sessionDirectories.values()));
        return notifier;
    };
    const toastNotifier = createTrackedToastNotifier({
        notify(input) {
            const runtimeDirectory = typeof input.sessionID === "string"
                ? sessionDirectories.get(input.sessionID) ?? directory
                : directory;
            if (typeof input.sessionID === "string" &&
                input.sessionID.length > 0) {
                try {
                    const sid = input.sessionID;
                    clearInterventionSnapshot(sid);
                    const runtime = runtimeForDirectory(runtimeDirectory);
                    const detailed = runtime.config.enabled !== false &&
                        runtime.config.notifications?.transcript === true;
                    // OpenCode V2 `session.synthetic` always enqueues into `session_inbox`
                    // and triggers an LLM turn on the next drain (even with `resume: false`).
                    // Deliver detailed per-finding notices exclusively via the TUI
                    // `session.composer.top` intervention snapshot + RPC channel so
                    // conversation history and provider turns are never mutated.
                    const payload = formatGuardianToast(input, detailed ? { detailed: true, sanitizer: runtime.sanitizer } : undefined);
                    const ttlMs = payload.duration > 0 ? payload.duration : 5000;
                    interventionSnapshots.set(sid, {
                        payload,
                        expiresAt: Date.now() + ttlMs,
                    });
                    const timer = setTimeout(() => {
                        interventionExpiryTimers.delete(sid);
                        toastNotifier.clear?.(sid);
                    }, ttlMs);
                    timer.unref?.();
                    interventionExpiryTimers.set(sid, timer);
                    while (interventionSnapshots.size > 64) {
                        const oldest = interventionSnapshots.keys().next().value;
                        if (typeof oldest !== "string")
                            break;
                        clearInterventionSnapshot(oldest);
                    }
                }
                catch { }
            }
            baseToastForDirectory(runtimeDirectory).notify(input);
        },
        clear(sessionID) {
            clearInterventionSnapshot(sessionID);
            const runtimeDirectory = sessionDirectories.get(sessionID) ?? directory;
            try {
                baseToastForDirectory(runtimeDirectory).clear?.(sessionID);
            }
            catch { }
        },
    });
    const streamWatcher = new StreamLoopWatcher({
        signal: controller.signal,
        directory,
        settings: async (sessionID) => {
            const resolved = await resolveSessionDirectoryDetailed(sessionID);
            const targetDirectory = resolved.directory;
            if ((isProjectLocalPluginInstall(directory) && !resolved.verified) ||
                !isGuardianOwnerForDirectory(instanceId, directory, targetDirectory)) {
                return { config: { enabled: false }, directory: targetDirectory };
            }
            const rt = runtimeForDirectory(targetDirectory);
            return { config: rt.config, directory: targetDirectory };
        },
        interrupt: async (sessionID) => {
            if (typeof context.session.interrupt !== "function")
                throw new Error("Session interrupt unavailable");
            return context.session.interrupt({ sessionID, resume: false });
        },
        notifier: toastNotifier,
    });
    if (strictPreflight && typeof context.tool?.hook !== "function") {
        controller.abort();
        for (const registration of registrations.splice(0).reverse()) {
            try {
                await registration.dispose();
            }
            catch { }
        }
        throw new Error("[opencode-guardian preflight] V2 tool.execute.before hook is unavailable; strict preflight cannot be enabled.");
    }
    // Verification and foreground subagent finalization share one atomic
    // registration group. If either hook cannot be installed, dispose the other
    // immediately so a stale foreground marker can never suppress idle handling.
    if (sanitizerOpts && typeof context.tool?.hook !== "function") {
        controller.abort();
        for (const registration of registrations.splice(0).reverse()) {
            try {
                await registration.dispose();
            }
            catch { }
        }
        throw new Error("[opencode-guardian secrets] V2 execute.after hook is unavailable; POST redaction cannot be enabled safely.");
    }
    const hasConcreteHostRestriction = (profile) => {
        const restrictedEffect = (effect) => effect === "deny" || effect === "disabled" || effect === "restricted";
        return (restrictedEffect(profile.evidence.edit) ||
            restrictedEffect(profile.evidence.bash) ||
            (profile.evidence.unknownTools?.length ?? 0) > 0 ||
            profile.evidence.reasons.some((r) => /agent\.list.*failed|agent-list-failed|host-denied/i.test(r)));
    };
    const projectLocalInstall = isProjectLocalPluginInstall(directory);
    const secretsHooksRegistered = () => toolAfterReady && modelRequestProtectionReady;
    if (typeof context.tool?.hook === "function") {
        const toolRegistrations = [];
        const canFinalizeSubagent = typeof context.session.get === "function" &&
            typeof context.session.context === "function" &&
            typeof context.session.synthetic === "function" &&
            typeof context.session.wait === "function";
        const toolCallStartedAt = new Map();
        {
            try {
                const before = await context.tool.hook("execute.before", async (event) => {
                    if (controller.signal.aborted)
                        return;
                    const runtimeDirectory = await resolveInspectionDirectory(event.sessionID, event);
                    if (controller.signal.aborted || runtimeDirectory === undefined)
                        return;
                    if (!isDirectoryInGuardianScope(directory, runtimeDirectory))
                        return;
                    const runtime = runtimeForDirectory(runtimeDirectory);
                    if (runtime.config.enabled === false)
                        return;
                    if (event.id) {
                        toolCallStartedAt.set(event.id, Date.now());
                        while (toolCallStartedAt.size > 512) {
                            const oldest = toolCallStartedAt.keys().next().value;
                            if (oldest === undefined)
                                break;
                            toolCallStartedAt.delete(oldest);
                        }
                    }
                    if (runtime.config.preflight?.enabled === true) {
                        inspectPreflight(event.tool, event.input, event.sessionID, runtimeDirectory, runtime.config.preflight?.shellTools, toastNotifier, runtime.config.preflight?.mode ?? "strict", runtime.config.secrets?.enabled === false ? undefined : (runtime.sanitizer ?? undefined));
                    }
                    if (event.id && isNativeShellTool(event.tool) && isPersistentRecord(event.input)) {
                        rememberPersistentShell(event.sessionID, [event.id]);
                    }
                    if (toolAfterReady && event.input && typeof event.input === "object" && !Array.isArray(event.input)) {
                        verificationStore.observeBefore(event.sessionID, event.id, event.tool, event.input, runtimeDirectory);
                    }
                    if (toolAfterReady && canFinalizeSubagent && event.tool === "subagent") {
                        const input = event.input && typeof event.input === "object" && !Array.isArray(event.input)
                            ? event.input
                            : {};
                        if (input.background !== true) {
                            markForegroundHandoff(foregroundHandoffs, event.sessionID, event.id);
                        }
                    }
                });
                if (!before || typeof before.dispose !== "function") {
                    throw new Error("V2 tool.execute.before hook did not return a valid registration.");
                }
                toolRegistrations.push(before);
                toolPreflightReady = true;
            }
            catch (error) {
                if (strictPreflight) {
                    controller.abort();
                    for (const registration of registrations.splice(0).reverse()) {
                        try {
                            await registration.dispose();
                        }
                        catch { }
                    }
                    throw new Error("[opencode-guardian preflight] V2 tool hook registration failed; strict preflight cannot be enabled.", { cause: error });
                }
            }
        }
        try {
            const after = await context.tool.hook("execute.after", async (event) => {
                if (controller.signal.aborted)
                    return;
                const input = event.input && typeof event.input === "object" && !Array.isArray(event.input)
                    ? event.input
                    : {};
                const tracked = canFinalizeSubagent &&
                    event.tool === "subagent" &&
                    input.background !== true &&
                    Boolean(pruneExpiredForegroundHandoffs(foregroundHandoffs, event.sessionID)?.has(event.id));
                // Fail-closed state for the catch below: the host treats a rejection here as a defect.
                let redactionRequired = true;
                let outputSanitized = false;
                let handoffPending = tracked && event.status === "completed";
                let handoffChildID;
                try {
                    const observedDirectory = await resolveInspectionDirectory(event.sessionID, event);
                    if (observedDirectory === undefined || !isDirectoryInGuardianScope(directory, observedDirectory))
                        return;
                    const runtime = runtimeForDirectory(observedDirectory);
                    if (runtime.config.enabled === false)
                        return;
                    redactionRequired = runtime.config.secrets?.enabled !== false;
                    if (runtime.sanitizer && event.status === "error") {
                        const { sanitized, redactedCount } = sanitizeV2ToolErrorWithMeta(event.error, runtime.sanitizer);
                        event.error = sanitized;
                        outputSanitized = true;
                        if (redactedCount > 0) {
                            recordGuardianRedaction(1, observedDirectory);
                        }
                    }
                    if (controller.signal.aborted)
                        return;
                    const callStartMs = event.id ? toolCallStartedAt.get(event.id) : undefined;
                    if (event.id)
                        toolCallStartedAt.delete(event.id);
                    const activeIntervention = event.sessionID ? getLatestMeshIntervention(event.sessionID) : undefined;
                    if (event.status === "completed" &&
                        event.sessionID &&
                        activeIntervention?.kind === "preflight-blocked" &&
                        (callStartMs === undefined || callStartMs >= activeIntervention.updatedAt)) {
                        clearOwnMeshIntervention(event.sessionID);
                    }
                    if (tracked && event.status === "completed") {
                        const current = event.result;
                        const structured = current.output && typeof current.output === "object" && !Array.isArray(current.output)
                            ? current.output
                            : undefined;
                        const childID = typeof current.metadata?.sessionID === "string"
                            ? current.metadata.sessionID
                            : typeof current.metadata?.sessionId === "string"
                                ? current.metadata.sessionId
                                : typeof structured?.sessionID === "string"
                                    ? structured.sessionID
                                    : typeof structured?.sessionId === "string"
                                        ? structured.sessionId
                                        : undefined;
                        const isBackground = input.background === true ||
                            current.metadata?.background === true ||
                            structured?.background === true;
                        // The completed tool event is authoritative when child status is omitted.
                        // Explicit failed/incomplete child states and background subagents must be ignored.
                        const childStatus = current.metadata?.status ?? structured?.status;
                        const completed = !isBackground && (childStatus === undefined || childStatus === "completed");
                        if (childID && completed) {
                            handoffChildID = childID;
                            const child = await context.session.get({ sessionID: childID });
                            if (child.parentID !== event.sessionID) {
                                throw new Error("[opencode-guardian handoff] child session ownership mismatch.");
                            }
                            const childDirectory = rememberSessionDirectory(childID, typeof child.location?.directory === "string" && child.location.directory.trim()
                                ? child.location.directory
                                : observedDirectory);
                            const childRuntime = runtimeForDirectory(childDirectory);
                            const rawChildAgent = child.agent;
                            const childAgent = typeof rawChildAgent === "string" && rawChildAgent.trim().length > 0
                                ? rawChildAgent.trim()
                                : typeof input.agent === "string" && input.agent.trim().length > 0
                                    ? input.agent.trim()
                                    : undefined;
                            let subagentRemediated = false;
                            const revised = childRuntime.config.enabled === false
                                ? undefined
                                : await finalizeSubagentHandoff({
                                    sessionID: childID,
                                    directory: childDirectory,
                                    engine: childRuntime.engine,
                                    agentName: childAgent,
                                    onRemediated: () => {
                                        subagentRemediated = true;
                                    },
                                    resolveCapability: async () => {
                                        const cached = getCachedAgentCapability(childID);
                                        if (cached)
                                            return cached;
                                        const meshProfile = await resolveMeshAgentProfile(childID, childDirectory);
                                        if (meshProfile && meshProfile.capability === "read-only") {
                                            const resolved = {
                                                capability: "read-only",
                                                evidence: {
                                                    agentName: meshProfile.agentName ?? childAgent,
                                                    reasons: [`mesh:${meshProfile.managedBy}`],
                                                },
                                            };
                                            cacheAgentCapability(childID, resolved);
                                            return resolved;
                                        }
                                        let liveSessionAgent;
                                        if (typeof context.session.get === "function") {
                                            try {
                                                const liveChild = await context.session.get({ sessionID: childID });
                                                const rawLiveAgent = liveChild?.agent;
                                                if (typeof rawLiveAgent === "string" && rawLiveAgent.trim().length > 0) {
                                                    liveSessionAgent = rawLiveAgent.trim();
                                                }
                                            }
                                            catch { }
                                        }
                                        let resolvedName = liveSessionAgent ?? childAgent ?? meshProfile?.agentName;
                                        if (!resolvedName) {
                                            try {
                                                const ctxMsgs = normalizeV2Messages(await context.session.context({ sessionID: childID }), childID);
                                                resolvedName = extractAgentNameFromMessages(ctxMsgs);
                                            }
                                            catch { }
                                        }
                                        const hostProfile = await resolveV2AgentCapability(context, childID, resolvedName, undefined, childDirectory);
                                        if (hostProfile.capability === "read-only" ||
                                            hostProfile.capability === "write-requires-approval") {
                                            cacheAgentCapability(childID, hostProfile);
                                            return hostProfile;
                                        }
                                        if (meshProfile &&
                                            meshProfile.capability === "write-allowed" &&
                                            !hasConcreteHostRestriction(hostProfile)) {
                                            const resolved = {
                                                capability: "write-allowed",
                                                evidence: {
                                                    agentName: resolvedName,
                                                    reasons: [`mesh:${meshProfile.managedBy}`, ...hostProfile.evidence.reasons],
                                                },
                                            };
                                            cacheAgentCapability(childID, resolved);
                                            return resolved;
                                        }
                                        if (hostProfile.capability !== "unknown") {
                                            cacheAgentCapability(childID, hostProfile);
                                        }
                                        return hostProfile;
                                    },
                                    fetchMessages: async () => normalizeV2Messages(await context.session.context({ sessionID: childID }), childID),
                                    sendAndWait: async (text) => {
                                        const remediationText = childRuntime.sanitizer
                                            ? sanitizeString(text, childRuntime.sanitizer).sanitized
                                            : text;
                                        await context.session.synthetic({
                                            sessionID: childID,
                                            text: remediationText,
                                            description: "OpenCode Guardian remediation",
                                            metadata: v2GuardianMetadata(childID, "remediation"),
                                            delivery: "queue",
                                            resume: true,
                                        });
                                        await context.session.wait({ sessionID: childID });
                                    },
                                    snapshots: () => verificationStore.snapshots(childID),
                                    signal: controller.signal,
                                    toastNotifier,
                                    interrupt: typeof context.session.interrupt === "function"
                                        ? () => context.session.interrupt({ sessionID: childID, resume: false })
                                        : undefined,
                                });
                            if (revised !== undefined) {
                                const lastNonEmptyLine = (text) => {
                                    const trimmed = text.trimEnd();
                                    const nl = trimmed.lastIndexOf("\n");
                                    return (nl >= 0 ? trimmed.slice(nl + 1) : trimmed).replace(/\r$/, "").trim();
                                };
                                const existingText = extractV2OutputText(current.output, current.content).replace(/\r?\n?<\/subagent>\s*$/i, "");
                                const revisedLastLine = lastNonEmptyLine(revised);
                                const revisedHasOutcome = /^\[TASK OUTCOME\]/i.test(revisedLastLine);
                                const existingLastLine = lastNonEmptyLine(existingText);
                                const trailingOutcomeLine = !subagentRemediated && !revisedHasOutcome && /^\[TASK OUTCOME\]/i.test(existingLastLine)
                                    ? existingLastLine
                                    : undefined;
                                const finalRevised = trailingOutcomeLine
                                    ? `${revised}\n${trailingOutcomeLine}`
                                    : revised;
                                const TERMINAL_SUBAGENT_STATUSES = new Set([
                                    "completed",
                                    "blocked",
                                    "failed",
                                    "partial",
                                    "needs_input",
                                    "cancelled",
                                ]);
                                const finalLastLine = lastNonEmptyLine(finalRevised);
                                const rawOutcomeStatus = /^\[TASK OUTCOME\][^\r\n]*\bstatus=([a-z_-]+)\b/i.exec(finalLastLine)?.[1]?.toLowerCase();
                                const outcomeStatus = rawOutcomeStatus && TERMINAL_SUBAGENT_STATUSES.has(rawOutcomeStatus)
                                    ? rawOutcomeStatus
                                    : undefined;
                                const existingStatus = typeof structured?.status === "string" && structured.status.trim().length > 0
                                    ? structured.status.trim()
                                    : typeof current.metadata?.status === "string" && current.metadata.status.trim().length > 0
                                        ? current.metadata.status.trim()
                                        : undefined;
                                const safeExistingStatus = existingStatus && TERMINAL_SUBAGENT_STATUSES.has(existingStatus.toLowerCase())
                                    ? existingStatus
                                    : undefined;
                                const finalStatus = outcomeStatus ?? (subagentRemediated ? "completed" : (safeExistingStatus ?? "completed"));
                                event.result = {
                                    ...event.result,
                                    output: {
                                        ...structured,
                                        sessionID: childID,
                                        status: finalStatus,
                                        output: finalRevised,
                                    },
                                    content: `<subagent sessionID="${childID}" state="${finalStatus}">\n${finalRevised}\n</subagent>`,
                                    metadata: {
                                        ...current.metadata,
                                        sessionID: childID,
                                        status: finalStatus,
                                    },
                                };
                            }
                        }
                    }
                    handoffPending = false;
                    // Foreground child finalization can replace the tool result with new
                    // text. Sanitize only after that rewrite so the parent never receives
                    // an unsanitized revised child result.
                    if (runtime.sanitizer && event.status === "completed") {
                        const { sanitized, redactedCount } = sanitizeToolResultWithMeta(event.result, runtime.sanitizer);
                        event.result = sanitized;
                        outputSanitized = true;
                        if (redactedCount > 0) {
                            recordGuardianRedaction(1, observedDirectory);
                        }
                    }
                    if (event.status === "completed" && isNativeShellTool(event.tool)) {
                        const launched = event.result;
                        const launchedOutput = (launched?.output && typeof launched.output === "object"
                            ? launched.output
                            : {});
                        if (isPersistentRecord(input) || isPersistentRecord(launched?.metadata)) {
                            rememberPersistentShell(event.sessionID, stringIDs(event.id, launched?.metadata?.jobID, launched?.metadata?.shellID, launchedOutput.jobID, launchedOutput.shellID));
                        }
                    }
                    const result = event.status === "completed" ? event.result : undefined;
                    verificationStore.observe(event.sessionID, event.id, event.tool, input, extractV2OutputText(result?.output, result?.content), result?.metadata ?? {}, observedDirectory, event.status);
                }
                catch (error) {
                    recordGuardianEvent({
                        kind: "verification-unavailable",
                        session: sessionFingerprint(event.sessionID),
                        rules: ["verification-snapshot-unavailable"],
                        reasons: [{ rule: "verification-snapshot-unavailable", code: "verification-snapshot-unavailable" }],
                    }, directory);
                    const message = error instanceof Error ? error.message : "";
                    // Only Guardian's own static handoff messages are safe to surface.
                    const withheld = handoffPending
                        ? message.startsWith("[opencode-guardian handoff]")
                            ? message
                            : "[opencode-guardian handoff] subagent finalization failed; subagent result withheld."
                        : redactionRequired && !outputSanitized
                            ? "[OUTPUT REDACTED: sanitization failure]"
                            : undefined;
                    if (withheld === undefined)
                        return;
                    try {
                        if (event.status === "error") {
                            event.error = new Error(withheld);
                        }
                        else {
                            event.result = {
                                output: handoffPending
                                    ? { sessionID: handoffChildID, status: "failed", output: withheld }
                                    : withheld,
                                content: withheld,
                                metadata: handoffPending ? { sessionID: handoffChildID, status: "failed" } : {},
                            };
                        }
                    }
                    catch {
                        // Returning here would release the raw output, so reject with a static message.
                        recordGuardianEvent({
                            kind: "inspection-error",
                            session: sessionFingerprint(event.sessionID),
                            rules: ["engine-inspection-failed"],
                            reasons: [{ rule: "engine-inspection-failed", code: "engine-inspection-failed" }],
                        }, directory);
                        throw new Error("[opencode-guardian] Output withheld: unable to apply redaction");
                    }
                }
                finally {
                    if (tracked) {
                        clearForegroundHandoff(foregroundHandoffs, event.sessionID, event.id);
                    }
                }
            });
            if (!after || typeof after.dispose !== "function") {
                throw new Error("V2 execute.after registration has no disposer");
            }
            toolRegistrations.push(after);
            toolOutputProtectionReady = true;
            toolAfterReady = true;
        }
        catch {
            recordGuardianEvent({ kind: "verification-unavailable",
                rules: ["verification-snapshot-unavailable"] }, directory);
            if (sanitizerOpts) {
                controller.abort();
                toolPreflightReady = false;
                for (const registration of toolRegistrations.splice(0).reverse()) {
                    try {
                        await registration.dispose();
                    }
                    catch { }
                }
                for (const registration of registrations.splice(0).reverse()) {
                    try {
                        await registration.dispose();
                    }
                    catch { }
                }
                throw new Error("[opencode-guardian secrets] V2 execute.after security hook registration failed; POST redaction cannot be enabled safely.");
            }
            if (!strictPreflight) {
                toolPreflightReady = false;
                for (const registration of toolRegistrations.splice(0).reverse()) {
                    try {
                        await registration.dispose();
                    }
                    catch { }
                }
            }
        }
        registrations.push(...toolRegistrations);
    }
    if (shellHookAvailable) {
        try {
            const shellBefore = await context.shell.hook("create.before", async (event) => {
                if (controller.signal.aborted)
                    return;
                const eventRecord = event;
                const sid = typeof eventRecord.sessionID === "string" && eventRecord.sessionID.trim().length > 0
                    ? eventRecord.sessionID
                    : typeof eventRecord.env?.OPENCODE_SESSION_ID === "string" &&
                        eventRecord.env.OPENCODE_SESSION_ID.trim().length > 0
                        ? eventRecord.env.OPENCODE_SESSION_ID
                        : undefined;
                const candidateCwd = typeof eventRecord.cwd === "string" && eventRecord.cwd.trim().length > 0
                    ? eventRecord.cwd
                    : undefined;
                let runtimeDirectory;
                if (sid) {
                    const resolved = await resolveInspectionDirectory(sid, eventRecord);
                    if (resolved === undefined)
                        return;
                    runtimeDirectory = resolved;
                }
                else {
                    runtimeDirectory =
                        typeof eventRecord.location?.directory === "string" && eventRecord.location.directory.trim()
                            ? eventRecord.location.directory
                            : candidateCwd && isDirectoryInGuardianScope(directory, candidateCwd)
                                ? candidateCwd
                                : directory;
                }
                if (controller.signal.aborted)
                    return;
                if (!isDirectoryInGuardianScope(directory, runtimeDirectory))
                    return;
                const runtime = runtimeForDirectory(runtimeDirectory);
                if (runtime.config.enabled === false)
                    return;
                if (runtime.config.preflight?.enabled === true) {
                    inspectPreflight("shell", { command: eventRecord.command }, sid, runtimeDirectory, runtime.config.preflight?.shellTools, toastNotifier, runtime.config.preflight?.mode ?? "strict");
                }
            });
            if (!shellBefore || typeof shellBefore.dispose !== "function") {
                throw new Error("V2 shell.create.before hook did not return a valid registration.");
            }
            registrations.push(shellBefore);
            shellPreflightReady = true;
        }
        catch (error) {
            if (strictPreflight) {
                controller.abort();
                for (const registration of registrations.splice(0).reverse()) {
                    try {
                        await registration.dispose();
                    }
                    catch { }
                }
                throw new Error("[opencode-guardian preflight] V2 shell hook registration failed; strict preflight cannot be enabled.", { cause: error });
            }
        }
    }
    else if (strictPreflight) {
        recordGuardianEvent({
            kind: "verification-unavailable",
            rules: ["shell-preflight-unavailable"],
            reasons: [{ rule: "shell-preflight-unavailable", code: "shell-preflight-unavailable" }],
        }, directory);
    }
    if (sanitizerOpts && typeof context.session.hook !== "function") {
        controller.abort();
        for (const registration of registrations.splice(0).reverse()) {
            try {
                await registration.dispose();
            }
            catch { }
        }
        throw new Error("[opencode-guardian secrets] V2 session.context hook is unavailable; FINAL context redaction cannot be enabled safely.");
    }
    if (typeof context.session.hook === "function") {
        const taskRegistrations = [];
        let auxiliaryRegistrationStarted = false;
        try {
            const promptRegistration = await context.session.hook("prompt", async (event) => {
                if (isTrustedGuardianMetadata(event.sessionID, event.metadata, "visible") ||
                    isTrustedGuardianMetadata(event.sessionID, event.metadata, "remediation") ||
                    isTrustedMeshMessage(event, event.sessionID)) {
                    return;
                }
                const hadQueuedIdle = idleQueue.has(event.sessionID);
                const activePreIdle = preIdleControllers.get(event.sessionID);
                const resolvedDir = await resolveSessionDirectoryDetailed(event.sessionID);
                if (controller.signal.aborted) {
                    return;
                }
                if (isProjectLocalPluginInstall(directory) && !resolvedDir.verified) {
                    return;
                }
                const runtimeDirectory = resolvedDir.directory;
                if (!isGuardianOwnerForDirectory(instanceId, directory, runtimeDirectory)) {
                    return;
                }
                let runtime;
                try {
                    runtime = runtimeForDirectory(runtimeDirectory);
                }
                catch {
                    recordGuardianEvent({
                        kind: "inspection-error",
                        rules: ["config-reload-failed"],
                        reasons: [{ rule: "config-reload-failed", code: "config-reload-failed" }],
                    }, runtimeDirectory);
                    return;
                }
                if (runtime.config.enabled === false) {
                    return;
                }
                if (hadQueuedIdle)
                    idleQueue.forget(event.sessionID);
                if (activePreIdle) {
                    if (preIdleControllers.get(event.sessionID) === activePreIdle) {
                        preIdleControllers.delete(event.sessionID);
                    }
                    activePreIdle.abort();
                }
                const concurrentPreIdle = preIdleControllers.get(event.sessionID);
                if (concurrentPreIdle) {
                    preIdleControllers.delete(event.sessionID);
                    concurrentPreIdle.abort();
                }
                recentPreIdleCompletedAt.delete(event.sessionID);
                if (idleQueue.has(event.sessionID) &&
                    typeof event.messageID === "string" &&
                    event.messageID.length > 0) {
                    pendingPromptMessageIDs.delete(event.sessionID);
                    pendingPromptMessageIDs.set(event.sessionID, event.messageID);
                    while (pendingPromptMessageIDs.size > 512) {
                        const oldest = pendingPromptMessageIDs.keys().next().value;
                        if (oldest === undefined)
                            break;
                        pendingPromptMessageIDs.delete(oldest);
                    }
                }
                else {
                    pendingPromptMessageIDs.delete(event.sessionID);
                }
                releasePreInspectionLease(event.sessionID);
                releaseRemediationLeaseForSession(event.sessionID, instanceId);
                invalidateActiveMeshHandoff(event.sessionID);
                clearOwnMeshIntervention(event.sessionID);
                foregroundHandoffs.delete(event.sessionID);
                pruneStaleBackgroundJobs(event.sessionID);
                if (!sessionBackgroundJobs.has(event.sessionID)) {
                    backgroundSessions.delete(event.sessionID);
                }
                toastNotifier[INTERVENTION_TRACKER]?.noteHumanPrompt(event.sessionID);
                verificationStore.beginTurn(event.sessionID);
            });
            if (!promptRegistration || typeof promptRegistration.dispose !== "function") {
                throw new Error("V2 prompt hook did not return a valid registration.");
            }
            taskRegistrations.push(promptRegistration);
            const sanitizeV2ModelRequest = async (event) => {
                const runtimeDirectory = await resolveInspectionDirectory(event.sessionID, event);
                if (runtimeDirectory === undefined)
                    return undefined;
                if (!isDirectoryInGuardianScope(directory, runtimeDirectory))
                    return undefined;
                const runtime = runtimeForDirectory(runtimeDirectory);
                if (runtime.config.enabled === false)
                    return runtime;
                if (Array.isArray(event.messages)) {
                    const filtered = event.messages.filter((message) => !isTrustedGuardianMetadata(event.sessionID, message.metadata, "visible"));
                    const lastBefore = event.messages[event.messages.length - 1];
                    const lastAfter = filtered[filtered.length - 1];
                    if (!(lastBefore?.role !== "assistant" && lastAfter?.role === "assistant")) {
                        event.messages = filtered;
                    }
                }
                if (!runtime.sanitizer)
                    return runtime;
                if (Array.isArray(event.messages)) {
                    event.messages = sanitizeMessages(event.messages, runtime.sanitizer);
                }
                if (Array.isArray(event.system)) {
                    const sanitizedSystem = sanitizeObject(event.system, runtime.sanitizer).sanitized;
                    event.system = Array.isArray(sanitizedSystem)
                        ? sanitizedSystem
                        : [{
                                type: "text",
                                text: "[OUTPUT REDACTED: sanitization failure]",
                                metadata: { "opencode-guardian": true },
                            }];
                }
                return runtime;
            };
            const contextRegistration = await context.session.hook("context", async (event) => {
                await sanitizeV2ModelRequest(event);
            });
            if (!contextRegistration || typeof contextRegistration.dispose !== "function") {
                throw new Error("V2 context hook did not return a valid registration.");
            }
            taskRegistrations.push(contextRegistration);
            // The next request may belong to a different project, or follow a
            // configuration update. Register every model boundary up front and
            // consult the active request's settings inside the callback.
            auxiliaryRegistrationStarted = true;
            for (const kind of ["compaction", "generate", "title"]) {
                const registration = await context.session.hook(kind, async (event) => {
                    await sanitizeV2ModelRequest(event);
                });
                if (!registration || typeof registration.dispose !== "function") {
                    throw new Error("V2 auxiliary model hook did not return a valid registration.");
                }
                taskRegistrations.push(registration);
            }
            registrations.push(...taskRegistrations);
            modelRequestProtectionReady = true;
            try {
                const expIdleReg = await context.session.hook("experimental.idle", async (event) => {
                    if (controller.signal.aborted ||
                        typeof event.sessionID !== "string" ||
                        event.sessionID.length === 0) {
                        return;
                    }
                    const sid = event.sessionID;
                    const bg = event.background;
                    const ownBg = Array.isArray(bg)
                        ? bg.filter((job) => {
                            if (isPersistentJob(job, persistentShells.get(sid)))
                                return false;
                            if (!job || typeof job !== "object")
                                return true;
                            const jobSid = job.sessionID;
                            return typeof jobSid !== "string" || jobSid.length === 0 || jobSid === sid;
                        })
                        : [];
                    if (ownBg.length > 0) {
                        const now = Date.now();
                        const keys = new Map();
                        for (const job of ownBg) {
                            const key = backgroundJobKey(job) ?? "__anonymous__";
                            keys.set(key, backgroundJobEntry(job, key, now));
                        }
                        sessionBackgroundJobs.delete(sid);
                        sessionBackgroundJobs.set(sid, keys);
                        while (sessionBackgroundJobs.size > 512) {
                            const oldest = sessionBackgroundJobs.keys().next().value;
                            if (oldest === undefined)
                                break;
                            sessionBackgroundJobs.delete(oldest);
                        }
                        backgroundSessions.delete(sid);
                        backgroundSessions.add(sid);
                        if (backgroundSessions.size > 512) {
                            const oldest = backgroundSessions.values().next().value;
                            if (oldest !== undefined)
                                backgroundSessions.delete(oldest);
                        }
                        return;
                    }
                    sessionBackgroundJobs.delete(sid);
                    backgroundSessions.delete(sid);
                    // OpenCode v2.3.0+ awaits `experimental.idle` JUST BEFORE transitioning
                    // a session to idle (and before delivering `<background-result>` to a parent).
                    // Inspecting and admitting remediation synthetics here keeps the child in
                    // the same execution so managers never receive premature un-remediated results.
                    if (typeof context.session.context !== "function" ||
                        typeof context.session.synthetic !== "function") {
                        return;
                    }
                    const prevPreIdle = preIdleControllers.get(sid);
                    if (prevPreIdle) {
                        preIdleControllers.delete(sid);
                        prevPreIdle.abort();
                    }
                    const preIdleAbort = new AbortController();
                    const onPluginAbort = () => preIdleAbort.abort();
                    if (controller.signal.aborted) {
                        preIdleAbort.abort();
                        return;
                    }
                    controller.signal.addEventListener("abort", onPluginAbort, { once: true });
                    preIdleControllers.set(sid, preIdleAbort);
                    while (preIdleControllers.size > 512) {
                        const oldestKey = preIdleControllers.keys().next().value;
                        if (oldestKey === undefined || oldestKey === sid)
                            break;
                        const oldestCtrl = preIdleControllers.get(oldestKey);
                        preIdleControllers.delete(oldestKey);
                        oldestCtrl?.abort();
                    }
                    try {
                        const preLeaseHolder = tryAcquirePreInspectionLease(sid);
                        const inspected = await runV2SessionIdleInspection(sid, undefined, preIdleAbort.signal, preLeaseHolder);
                        if (inspected && !preIdleAbort.signal.aborted) {
                            recentPreIdleCompletedAt.delete(sid);
                            recentPreIdleCompletedAt.set(sid, Date.now());
                            while (recentPreIdleCompletedAt.size > 512) {
                                const oldest = recentPreIdleCompletedAt.keys().next().value;
                                if (oldest === undefined)
                                    break;
                                recentPreIdleCompletedAt.delete(oldest);
                            }
                        }
                    }
                    catch {
                        // Never propagate an unhandled error from experimental.idle into the host loop.
                    }
                    finally {
                        controller.signal.removeEventListener("abort", onPluginAbort);
                        if (preIdleControllers.get(sid) === preIdleAbort) {
                            preIdleControllers.delete(sid);
                        }
                    }
                });
                if (expIdleReg && typeof expIdleReg.dispose === "function") {
                    registrations.push(expIdleReg);
                }
            }
            catch {
                // Optional v2.3.0+ experimental.idle hook; absent on older/minimal test hosts.
            }
        }
        catch {
            // Never leave a partial task/security hook group installed.
            await Promise.allSettled(taskRegistrations.map((registration) => Promise.resolve().then(() => registration.dispose())));
            recordGuardianEvent({ kind: "inspection-error" }, directory);
            if (sanitizerOpts || auxiliaryRegistrationStarted) {
                controller.abort();
                for (const registration of registrations.splice(0).reverse()) {
                    try {
                        await registration.dispose();
                    }
                    catch { }
                }
                throw new Error("[opencode-guardian secrets] V2 session context security hook registration failed; FINAL context redaction cannot be enabled safely.");
            }
        }
    }
    const eventLoop = async () => {
        if (!events)
            return;
        let activeEvents = events;
        // A terminated stream must never disable session inspection silently.
        // Retry a bounded number of consecutive failures (resetting after a healthy
        // run of >= 30s) and keep strict tool hooks registered.
        const HEALTHY_STREAM_RESET_MS = 30_000;
        for (let attempt = 0; attempt < 3 && !controller.signal.aborted; attempt++) {
            const streamStartedAt = Date.now();
            try {
                if (!activeEvents) {
                    const next = context.event.subscribe({ signal: controller.signal });
                    if (!next || typeof next[Symbol.asyncIterator] !== "function") {
                        throw new Error("V2 event resubscription did not return an async iterable.");
                    }
                    activeEvents = next;
                }
                for await (const event of activeEvents) {
                    if (controller.signal.aborted)
                        break;
                    const eventData = event;
                    const eventPayload = eventData.data ?? eventData.properties;
                    const extractEventSessionID = () => eventData.data?.sessionID ??
                        eventData.data?.info?.id ??
                        eventData.data?.id ??
                        eventData.properties?.sessionID ??
                        eventData.properties?.info?.id ??
                        eventData.properties?.id ??
                        eventData.sessionID;
                    const eventLocationDir = typeof eventPayload?.location?.directory === "string" && eventPayload.location.directory.trim()
                        ? eventPayload.location.directory
                        : typeof eventData.location?.directory === "string" && eventData.location.directory.trim()
                            ? eventData.location.directory
                            : undefined;
                    if (!eventLocationDir || isGuardianOwnerForDirectory(instanceId, directory, eventLocationDir)) {
                        streamWatcher.dispatch(event);
                    }
                    if (eventData.type === "session.created" || eventData.type === "session.forked") {
                        const createdSessionID = extractEventSessionID();
                        if (createdSessionID) {
                            const createdDirectory = eventPayload?.location?.directory ?? eventData.location?.directory;
                            if (typeof createdDirectory === "string" && createdDirectory.trim()) {
                                rememberSessionDirectory(createdSessionID, createdDirectory);
                            }
                        }
                    }
                    if (eventData.type === "session.deleted") {
                        const deletedSessionID = extractEventSessionID();
                        if (deletedSessionID) {
                            const deletedDirectory = sessionDirectories.get(deletedSessionID) ?? eventLocationDir;
                            forgetQueuedIdle(deletedSessionID);
                            streamWatcher.forget(deletedSessionID);
                            forgetProcessSession(deletedSessionID);
                            releaseRemediationLeaseForSession(deletedSessionID);
                            toastNotifier.clear?.(deletedSessionID);
                            clearInterventionSnapshot(deletedSessionID);
                            forgetSessionRuntime(deletedSessionID);
                            verificationStore.forget(deletedSessionID);
                            backgroundSessions.delete(deletedSessionID);
                            sessionBackgroundJobs.delete(deletedSessionID);
                            persistentShells.delete(deletedSessionID);
                            foregroundHandoffs.delete(deletedSessionID);
                            clearAgentCapability(deletedSessionID);
                            forgetMeshSession(deletedSessionID, deletedDirectory);
                            provenanceSessions.delete(deletedSessionID);
                        }
                        continue;
                    }
                    if (eventData.type === "session.execution.failed" ||
                        eventData.type === "session.execution.interrupted") {
                        const failedSessionID = extractEventSessionID();
                        if (failedSessionID) {
                            forgetQueuedIdle(failedSessionID);
                            foregroundHandoffs.delete(failedSessionID);
                            backgroundSessions.delete(failedSessionID);
                            sessionBackgroundJobs.delete(failedSessionID);
                            releaseRemediationLeaseForSession(failedSessionID);
                        }
                        continue;
                    }
                    if (eventData.type === "session.permissions") {
                        const permissionSessionID = extractEventSessionID();
                        if (permissionSessionID) {
                            clearAgentCapability(permissionSessionID);
                            const perms = eventData.data?.permissions ?? eventData.properties?.permissions;
                            if (Array.isArray(perms)) {
                                cacheV2SessionPermissions(permissionSessionID, perms);
                            }
                        }
                        continue;
                    }
                    if (eventData.type === "session.agent.selected") {
                        const selectedSessionID = extractEventSessionID();
                        if (selectedSessionID) {
                            clearAgentCapability(selectedSessionID);
                        }
                        continue;
                    }
                    if (eventData.type === "session.moved") {
                        const movedSessionID = extractEventSessionID();
                        if (movedSessionID) {
                            forgetQueuedIdle(movedSessionID);
                            streamWatcher.forget(movedSessionID);
                            forgetProcessSession(movedSessionID);
                            releaseRemediationLeaseForSession(movedSessionID);
                            toastNotifier.clear?.(movedSessionID);
                            clearInterventionSnapshot(movedSessionID);
                            forgetSessionRuntime(movedSessionID);
                            const movedDirectory = eventPayload?.location?.directory ?? eventData.location?.directory;
                            if (typeof movedDirectory === "string" && movedDirectory.trim()) {
                                rememberSessionDirectory(movedSessionID, movedDirectory);
                            }
                            verificationStore.forget(movedSessionID);
                            backgroundSessions.delete(movedSessionID);
                            sessionBackgroundJobs.delete(movedSessionID);
                            foregroundHandoffs.delete(movedSessionID);
                            clearAgentCapability(movedSessionID);
                            forgetGuardianProvenance(movedSessionID);
                            provenanceSessions.delete(movedSessionID);
                        }
                        continue;
                    }
                    if (eventData.type === "agent.updated" || eventData.type === "plugin.updated") {
                        clearAllAgentCapabilities();
                        continue;
                    }
                    if (eventData.type === "experimental.job.updated") {
                        const jobInfo = eventPayload?.info;
                        const jobSessionID = typeof jobInfo?.sessionID === "string" && jobInfo.sessionID.length > 0
                            ? jobInfo.sessionID
                            : undefined;
                        if (jobSessionID) {
                            const jobStatus = typeof jobInfo?.status === "string" ? jobInfo.status : undefined;
                            if (jobStatus === "running") {
                                if (isPersistentJob(jobInfo, persistentShells.get(jobSessionID)))
                                    continue;
                                const now = Date.now();
                                const key = backgroundJobKey(jobInfo) ?? "__anonymous__";
                                const jobs = sessionBackgroundJobs.get(jobSessionID) ?? new Map();
                                jobs.delete(key);
                                jobs.set(key, backgroundJobEntry(jobInfo, key, now));
                                while (jobs.size > 128) {
                                    const oldestKey = jobs.keys().next().value;
                                    if (oldestKey === undefined)
                                        break;
                                    jobs.delete(oldestKey);
                                }
                                sessionBackgroundJobs.delete(jobSessionID);
                                sessionBackgroundJobs.set(jobSessionID, jobs);
                                while (sessionBackgroundJobs.size > 512) {
                                    const oldest = sessionBackgroundJobs.keys().next().value;
                                    if (oldest === undefined)
                                        break;
                                    sessionBackgroundJobs.delete(oldest);
                                }
                                backgroundSessions.delete(jobSessionID);
                                backgroundSessions.add(jobSessionID);
                                while (backgroundSessions.size > 512) {
                                    const oldest = backgroundSessions.values().next().value;
                                    if (oldest === undefined)
                                        break;
                                    backgroundSessions.delete(oldest);
                                }
                            }
                            else if (jobStatus === "completed" ||
                                jobStatus === "error" ||
                                jobStatus === "cancelled") {
                                const set = sessionBackgroundJobs.get(jobSessionID);
                                if (set) {
                                    const specificCandidates = [
                                        jobInfo?.jobID,
                                        jobInfo?.shellID,
                                        jobInfo?.childSessionID,
                                        jobInfo?.id,
                                    ];
                                    let deletedSpecific = false;
                                    for (const candidate of specificCandidates) {
                                        if (typeof candidate === "string" && candidate.length > 0 && set.delete(candidate)) {
                                            deletedSpecific = true;
                                        }
                                    }
                                    if (!deletedSpecific) {
                                        for (const candidate of [
                                            backgroundJobKey(jobInfo),
                                            typeof jobInfo?.path === "string" && typeof jobInfo?.kind === "string"
                                                ? `${jobInfo.kind}:${jobInfo.path}`
                                                : undefined,
                                            typeof jobInfo?.path === "string" ? jobInfo.path : undefined,
                                            jobInfo?.kind,
                                            "__anonymous__",
                                        ]) {
                                            if (typeof candidate === "string" && candidate.length > 0) {
                                                set.delete(candidate);
                                            }
                                        }
                                    }
                                    if (set.size === 0) {
                                        sessionBackgroundJobs.delete(jobSessionID);
                                        backgroundSessions.delete(jobSessionID);
                                    }
                                }
                                else {
                                    backgroundSessions.delete(jobSessionID);
                                }
                                recentPreIdleCompletedAt.delete(jobSessionID);
                            }
                        }
                        continue;
                    }
                    if (eventData.type === "config.updated") {
                        defaultRuntimeSecrets.refreshEnv();
                        clearAllAgentCapabilities();
                        refreshCachedRuntimes();
                        continue;
                    }
                    const isNewTurnActivity = eventData.type === "session.execution.started" ||
                        eventData.type === "session.text.started" ||
                        eventData.type === "session.reasoning.started" ||
                        (eventData.type === "session.status" &&
                            (eventData.data?.status?.type ?? eventData.properties?.status?.type) !== "idle");
                    if (isNewTurnActivity) {
                        const activeSid = extractEventSessionID();
                        if (activeSid)
                            recentPreIdleCompletedAt.delete(activeSid);
                        continue;
                    }
                    const idleEvent = eventData.type === "session.idle" ||
                        eventData.type === "session.execution.succeeded" ||
                        (eventData.type === "session.status" &&
                            (eventData.data?.status?.type ?? eventData.properties?.status?.type) === "idle");
                    if (!idleEvent)
                        continue;
                    const sessionID = extractEventSessionID();
                    if (!sessionID)
                        continue;
                    if (eventLocationDir && !isGuardianOwnerForDirectory(instanceId, directory, eventLocationDir)) {
                        continue;
                    }
                    // Acquire a short-TTL pre-inspection lease synchronously on turn completion so
                    // sibling orchestrators cannot race ahead and close a child task during the
                    // idleQueue coalescing / async context-fetch window. Skip if experimental.idle
                    // is already running or just finished inspecting this turn to avoid flashing
                    // a spurious pre-inspection lease on a clean idle transition.
                    const recentPreIdleTs = recentPreIdleCompletedAt.get(sessionID);
                    if (recentPreIdleTs !== undefined && Date.now() - recentPreIdleTs >= 2_000) {
                        recentPreIdleCompletedAt.delete(sessionID);
                    }
                    const recentlyHandledByPreIdle = preIdleControllers.has(sessionID) ||
                        (recentPreIdleTs !== undefined && Date.now() - recentPreIdleTs < 2_000);
                    const preLeaseHolder = recentlyHandledByPreIdle
                        ? undefined
                        : tryAcquirePreInspectionLease(sessionID, eventLocationDir);
                    idleQueue.enqueue(sessionID, async (idleSignal) => {
                        await runV2SessionIdleInspection(sessionID, eventLocationDir, idleSignal, preLeaseHolder);
                    }, preLeaseHolder !== undefined
                        ? () => releasePreInspectionLease(sessionID, preLeaseHolder)
                        : undefined);
                }
                if (controller.signal.aborted)
                    return;
                throw new Error("V2 event stream ended before plugin teardown.");
            }
            catch {
                activeEvents = undefined;
                if (controller.signal.aborted)
                    return;
                recordGuardianEvent({ kind: "inspection-error",
                    rules: ["v2-event-stream-error"],
                    reasons: [{ rule: "v2-event-stream-error", code: "v2-event-stream-error" }],
                }, directory);
                // Record only the redacted error; never write host exceptions to the TUI.
            }
            if (Date.now() - streamStartedAt >= HEALTHY_STREAM_RESET_MS) {
                attempt = -1;
                continue;
            }
            if (attempt === 2) {
                // Final inspection-error remains visible in the status panel.
                return;
            }
            await new Promise((resolve) => {
                const onAbort = () => {
                    clearTimeout(timer);
                    controller.signal.removeEventListener("abort", onAbort);
                    resolve();
                };
                const timer = setTimeout(() => {
                    controller.signal.removeEventListener("abort", onAbort);
                    resolve();
                }, 200 * (attempt + 1));
                if (controller.signal.aborted)
                    onAbort();
                else
                    controller.signal.addEventListener("abort", onAbort, { once: true });
            });
        }
    };
    const unregisterGuardianCapability = registerGuardianCapability(directory);
    recordGuardianEvent({ kind: "runtime-started", runtime: "v2", preflight: strictPreflight ? "active" : "disabled" }, directory);
    if (events) {
        void eventLoop();
    }
    else {
        recordGuardianEvent({
            kind: "inspection-error",
            rules: ["v2-event-stream-unavailable"],
            reasons: [{
                    rule: "v2-event-stream-unavailable",
                    code: "v2-event-stream-unavailable",
                }],
        }, directory);
    }
    return async () => {
        controller.abort();
        for (const preIdleCtrl of preIdleControllers.values()) {
            preIdleCtrl.abort();
        }
        preIdleControllers.clear();
        recentPreIdleCompletedAt.clear();
        pendingPromptMessageIDs.clear();
        streamWatcher.clear();
        await streamWatcher.drain();
        for (const sessionID of Array.from(activeRemediationLeases.keys())) {
            releaseRemediationLeaseForSession(sessionID, instanceId);
        }
        preInspectionLeases.clear();
        verificationStore.clear();
        foregroundHandoffs.clear();
        backgroundSessions.clear();
        sessionBackgroundJobs.clear();
        persistentShells.clear();
        for (const timer of interventionExpiryTimers.values()) {
            clearTimeout(timer);
        }
        interventionExpiryTimers.clear();
        interventionSnapshots.clear();
        for (const sessionID of sessionDirectories.keys()) {
            clearAgentCapability(sessionID);
        }
        sessionDirectories.clear();
        for (const sessionID of provenanceSessions) {
            forgetGuardianProvenance(sessionID);
            clearAgentCapability(sessionID);
        }
        provenanceSessions.clear();
        unregisterGuardianCapability();
        for (const registration of registrations.splice(0).reverse()) {
            try {
                await registration.dispose();
            }
            catch {
                // An optional disposer failing must not prevent remaining cleanup.
            }
        }
    };
};
/**
 * OpenCode V2 Plugin Definition.
 */
export const OpencodeGuardian = {
    id: "opencode-guardian",
    setup,
};
export const OpencodeGuard = OpencodeGuardian;
export default OpencodeGuardian;
