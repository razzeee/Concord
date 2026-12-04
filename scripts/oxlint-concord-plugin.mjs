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

export default {
  meta: {
    name: "concord",
  },
  rules: {
    "no-double-type-assertion": noDoubleTypeAssertion,
  },
};
