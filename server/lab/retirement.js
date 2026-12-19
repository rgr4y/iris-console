import { items } from "../../operations/data/model.js";
import { inUse } from "../../operations/integrations/common.js";

export function pruneRetiredIntegrationMetadata(db, project) {
  const integrations = db.orgs[project]?.integrations;
  if (!integrations) return;
  // Use the full project inventory. A restricted actor's visible scopes omit
  // environments that may still own or use this metadata.
  const live = new Set(
    db.scopes
      .filter((scope) => scope.project === project)
      .map((scope) => scope.id),
  );
  for (const provider of [integrations.mail, integrations.gateway]) {
    if (provider)
      provider.keys = provider.keys.filter(
        (key) => live.has(key.scope) || inUse(provider.attachments, key.id),
      );
  }
  const mail = integrations.mail;
  if (!mail) return;
  for (const [domain, owner] of Object.entries(mail.domainScopes ?? {})) {
    if (
      live.has(owner) ||
      Object.values(mail.attachments).some(
        ({ active, desired, captured }) =>
          active?.domain === domain ||
          desired?.domain === domain ||
          captured?.some(({ desired }) => desired?.domain === domain),
      )
    )
      continue;
    delete mail.domainScopes[domain];
    delete mail.domains[domain];
  }
}

export function retireBindings(db, project, target) {
  const org = db.orgs[project];
  if (org.network)
    org.network.routes = org.network.routes.filter(
      (route) => route.scope !== target,
    );

  for (const scope of db.scopes.filter((scope) => scope.project === project)) {
    const network = db.states[scope.id]?.network;
    for (const access of [network?.ingress, network?.plan]) {
      if (access) access.allowed = access.allowed.filter((id) => id !== target);
    }
  }

  if (org.data) {
    for (const resource of items(org.data)) delete resource.clients[target];
  }

  const integrations = org.integrations;
  if (!integrations) return;
  if (integrations.mail) delete integrations.mail.attachments[target];
  if (integrations.gateway) delete integrations.gateway.attachments[target];
  if (integrations.apiMcp) {
    const api = integrations.apiMcp;
    api.tokens = api.tokens.filter((token) => token.scope !== target);
    for (const [principal, grant] of Object.entries(api.grants)) {
      if (grant.scope === target) delete api.grants[principal];
    }
  }
  pruneRetiredIntegrationMetadata(db, project);
}
