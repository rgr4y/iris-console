// Only the filtered session and provider responses cross the browser boundary.
export interface Developer {
  id: string;
  name: string;
  email: string;
  base: string[];
  sets: string[];
  grants: string[];
  denies: string[];
}
export interface Resource {
  slot?: string;
  provider?: string;
  attributes?: Record<string, string>;
  id: string;
  kind: string;
  detail: string;
  health?: {
    units: number;
    unit: string;
    status: "Idle" | "Unknown" | "Healthy";
  };
  cpu?: string;
  memory?: string;
  min?: number;
  max?: number;
  raw?: object;
  path?: string;
}
export interface AccessPolicy {
  users: Developer[];
  sets: Record<string, string[]>;
  catalog: Record<string, string>;
}
export interface AuditRecord {
  id: string;
  time: string;
  actor: string;
  method: string;
  path: string;
  status: "Applied" | "Rejected" | "Requested" | "Approved" | "Denied";
  target: string;
  detail: string;
}
export interface Session extends Partial<AccessPolicy> {
  actor: string;
  iamMode: "google" | "fixture";
  google?: boolean;
  account?: { name: string; email: string; picture?: string };
  preview?: boolean;
  expires?: number;
  identities: Pick<Developer, "id" | "name">[];
  version: number;
  permissions: string[];
  permissionHelp?: Record<string, string>;
  serving?: string;
  /** When this browser received the snapshot (ISO, set client-side). */
  loadedAt?: string;
  audit?: AuditRecord[];
  resources: Resource[];
}
export interface Revision {
  id: string;
  title: string;
  commit: string;
  time: string;
  serving: boolean;
}
export interface ConsoleState extends Session {
  logs: { time: string; service: string; severity: string; message: string }[];
  revisions: Revision[];
  builds: { id: string; status: string; createTime: string }[];
  requests: Record<number, number[]>;
}
export type ScaleChange = {
  action: "compute.scale";
  resource: string;
  min: number;
  max: number;
};
export type ReleaseChange = {
  action: "jobs.run" | "releases.rollback";
  resource: string;
};
export type AccessChange = { action: "access.update"; resource: string } & Pick<
  Developer,
  "sets" | "grants" | "denies"
>;
export type ConsoleChange = ScaleChange | ReleaseChange | AccessChange;

export interface SecretMetadata {
  id: string;
  version: number;
  bindings: { resource: string; kind: string; version: number | "latest" }[];
  complete: boolean;
  versions: number[];
}
export interface SecretReveal {
  value: string;
  version: number;
}
