import { createCn } from "cn/config";

export const cn = createCn({
  extend: {
    classGroups: {
      "font-size": [
        {
          text: ["compact", "body", "prose", "subheading", "title", "display"],
        },
      ],
    },
  },
});
