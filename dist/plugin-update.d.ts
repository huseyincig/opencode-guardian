export interface PluginUpdateStatus {
    current: string;
    latest?: string;
    updateAvailable: boolean;
    installKind: "npm" | "source";
    pinnedSpec?: string;
    restartRequired?: boolean;
    checkedAt?: string;
}
export interface UpdatePluginOutput {
    ok: boolean;
    status: "updated" | "up_to_date" | "pinned" | "unsupported" | "in_progress" | "failed";
    current?: string;
    latest?: string;
    restartRequired?: boolean;
    command?: string;
    message: string;
}
export interface PluginUpdateCliResult {
    code: number | null;
    stdout: string;
    stderr: string;
    errorCode?: string | undefined;
    timedOut?: boolean | undefined;
}
export interface PluginUpdateDeps {
    packageRoot: string;
    directory?: string | undefined;
    signal?: AbortSignal | undefined;
    listPlugins?: ((input?: {
        location?: {
            directory?: string;
        };
    }) => Promise<unknown>) | undefined;
    fetcher?: typeof fetch | undefined;
    now?: (() => number) | undefined;
    env?: NodeJS.ProcessEnv | undefined;
    runCli?: ((command: string, args: readonly string[], options: {
        cwd?: string | undefined;
        env: NodeJS.ProcessEnv;
        timeoutMs: number;
    }) => Promise<PluginUpdateCliResult>) | undefined;
}
export interface PluginUpdateManager {
    getStatus(options?: {
        refresh?: boolean | undefined;
        directory?: string | undefined;
        /** `false` answers from the registry cache without any network I/O. */
        allowNetwork?: boolean | undefined;
        /** Answer from the registry cache and let a due check finish on its own; ignored with `refresh`. */
        background?: boolean | undefined;
    }): Promise<PluginUpdateStatus>;
    applyUpdate(options: {
        confirm: boolean;
        directory?: string | undefined;
    }): Promise<UpdatePluginOutput>;
}
export declare function createGuardianUpdateManager(deps: PluginUpdateDeps): PluginUpdateManager;
