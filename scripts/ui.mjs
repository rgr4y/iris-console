import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, relative, basename } from "node:path";
import { parse as sfc } from "@vue/compiler-sfc";
import { NodeTypes, parse } from "@vue/compiler-dom";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const runtime = join(root, "node_modules/@nuxt/ui/dist/runtime/components");
const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name);
    if (item.isSymbolicLink())
      throw Error("Unexpected symlink in component source: " + path);
    return item.isDirectory() ? files(path) : [path];
  });
const kebab = (name) =>
  name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
const key = (name) => name.replace(/[-_\s]/g, "").toLowerCase();
export const catalog = new Map(
  files(runtime)
    .filter(
      (path) => path.endsWith(".vue") && !/\/(prose|content)\//.test(path),
    )
    .map((path) => {
      const name = basename(path, ".vue");
      return [
        key("U" + name),
        {
          name: "U" + name,
          source: relative(root, path),
          docs: "https://ui.nuxt.com/docs/components/" + kebab(name),
        },
      ];
    }),
);
const equivalents = {
  a: "ULink",
  button: "UButton",
  dialog: "UModal",
  menu: "UDropdownMenu",
  nav: "UNavigationMenu",
  form: "UForm",
  label: "UFormField",
  input: "UInput",
  textarea: "UTextarea",
  select: "USelect",
  option: "USelect",
  datalist: "UInputMenu",
  table: "UTable",
  thead: "UTable",
  tbody: "UTable",
  tr: "UTable",
  td: "UTable",
  th: "UTable",
  details: "UCollapsible",
  summary: "UCollapsible",
  progress: "UProgress",
  meter: "UProgress",
  hr: "USeparator",
  kbd: "UKbd",
  header: "UHeader",
  main: "UMain",
  aside: "UDashboardSidebar",
  footer: "UFooter",
  alert: "UAlert",
  slider: "USlider",
  link: "ULink",
  checkbox: "UCheckbox",
  radio: "URadioGroup",
  switch: "USwitch",
  tab: "UTabs",
  tablist: "UTabs",
  listbox: "USelectMenu",
  combobox: "USelect",
  textbox: "UInput",
  searchbox: "UInput",
  menuitem: "UDropdownMenu",
  navigation: "UNavigationMenu",
  alertdialog: "UModal",
  grid: "UTable",
  progressbar: "UProgress",
  spinbutton: "UInputNumber",
  separator: "USeparator",
  tooltip: "UTooltip",
};
const aliases = {
  ...equivalents,
  popup: "UPopover",
  dropdown: "UDropdownMenu",
  drawer: "USlideover",
  confirm: "UModal",
  toggle: "USwitch",
  notification: "UToast",
  graph: "UChart",
  number: "UInputNumber",
  prompt: "UModal",
  review: "UModal",
  area: "UChart",
  line: "UChart",
  togglebutton: "UToggleGroup",
  panel: "UCard",
  sidebar: "UDashboardSidebar",
  badge: "UBadge",
  dot: "UChip",
  loader: "USkeleton",
  color: "UColorModeButton",
  error: "UAlert",
  empty: "UEmpty",
  collapsible: "UCollapsible",
  search: "UInput",
  date: "UCalendar",
  avatar: "UAvatar",
  icon: "UIcon",
  scroll: "UScrollArea",
  breadcrumb: "UBreadcrumb",
  pagination: "UPagination",
  status: "UBadge",
};
const primitiveTags = new Set(
  "a button dialog menu nav form label input textarea select option datalist table thead tbody tr td th details summary progress meter hr kbd header main aside footer".split(
    " ",
  ),
);
const roles = new Set(
  "alert alertdialog button checkbox combobox dialog grid link listbox menu menubar menuitem menuitemradio menuitemcheckbox meter navigation option progressbar radio radiogroup scrollbar searchbox separator slider spinbutton switch tab table tablist textbox tooltip tree treeitem".split(
    " ",
  ),
);
const otherLib =
  /^(?:reka-ui|radix-vue|bootstrap(?:-vue(?:-next)?)?|@headlessui\/vue|@radix-ui\/[^/]+|primevue|vuetify)(?:\/|$)/;
