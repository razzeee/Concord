import { z } from "zod";

const emailAddress = z.email();

export const sharedDisplayNameSchema = z
  .string()
  .overwrite((name) =>
    emailAddress.safeParse(name.trim()).success ? "Workspace member" : name,
  );
