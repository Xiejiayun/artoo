import type { CiCheckSummaryV1, DeliveryExecutorKind, VersionRefV1 } from "@artoo/domain";

export class UnsupportedDeliveryExecutorError extends Error {
  readonly code = "UNSUPPORTED_DELIVERY_EXECUTOR" as const;
  constructor(kind: string) {
    super(`UNSUPPORTED_DELIVERY_EXECUTOR: delivery executor '${kind}' is not registered`);
    this.name = "UnsupportedDeliveryExecutorError";
  }
}

export interface GitPrOpenRequest {
  readonly owner: string;
  readonly repo: string;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly title: string;
  readonly body: string;
  readonly candidateVersion: VersionRefV1;
  readonly manifestDigest: string;
}

export interface GitPrOpenReceipt {
  readonly prNumber: number;
  readonly prUrl: string;
  readonly created: boolean;
  readonly headSha: string;
}

export interface GitPrMergeObservation {
  readonly merged: boolean;
  readonly mergeCommitSha: string | null;
  readonly state: "open" | "closed";
}

export interface DeliveryExecutor<TKind extends DeliveryExecutorKind = DeliveryExecutorKind> {
  readonly kind: TKind;
}

export class DeliveryExecutorRegistry {
  readonly #executors = new Map<DeliveryExecutorKind, DeliveryExecutor>();

  register<T extends DeliveryExecutor>(executor: T): this {
    this.#executors.set(executor.kind, executor);
    return this;
  }

  resolve<T extends DeliveryExecutor = DeliveryExecutor>(kind: DeliveryExecutorKind): T {
    const exec = this.#executors.get(kind);
    if (!exec) throw new UnsupportedDeliveryExecutorError(kind);
    return exec as T;
  }
}

export type FetchLike = (
  url: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface GitPrExecutor extends DeliveryExecutor<"git_pr"> {
  openOrUpdatePr(req: GitPrOpenRequest): Promise<GitPrOpenReceipt>;
  checkCiStatus(owner: string, repo: string, commitSha: string): Promise<CiCheckSummaryV1>;
  observeMergeStatus(owner: string, repo: string, prNumber: number): Promise<GitPrMergeObservation>;
  withdrawUnmergedPr(owner: string, repo: string, prNumber: number): Promise<{ closed: boolean; labeled: boolean }>;
}
