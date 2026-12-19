---
name: iris-nuxt-ui
description: Use first for any Iris Console UI work, including Vue templates, forms, charts, resource blocks, navigation, and fixes. Locate the installed Nuxt UI primitive and reuse the existing Iris composition.
---

# Reuse the existing interface

1. Run `pnpm ui:find <interaction>` from the checkout. Try `dialog`, `drawer`, `checkbox`, `table`, or a component name. With no query it lists the installed components. Inspect the reported usage and the installed `.vue.d.ts` before writing the template. If examples are needed, consult the linked [Nuxt UI catalog](https://ui.nuxt.com/docs/components) for examples.
2. Reuse the existing application view or composable. For a resource, extend `StackBoard.vue`. Use `JsonResponse.vue` for all structured API details. Use the existing `SandboxWorkspace.vue` renderer and catalog fields for training workflows. For a consequential change, emit a typed action to the page. It calls `ActionReview.review(input)` and submits only on `confirm`. Add explicit prompt copy and eligibility checks for a new action. For actor selection and grants use `Access.vue` and the shared console contract. Check `app/pages/index.vue` for visibility and routing.
3. Compose Nuxt UI directly. Use its slots, semantic colors and `ui` props. Keep `app/app.config.ts` and `app/main.css` aligned with the approved exports. Put global refinements in `app/theme.css`. Bundle new Heroicons locally through `nuxt.config.ts`.
4. Do not hand-build a control that the library provides. Avoid alternate UI libraries, raw controls, CSS replicas, native dialogs or clickable layout elements. Use plain elements for document structure. The resource connectors use SVG because they draw measured relationships between controls. For a true gap, document the catalog search and get independent review before changing the check.
5. Run `pnpm ui:check` and `pnpm typecheck`. Exercise keyboard focus, empty and denied states, a narrow viewport, and both themes. Check for actual visual reuse during review. The scanner cannot identify all semantic duplicates.

Read [the development guide](../../../docs/development.md) for file ownership, review, and test commands.
