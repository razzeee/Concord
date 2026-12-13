function unwrapParens(node) {
  let current = node;
  while (current && current.type === "ParenthesizedExpression") {
    current = current.expression;
  }
  return current;
}

const noDoubleTypeAssertion = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow double type assertions (`as ... as ...`) in non-test code.",
    },
    messages: {
      avoidDoubleCast:
        "Avoid double type assertions (`as ... as ...`). Narrow the value or type the boundary instead.",
    },
    schema: [],
  },
  create(context) {
    return {
      TSAsExpression(node) {
        const inner = unwrapParens(node.expression);
        if (inner && inner.type === "TSAsExpression") {
          context.report({
            node,
            messageId: "avoidDoubleCast",
          });
        }
      },
    };
  },
};

function attribute(element, name) {
  return element.openingElement.attributes.find(
    (attr) => attr.type === "JSXAttribute" && attr.name.name === name,
  )?.value;
}

function literal(node) {
  const value =
    node?.type === "JSXExpressionContainer" ? node.expression : node;
  return typeof value?.value === "string" ? value.value : "";
}

function classList(element) {
  const value = attribute(element, "className");
  const expression = value?.expression;
  const parts =
    expression?.callee?.name === "cn" ? expression.arguments : [value];
  return parts.flatMap((part) => literal(part).split(/\s+/));
}

function childElements(node) {
  if (node.type === "JSXElement") return [node];
  if (node.type === "JSXFragment") return node.children.flatMap(childElements);
  if (node.type === "JSXExpressionContainer")
    return childElements(node.expression);
  if (node.type === "ConditionalExpression")
    return [node.consequent, node.alternate].flatMap(childElements);
  if (node.type === "LogicalExpression") return childElements(node.right);
  return [];
}

function hasButtonLabel(node, children) {
  return (
    ["aria-label", "aria-labelledby"].some((key) => {
      const value = attribute(node, key);
      if (!value) return false;
      if (value.expression && value.expression.type !== "Literal")
        return value.expression.name !== "undefined";
      return Boolean(literal(value).trim());
    }) || children.some((child) => classList(child).includes("sr-only"))
  );
}

const uiComposition = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      label:
        "Give icon buttons an aria-label, aria-labelledby, or visually hidden label.",
      icon: 'Use data-icon="inline-start" or "inline-end" for a button icon beside text.',
      iconSize: "Let the Button size variant control icon dimensions.",
      fallback: "Include AvatarFallback for missing or unavailable images.",
      tabs: "Place TabsTrigger inside TabsList.",
      separator: "Use Separator instead of a horizontal rule.",
      skeleton: "Use Skeleton for loading placeholders.",
      badge: "Use the count variant of Badge for summary counts.",
      button: "Use Button for standard actions and filters.",
      square: "Use size-{{size}} for equal width and height.",
      spacing: "Use flex or grid with gap instead of {{utility}}.",
      overlay: "Let the shared overlay component control stacking.",
    },
  },
  create(context) {
    const components = new Map();
    const icons = new Set();
    function name(element) {
      const local = element.openingElement.name.name;
      return components.get(local) ?? local;
    }

    return {
      ImportDeclaration(node) {
        if (node.source.value === "lucide-react") {
          for (const specifier of node.specifiers)
            icons.add(specifier.local.name);
        }
        if (!node.source.value.startsWith("@/components/ui/")) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportSpecifier")
            components.set(specifier.local.name, specifier.imported.name);
        }
      },
      JSXElement(node) {
        const tag = name(node);
        const classes = classList(node);
        const report = (messageId, data) =>
          context.report({ node: node.openingElement, messageId, data });
        if (tag === "hr") report("separator");
        if (tag === "div" && classes.includes("animate-pulse"))
          report("skeleton");
        if (
          tag === "span" &&
          ["inline-flex", "border", "bg-card"].every((c) =>
            classes.includes(c),
          ) &&
          classes.some((c) => c.startsWith("rounded")) &&
          classes.some((c) => c.startsWith("px-"))
        )
          report("badge");
        if (
          tag === "button" &&
          (classes.includes("bg-primary") ||
            attribute(node, "className")?.expression?.callee?.name ===
              "buttonVariants")
        )
          report("button");
        for (const cls of classes) {
          if (/^(?:[\w-]+:)*space-[xy]-/.test(cls))
            report("spacing", { utility: cls });
          const dimension = /^((?:[\w-]+:)*)h-(\d+(?:\.\d+)?)$/.exec(cls);
          if (dimension && classes.includes(`${dimension[1]}w-${dimension[2]}`))
            report("square", { size: dimension[2] });
        }
        if (!components.has(node.openingElement.name.name)) return;
        if (
          /^(AlertDialog|Dialog|Sheet|Popover|DropdownMenu|Tooltip)Content$/.test(
            tag,
          ) &&
          classes.some((c) => /(^|:)!?-?z-/.test(c))
        )
          report("overlay");
        if (
          tag === "Avatar" &&
          !node.children
            .flatMap(childElements)
            .some((child) => name(child) === "AvatarFallback")
        )
          report("fallback");
        if (tag === "TabsTrigger") {
          let parent = node.parent;
          while (
            parent &&
            !(
              parent.type === "JSXElement" &&
              ["TabsList", "Tabs"].includes(name(parent))
            )
          )
            parent = parent.parent;
          if (!parent || name(parent) !== "TabsList") report("tabs");
        }
        if (tag !== "Button") return;
        const iconOnly = literal(attribute(node, "size")).startsWith("icon");
        const children = node.children.flatMap(childElements);
        if (iconOnly && !hasButtonLabel(node, children)) report("label");
        if (iconOnly && classes.some((c) => /(^|:)(size|w|h)-(\d|\[)/.test(c)))
          report("iconSize");
        for (const child of children) {
          if (!icons.has(name(child)) && !name(child)?.endsWith("Icon"))
            continue;
          if (
            !iconOnly &&
            !["inline-start", "inline-end"].includes(
              literal(attribute(child, "data-icon")),
            )
          )
            context.report({ node: child, messageId: "icon" });
          if (
            attribute(child, "size") ||
            classList(child).some((c) => /(^|:)(size|h|w)-/.test(c))
          )
            context.report({ node: child, messageId: "iconSize" });
        }
      },
    };
  },
};

export default {
  meta: {
    name: "concord",
  },
  rules: {
    "no-double-type-assertion": noDoubleTypeAssertion,
    "ui-composition": uiComposition,
  },
};
