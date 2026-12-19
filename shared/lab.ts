// Browser-safe projections only. The operation catalog and mutations stay server-side.
export type Value = string | number | boolean;
export type Values = Record<string, Value>;
export type Option = { label: string; value: string };
export type Tone =
  "primary" | "success" | "error" | "warning" | "info" | "neutral";
export interface Scope {
  id: string;
  organization: string;
  project: string;
  region: string;
  app: string;
  environment: string;
  resource: string;
  revision: string;
  deployed: string;
  requests: number;
  errors: number;
  previews: number;
  status: string;
}
export interface Context {
  roles: Option[];
  scopes: Scope[];
  role: string;
  version: number;
}
export interface Field {
  key: string;
  label: string;
  kind: "text" | "number" | "select" | "toggle" | "textarea" | "date" | "time";
  value: Value;
  description?: string;
  options?: Option[];
  min?: number;
  max?: number;
  optional?: boolean;
  when?: { key: string; value: Value };
}
export interface Action {
  id: string;
  label: string;
  description: string;
  fields: Field[];
  destructive?: boolean;
  disabled?: string;
  readOnly?: boolean;
  rowOnly?: boolean;
}
export interface Link {
  href?: string;
  label: string;
  view?: string;
  action?: string;
  values?: Values;
  scope?: string;
}
export interface Row {
  id: string;
  cells: Record<string, string>;
  tone?: Tone;
  status?: string;
  links?: Link[];
  details?: Record<string, unknown>;
}
export interface Section {
  title: string;
  description?: string;
  rows: Row[];
  empty?: string;
}
export interface View {
  id: string;
  group: string;
  title: string;
  description: string;
  status?: string;
  tone?: Tone;
  facts?: Record<string, string>;
  sections: Section[];
  actions: Action[];
  links?: Link[];
  notice?: string;
}
export interface Event {
  id: string;
  time: string;
  role: string;
  scope: string;
  action: string;
  result: string;
  detail: string;
}
export interface Snapshot extends Context {
  stack?: import("./console").Resource[];
  stagedDeployment?: {
    count: number;
    reviewAction: Action;
    deployAction?: Action;
  };
  scope: Scope;
  views: View[];
  events: Event[];
}
export interface Draft {
  id: string;
  title: string;
  target: string;
  summary: string;
  changes: Record<string, string | Record<string, unknown> | unknown[]>;
  warnings: string[];
  destructive: boolean;
  readOnly: boolean;
}
export interface Outcome {
  copy?: { label: string; text: string }[];
  id: string;
  status: "verified" | "pending" | "partial" | "failed" | "unknown" | "inspected";
  title: string;
  detail: string;
  facts?: Record<string, string>;
  sections?: Section[];
  links?: Link[];
}
