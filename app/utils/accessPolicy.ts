import type { AccessPolicy, ConsoleState, Developer } from "~~/shared/console";

type Rules = Pick<Developer, "sets" | "grants" | "denies">;

export function canEditAccess(state: ConsoleState, target?: Developer) {
  if (!target) return false;
  if (state.google)
    return state.actor === "google" && target.id === state.actor;
  return (
    state.actor !== target.id &&
    !target.base.includes("access.update") &&
    state.permissions.includes("access.update")
  );
}

// Both the editor and the review dialog preview exactly the same IAM ceiling.
export function previewAccess(
  person: Developer,
  draft: Rules,
  sets: AccessPolicy["sets"],
) {
  function allowed(rules: Rules) {
    const inherited = rules.sets.flatMap((name) => sets[name]);
    return new Set(
      person.base.filter(
        (key) =>
          (inherited.includes(key) || rules.grants.includes(key)) &&
          !rules.denies.includes(key),
      ),
    );
  }
  const before = allowed(person);
  const after = allowed(draft);
  const changes = [
    ["Added sets", draft.sets.filter((name) => !person.sets.includes(name))],
    ["Removed sets", person.sets.filter((name) => !draft.sets.includes(name))],
    ["New grants", draft.grants.filter((key) => !person.grants.includes(key))],
    [
      "Removed grants",
      person.grants.filter((key) => !draft.grants.includes(key)),
    ],
    ["New denies", draft.denies.filter((key) => !person.denies.includes(key))],
    [
      "Removed denies",
      person.denies.filter((key) => !draft.denies.includes(key)),
    ],
  ] as const;
  return {
    person,
    effective: after,
    gained: [...after].filter((key) => !before.has(key)),
    lost: [...before].filter((key) => !after.has(key)),
    changes: changes.filter(([, keys]) => keys.length),
  };
}
