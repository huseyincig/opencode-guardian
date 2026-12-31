import { type MeshInterventionRecord } from "./types.js";
export declare function recordMeshIntervention(record: MeshInterventionRecord): void;
export declare function getLatestMeshIntervention(sessionID: string, maxAgeMs?: number): MeshInterventionRecord | undefined;
export declare function clearMeshIntervention(sessionID: string): void;