const sourceFiles = () =>
  files(join(root, "app")).filter((file) =>
    /\.(?:[jt]sx?|[mc][jt]s|vue|s?css)$/i.test(file),
  );
const read = (path) => readFileSync(path, "utf8");

export function inspect(
  source,
  filename = "app/Example.vue",
  used = new Map(),
) {
  const issues = new Set();
  const fail = (line, message) =>
    issues.add(filename + ":" + line + "  " + message);
  const replacement = (tag, line) => {
    if (primitiveTags.has(tag))
      fail(line, "Use " + aliases[tag] + " instead of <" + tag + ">.");
  };
  function checkScript(text, offset = 0) {
    const program = ts.createSourceFile(
      filename,
      text,
      ts.ScriptTarget.Latest,
      true,
      filename.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node) => {
      const line = () =>
        offset +
        program.getLineAndCharacterOfPosition(node.getStart(program)).line +
        1;
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        otherLib.test(node.moduleSpecifier.text)
      )
        fail(
          line(),
          "Replace " + node.moduleSpecifier.text + " with a Nuxt UI component.",
        );
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(program);
        const first = node.arguments[0];
        if (
          /^(?:(?:window|globalThis)\??\.)?(?:confirm|alert|prompt)$/.test(
            callee,
          )
        )
          fail(line(), "Use UModal or UAlert for interaction.");
        if (first && ts.isStringLiteralLike(first)) {
          if (
            ["import", "require"].includes(callee) &&
            otherLib.test(first.text)
          )
            fail(line(), "Use Nuxt UI instead of " + first.text + ".");
          if (
            /(?:^|\.)(?:h|createElement|createVNode|createElementVNode|resolveComponent)$/.test(
              callee,
            )
          ) {
            replacement(first.text.toLowerCase(), line());
            if (
              /\bon(?:Click|Keydown|Keyup|Pointerdown|Mousedown)\b/.test(
                node.getText(program),
              )
            )
              fail(
                line(),
                "Use a Nuxt UI control for programmatic interactions.",
              );
          }
        }
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        replacement(node.tagName.getText(program).toLowerCase(), line());
        if (
          /^[a-z]/.test(node.tagName.getText(program)) &&
          /\bon(?:Click|KeyDown|KeyUp|PointerDown|MouseDown)\b/i.test(
            node.attributes.getText(program),
          )
        )
          fail(line(), "Use a Nuxt UI control for JSX interactions.");
      }
      ts.forEachChild(node, visit);
    };
    visit(program);
  }
  function checkStyle(css, offset = 0) {
    css.split("\n").forEach((line, index) => {
      if (
        /@(?:import|use|forward)\s+["'](?:~)?(?:bootstrap|vuetify|primevue)(?:[/"'.-]|$)/i.test(
          line,
        )
      )
        fail(offset + index + 1, "Use Iris theme tokens and Nuxt UI styles.");
    });
  }
  if (/\.s?css$/.test(filename)) {
    checkStyle(source);
    return [...issues];
  }
  if (!filename.endsWith(".vue")) {
    checkScript(source);
    return [...issues];
  }
  const { descriptor, errors } = sfc(source, { filename });
  for (const error of errors)
    fail(error.loc?.start.line ?? 1, error.message ?? String(error));
  if (catalog.has(key(basename(filename, ".vue"))))
    fail(1, "Local files must not shadow Nuxt UI components.");
  for (const style of descriptor.styles)
    checkStyle(style.content, style.loc.start.line - 1);
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (block?.src) fail(1, "Keep script imports visible to the UI check.");
    if (block?.content) checkScript(block.content, block.loc.start.line - 1);
  }
  const template = descriptor.template;
  if (!template) return [...issues];
  if ((template.lang && template.lang !== "html") || template.src)
    fail(template.loc.start.line, "Use a locally inspectable Vue template.");
  const offset = template.loc.start.line - 1;
  function walk(node) {
    if (node.type === NodeTypes.ELEMENT) {
      const tag = node.tag.toLowerCase(),
        line = offset + node.loc.start.line;
      const ui = catalog.get(key(tag));
      if (ui) {
        if (!used.has(ui.name)) used.set(ui.name, new Set());
        used.get(ui.name).add(filename);
      } else {
        replacement(tag, line);
        if (/^U[A-Z]|^u-/.test(node.tag))
          fail(
            line,
            "Unknown Nuxt UI component <" + node.tag + ">. Check pnpm ui:find.",
          );
        if (tag === "component")
          fail(line, "Use an explicit Nuxt UI component in templates.");
        if (tag === "svg" && filename !== "app/components/StackBoard.vue")
          fail(
            line,
            "Use UIcon or UChart. Only the stack connectors need SVG.",
          );
      }
      for (const prop of node.props) {
        const loc = offset + prop.loc.start.line;
        const directive = prop.type === NodeTypes.DIRECTIVE;
        const attr = directive ? prop.arg?.content : prop.name;
        const value = directive ? prop.exp?.content : prop.value?.content;
        if (directive && prop.name === "html")
          fail(loc, "Do not inject unreviewed HTML into a view.");
        if (!ui && node.tagType === 0) {
          if (
            /^on(?:click|dblclick|keydown|keyup|keypress|pointerdown|mousedown|touchstart|submit|input|change)$/i.test(
              attr,
            )
          )
            fail(loc, "Use Nuxt UI for native event handlers.");

          if (
            attr === "role" &&
            (!value || directive || roles.has(value.toLowerCase()))
          )
            fail(
              loc,
              "Use " +
                (aliases[value] || "a Nuxt UI control") +
                " for this role.",
            );
          if (
            directive &&
            prop.name === "on" &&
            (!attr ||
              !prop.arg.isStatic ||
              /^(?:click|dblclick|keydown|keyup|keypress|pointerdown|mousedown|touchstart|submit|input|change)$/i.test(
                attr,
              ))
          )
            fail(
              loc,
              "Use a Nuxt UI control for interaction on <" + tag + ">.",
            );
          if (
            attr === "contenteditable" ||
            attr === "is" ||
            (directive && prop.name === "bind" && !prop.arg?.isStatic)
          )
            fail(
              loc,
              "Use an explicit Nuxt UI component for dynamic controls.",
            );
        }
        if (directive && value && (prop.name === "on" || prop.name === "bind"))
          checkScript(value, loc - 1);
      }
    }
    if (Array.isArray(node.children)) node.children.forEach(walk);
  }
  walk(
    parse(template.content, {
      onError: (error) => fail(offset + error.loc.start.line, error.message),
    }),
  );
  return [...issues];
}
function run([action, ...args]) {
  const used = new Map();
  const sources = sourceFiles();
  const issues = sources.flatMap((path) =>
    inspect(read(path), relative(root, path), used),
  );
  if (action === "check") {
    if (issues.length) throw Error(issues.join("\n"));
    console.log(
      "Nuxt UI check passed for " +
        sources.length +
        " files using " +
        used.size +
        " installed primitives.",
    );
    return;
  }
  if (action !== "find")
    throw Error("Use pnpm ui:find [component or interaction] or pnpm ui:check");
  const query = key(args.join(" "));
  const results = [...catalog.values()]
    .filter(
      (item) =>
        !query ||
        key(item.name).includes(query) ||
        item.name === aliases[query],
    )
    .sort(
      (a, b) =>
        Number(b.name === aliases[query]) - Number(a.name === aliases[query]) ||
        a.name.localeCompare(b.name),
    );
  if (!results.length)
    throw Error(
      "No local match. Search the full catalog with pnpm ui:find before proposing an exception.",
    );
  if (!query) {
    console.log(results.map((item) => item.name).join(" "));
    return;
  }
  for (const item of results) {
    console.log(item.name + "  " + item.docs);
    console.log(
      "  " +
        item.source +
        (existsSync(join(root, item.source + ".d.ts"))
          ? "  (props in .vue.d.ts)"
          : ""),
    );
    console.log(
      "  " +
        ([...(used.get(item.name) ?? [])].join(", ") ||
          "No existing use in app/"),
    );
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
