import test from "node:test";
import assert from "node:assert/strict";
import { inspect, catalog } from "../scripts/ui.mjs";
import { spawnSync } from "node:child_process";

test("the installed component index resolves the primitives used by Iris", () => {
  for (const name of [
    "umodal",
    "ucheckboxgroup",
    "ubutton",
    "ucolormodebutton",
    "uchart",
    "uslideover",
    "unavigationmenu",
    "uinputnumber",
  ])
    assert(catalog.has(name), name);
  const output = spawnSync(
    process.execPath,
    ["scripts/ui.mjs", "find", "dialog"],
    { encoding: "utf8" },
  );
  assert.equal(output.status, 0);
  assert.match(output.stdout, /UModal/);
  assert.match(output.stdout, /ActionReview.vue/);
  assert.match(output.stdout, /ui.nuxt.com\/docs\/components\/modal/);
});
test("Nuxt UI templates pass, including slots, kebab case, and layout markup", () => {
  assert.deepEqual(
    inspect(
      `<script setup>const text = "literal <button> example"</script><template><UCard><template #footer><u-button @click="save">Save</u-button></template><section><p>{{ text }}</p></section></UCard></template>`,
    ),
    [],
  );
});
test("template checks catch raw controls, substitutions and evasions", () => {
  for (const body of [
    "<button>OK</button>",
    "<a href='/'>Go</a>",
    "<input/>",
    "<details><summary>More</summary></details>",
    "<dialog/>",
    "<table/>",
    "<div :onClick='save'/>",
    "<div onclick='save()'/>",
    "<div :ref='window.confirm()'/>",
    "<nav/>",
    "<select/>",
    "<component :is='tag'/>",
    "<UCopyOfInput/>",
    "<div role='button'/>",
    "<span @click.stop='save'/>",
    "<div @keydown.enter='save'/>",
    "<div v-on='events'/>",
    "<div v-html='markup'/>",
    "<div :role='role'/>",
    "<div contenteditable/>",
    "<div v-bind='attrs'/>",
    "<svg/>",
    "<UButton @click='window.confirm(message)'/>",
  ])
    assert(inspect("<template>" + body + "</template>").length > 0, body);
  assert(
    inspect("<template><div/></template>", "app/components/UButton.vue").length,
  );
});
test("script checks catch alternate UI imports, hand-built DOM and native popups", () => {
  for (const code of [
    'import {Dialog} from "reka-ui"',
    'import("bootstrap")',
    'window.confirm("ok")',
    'alert("bad")',
    'document.createElement("select")',
    'h("button")',
    'h("div",{onClick: save})',
  ])
    assert(inspect(code, "app/views.ts").length > 0, code);
  assert(inspect("export default () => <button />", "app/views.tsx").length);
});

test("foreign UI kits cannot be reintroduced through styles", () => {
  assert(
    inspect('@import "bootstrap/scss/buttons";', "app/imports.scss").length,
  );
  assert(
    inspect('<template><div/></template><style>@import "bootstrap";</style>')
      .length,
  );
  assert.deepEqual(inspect('@import "@nuxt/ui";', "app/main.css"), []);
});
